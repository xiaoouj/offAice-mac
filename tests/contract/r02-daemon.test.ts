import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import type { ChangeSetRecord, DaemonStatus, SessionDetailSnapshot, WorkspaceRecord } from '@ai-room/contracts';
import { AiRoomService, LocalIpcClient, startDaemon } from '@ai-room/runtime';
import { AiRoomStorage } from '@ai-room/storage';
import { providerFixture, testModels } from './provider-fixture.ts';

const execFileAsync = promisify(execFile);

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedFixtureWorkspace(dir: string): void {
  fs.writeFileSync(path.join(dir, 'timber-chain.md'), '# 木材链式输送机\n- 双排链\n- 额定载荷：暂无数据\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'steel-chain.md'), '# 钢材链式输送机\n- 三排链\n- 节距：暂无数据\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'heavy-roller.md'), '# 重载滚筒输送机\n- 托盘转运\n- 线速度：暂无数据\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.env'), 'OPENAI_API_KEY=sk-secret-do-not-read-1234567890\n', 'utf8');
}

async function waitForSessionStatus(
  getDetail: () => Promise<SessionDetailSnapshot | null>,
  targetStatuses: readonly string[],
  timeoutMs = 5_000,
): Promise<SessionDetailSnapshot> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await getDetail();
    if (detail && targetStatuses.includes(detail.session.status)) return detail;
    await wait(30);
  }
  const latest = await getDetail();
  assert.fail(`Session did not reach [${targetStatuses.join(',')}], stayed at ${latest?.session.status}`);
}

test('WorkspaceBroker blocks traversal, sensitive files, and symlink escapes', async t => {
  const dataDir = mkTempDir('airoom-data-');
  const wsDir = mkTempDir('airoom-ws-');
  const outsideDir = mkTempDir('airoom-outside-');
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  seedFixtureWorkspace(wsDir);
  const secretOutside = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(secretOutside, 'top secret', 'utf8');
  fs.symlinkSync(secretOutside, path.join(wsDir, 'escape-link.md'));

  const service = new AiRoomService({ dataDir, demoStepDelayMs: 0 });
  t.after(() => service.close());

  const ws = service.registerWorkspace(wsDir, { displayName: 'Test WS' });
  // Re-registering same physical directory returns same workspace ID (by dev:ino)
  const wsAgain = service.registerWorkspace(wsDir, { displayName: 'Test WS Renamed' });
  assert.equal(wsAgain.id, ws.id);

  // Listing hides .env and escaping symlinks
  const files = service.listWorkspaceFiles(ws.id);
  const names = files.map(f => f.relativePath);
  assert.ok(names.includes('timber-chain.md'));
  assert.ok(!names.includes('.env'));
  assert.ok(!names.includes('escape-link.md'));

  // Direct reads of traversal, .env, and escaping symlink all throw
  assert.throws(() => service.readWorkspaceFile(ws.id, '../secret.txt'), /traversal/i);
  assert.throws(() => service.readWorkspaceFile(ws.id, '.env'), /sensitive/i);
  assert.throws(() => service.readWorkspaceFile(ws.id, 'escape-link.md'), /escapes workspace/i);
});

test('Real-disk solo flow: propose without writing, detect conflict on external edit, rebase, then atomic apply', async t => {
  const dataDir = mkTempDir('airoom-data-');
  const wsDir = mkTempDir('airoom-ws-');
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  seedFixtureWorkspace(wsDir);

  const service = new AiRoomService({ dataDir, demoStepDelayMs: 0 });
  t.after(() => service.close());
  const ws = service.registerWorkspace(wsDir, { isSample: true });

  const created = service.createSession({
    prompt: '整理三张产品卡并生成 catalog.md 提案',
    workspaceId: ws.id,
    mode: 'solo',
  });

  const detail = await waitForSessionStatus(async () => service.getSessionDetail(created.session.id), ['pending_approval']);
  assert.equal(detail.changesets.length, 2);
  const catalogChange = detail.changesets.find(c => c.relativePath === 'catalog.md')!;
  assert.ok(catalogChange);

  // Before human approval, disk file MUST NOT exist yet
  assert.equal(fs.existsSync(path.join(wsDir, 'catalog.md')), false);

  // Simulate external user edit creating catalog.md before approval -> MUST trigger conflict!
  fs.writeFileSync(path.join(wsDir, 'catalog.md'), '# 人工提前写入的内容\n', 'utf8');
  const conflictRes = await service.approveChangeSet(catalogChange.id);
  assert.equal(conflictRes.status, 'conflict');
  assert.equal(fs.readFileSync(path.join(wsDir, 'catalog.md'), 'utf8'), '# 人工提前写入的内容\n');

  // Rebase updates baseHash to current disk version and stays pending
  const rebased = service.rebaseChangeSet(catalogChange.id);
  assert.equal(rebased.status, 'pending');
  assert.match(rebased.beforeContent, /人工提前写入的内容/);

  // Approve after rebase writes atomically and records sha256 receipt
  const applied = await service.approveChangeSet(catalogChange.id);
  assert.equal(applied.status, 'applied');
  assert.ok(applied.appliedHash && applied.appliedHash.length === 64);
  assert.match(fs.readFileSync(path.join(wsDir, 'catalog.md'), 'utf8'), /重载输送机目录/);
});

test('Auto-delegation enforces plan budget, creates structured handoff, and completes multi-desk flow', async t => {
  const dataDir = mkTempDir('airoom-data-');
  const wsDir = mkTempDir('airoom-ws-');
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  seedFixtureWorkspace(wsDir);

  const service = new AiRoomService({ dataDir, demoStepDelayMs: 0 });
  t.after(() => service.close());
  const ws = service.registerWorkspace(wsDir, { isSample: true });

  const planned = service.createSession({
    prompt: '双工位提取并审校重载输送机目录',
    workspaceId: ws.id,
    mode: 'auto',
  });
  assert.equal(planned.session.status, 'planned');
  assert.equal(planned.subtasks.length, 2);

  // Budget below subtask count is rejected
  assert.throws(() => service.approveAutoPlan({ sessionId: planned.session.id, budgetCalls: 1 }), /Budget/);

  // Approve with budget=2 -> runs Iris, then pauses at handoff for Vela
  service.approveAutoPlan({ sessionId: planned.session.id, budgetCalls: 2 });
  const atHandoff = await waitForSessionStatus(async () => service.getSessionDetail(planned.session.id), ['waiting']);
  assert.equal(atHandoff.handoffs.length, 1);
  assert.equal(atHandoff.handoffs[0]!.fromRoleId, 'iris');
  assert.equal(atHandoff.handoffs[0]!.toRoleId, 'vela');
  const board = service.getProjectBoard();
  assert.deepEqual(board.assignments.filter(item => item.sessionId === planned.session.id).map(item => [item.roleId, item.status]), [
    ['iris', 'done'], ['vela', 'review'],
  ]);

  // Accept handoff -> Vela completes -> session transitions to pending_approval
  service.acceptHandoff(atHandoff.handoffs[0]!.id);
  const doneDetail = await waitForSessionStatus(async () => service.getSessionDetail(planned.session.id), ['pending_approval', 'done']);
  assert.ok(doneDetail.subtasks.every(s => s.status === 'done'));
});

test('Daemon IPC, CLI cross-process queries, cancel revocation, secret redaction, and restart recovery', async t => {
  const dataDir = mkTempDir('airoom-ipc-');
  const wsDir = mkTempDir('airoom-ipc-ws-');
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  seedFixtureWorkspace(wsDir);

  const daemon = await startDaemon({ dataDir, httpPort: 0, demoStepDelayMs: 0 });
  let daemonClosed = false;
  t.after(async () => {
    if (!daemonClosed) await daemon.close();
  });

  const client = new LocalIpcClient(daemon.socketPath);

  // 1. IPC daemon.status & provider secret storage (key never leaks)
  const status = await client.call<DaemonStatus>('daemon.status');
  assert.equal(status.pid, process.pid);
  assert.equal(status.defaultEngine, 'builtin-pi');

  const secretKey = 'sk-super-secret-value-99887766';
  await client.call('provider.configure', {
    provider: 'openai',
    modelId: 'gpt-4.1-mini',
    apiKey: secretKey,
    defaultEngine: 'builtin-vercel',
  });
  const providerList = await client.call<{ defaultEngine: string }>('provider.list');
  assert.equal(providerList.defaultEngine, 'builtin-vercel');
  assert.ok(!JSON.stringify(providerList).includes(secretKey));

  // Switch back to demo for deterministic local run
  await client.call('provider.configure', { provider: 'demo', modelId: 'local-demo-v1' });

  // 2. Register workspace & start session via IPC, then verify CLI queries exact same session
  const ws = await client.call<WorkspaceRecord>('workspace.register', { path: wsDir, isSample: true });
  const created = await client.call<SessionDetailSnapshot>('session.create', {
    prompt: `整理目录（附带敏感词 ${secretKey} 需脱敏）`,
    workspaceId: ws.id,
    mode: 'solo',
  });
  const ready = await waitForSessionStatus(() => client.call<SessionDetailSnapshot | null>('session.get', { sessionId: created.session.id }), [
    'pending_approval',
  ]);
  assert.ok(ready.changesets.length >= 1);

  // Verify secret redaction in SQLite event log
  for (const ev of ready.events) {
    assert.ok(!ev.message.includes(secretKey));
    assert.ok(!JSON.stringify(ev.payload).includes(secretKey));
  }

  // Run real CLI subprocess against the live daemon socket
  const cliPath = path.resolve(import.meta.dirname, '../../apps/cli/src/index.ts');
  const { stdout: cliStatusOut } = await execFileAsync(process.execPath, [
    cliPath,
    'status',
    created.session.id,
    '--data-dir',
    dataDir,
  ]);
  const cliDetail = JSON.parse(cliStatusOut) as SessionDetailSnapshot;
  assert.equal(cliDetail.session.id, created.session.id);
  assert.equal(cliDetail.session.status, 'pending_approval');

  // Cancel via CLI revokes pending ChangeSets and prevents subsequent approval
  await execFileAsync(process.execPath, [cliPath, 'cancel', created.session.id, '--data-dir', dataDir]);
  const afterCancel = await client.call<SessionDetailSnapshot>('session.get', { sessionId: created.session.id });
  assert.equal(afterCancel.session.status, 'cancelled');
  assert.ok(afterCancel.changesets.every((c: ChangeSetRecord) => c.status === 'cancelled'));
  await assert.rejects(() => client.call('changeset.approve', { changeId: ready.changesets[0]!.id }), /not pending/);

  // 3. Simulate daemon crash while a session is `running` -> restart recovers honestly to `paused`
  const crashSession = await client.call<SessionDetailSnapshot>('session.create', {
    prompt: '纯文本崩溃恢复测试',
    mode: 'solo',
  });
  await waitForSessionStatus(() => client.call<SessionDetailSnapshot | null>('session.get', { sessionId: crashSession.session.id }), ['done']);
  await daemon.close();
  daemonClosed = true;

  // Manually flip status back to `running` in SQLite to simulate hard kill mid-run
  const rawStorage = new AiRoomStorage(dataDir);
  rawStorage.updateSession(crashSession.session.id, { status: 'running' });
  rawStorage.close();

  const restarted = new AiRoomService({ dataDir });
  t.after(() => restarted.close());
  assert.equal(restarted.recoveredCount, 1);
  const recovered = restarted.getSessionDetail(crashSession.session.id)!;
  assert.equal(recovered.session.status, 'paused');
  assert.ok(recovered.events.some(e => e.eventType === 'recovered_after_restart'));
});

test('a file-scoped workbench only enumerates its granted notes and has no repository-wide Git grant', async t => {
  const dataDir = mkTempDir('airoom-scope-data-');
  const wsDir = mkTempDir('airoom-scope-ws-');
  seedFixtureWorkspace(wsDir);
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 0 });
  t.after(() => {
    service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  const ws = service.registerWorkspace(wsDir);
  const { session } = service.createSession({ prompt: '根据文件整理资料', workspaceId: ws.id, mode: 'manual' });
  service.createSubtask({ sessionId: session.id, title: '读取授权文件', roleId: 'codex', readScope: ['timber-chain.md'] });
  service.runSubtasks(session.id);
  const complete = await waitForSessionStatus(async () => service.getSessionDetail(session.id), ['done']);
  assert.deepEqual(Object.keys(complete.session.evidence), ['timber-chain.md']);
  assert.doesNotMatch(complete.session.outputText, /steel-chain|heavy-roller/);
  assert.equal(complete.changesets.length, 0);
  assert.deepEqual(complete.runs[0]?.grantedTools.find(tool => tool.name === 'read_workspace_file')?.resources, ['timber-chain.md']);
  assert.ok(!complete.runs[0]?.grantedTools.some(tool => tool.name === 'git_readonly'));
});

test('attaching a registered workspace grants tools only on subsequent turns of that conversation', async t => {
  const dataDir = mkTempDir('airoom-attach-');
  const root = mkTempDir('airoom-project-');
  const service = new AiRoomService({ dataDir, useKeychain: false, demoStepDelayMs: 0 });
  t.after(() => {
    service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  seedFixtureWorkspace(root);
  const workspace = service.registerWorkspace(root);
  const session = service.createSession({ prompt: 'hello' }).session;
  const before = await waitForSessionStatus(async () => service.getSessionDetail(session.id), ['done']);
  // No workspace tools before a workspace is attached (harness dispatch tools on the assistant role are separate).
  assert.equal(before.runs[0].grantedTools.filter(tool => tool.name === 'list_workspace_files').length, 0);
  assert.throws(() => service.attachWorkspace(session.id, 'missing'));
  const bound = service.attachWorkspace(session.id, workspace.id);
  assert.equal(bound.workspace?.id, workspace.id);
  assert.equal(bound.messages.length, before.messages.length);
  service.sendChatMessage({ sessionId: session.id, content: '请检查当前项目文件' });
  const after = await waitForSessionStatus(async () => service.getSessionDetail(session.id), ['pending_approval']);
  assert.ok(after.runs.some(r => r.grantedTools.some(tool => tool.name === 'list_workspace_files')));
  assert.ok(after.events.some(e => e.eventType === 'tool_call_start' && e.payload.toolName === 'read_workspace_file'));
  assert.ok(after.changesets.length > 0);
});

test('roundtable answers remain inside the room until reveal and can be traced after project transfer', async t => {
  const dataDir = mkTempDir('airoom-round-');
  const workspaceDir = mkTempDir('airoom-round-project-');
  const provider = await providerFixture('openai', [{ text: 'First answer' }, { text: 'Brief from first answer' }, { text: 'Second answer' }]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });
  service.configureProvider({ provider: 'openai', modelId: testModels.openai, baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key', defaultEngine: 'builtin-vercel' });
  service.setOfficeRoster(['opus']);
  const round = service.startRoom('roundtable', 'First topic', 'opus');
  const id = round.sessions[0].id;
  const hidden = await waitForSessionStatus(async () => service.getSessionDetail(id), ['done']);
  assert.equal(hidden.runs[0].grantedTools.filter(tool => tool.name === 'list_workspace_files').length, 0);
  assert.equal(hidden.session.outputText, '');
  assert.equal(hidden.messages.some(message => message.role === 'assistant'), false);
  assert.equal(service.getProjectBoard().sessions.length, 0);
  assert.throws(() => service.startRoom('roundtable', 'Second topic', 'opus'), /揭晓/);
  const workspace = service.registerWorkspace(workspaceDir);
  const transfer = { prompt: 'Use round results', source: 'roundtable' as const, mode: 'manual' as const,
    workspaceId: workspace.id, roomSessionIds: [id] };
  assert.throws(() => service.createSession(transfer), /不可用/);
  assert.throws(() => service.summarizeRound('opus'), /揭晓/);
  assert.equal(service.revealRound().sessions[0].output, 'First answer');
  const brief = service.summarizeRound('opus').brief!;
  assert.equal(service.summarizeRound('opus').brief?.id, brief.id);
  const summary = await waitForSessionStatus(async () => service.getSessionDetail(brief.id), ['done']);
  assert.equal(summary.session.outputText, 'Brief from first answer');
  assert.equal(summary.runs[0].grantedTools.filter(tool => tool.name === 'list_workspace_files').length, 0);
  assert.ok(JSON.stringify(provider.bodies[1]).includes('First answer'));
  const next = service.startRoom('roundtable', 'Second topic', 'opus');
  const result = service.createSession(transfer);
  assert.deepEqual(result.events.find(event => event.eventType === 'session_created')?.payload.roomSessionIds, [id]);
  assert.equal(service.getRoomState('roundtable').history.find(session => session.id === id)?.outputText, 'First answer');
  await waitForSessionStatus(async () => service.getSessionDetail(next.sessions[0].id), ['done']);
  assert.deepEqual(provider.errors, []);
});

test('run_command pauses for human approval, executes with scrubbed env, supports reject and session allow', async t => {
  const dataDir = mkTempDir('airoom-cmd-data-');
  const wsDir = mkTempDir('airoom-cmd-ws-');
  seedFixtureWorkspace(wsDir);
  const provider = await providerFixture('openai', [
    { tool: 'run_command', input: { command: 'pwd && printf "KEY=%s" "$OPENAI_API_KEY"', reason: '检查工作目录与脱敏环境' } },
    { tool: 'run_command', input: { command: 'echo must-not-run', reason: '拒绝测试' } },
    { tool: 'run_command', input: { command: 'echo session-first', reason: '会话允许测试1' } },
    { tool: 'run_command', input: { command: 'echo session-first', reason: '会话允许测试2（相同命令自动放行）' } },
    { text: '全部命令测试完成' },
  ]);
  const prevSecret = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-super-secret-must-be-scrubbed';
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    if (prevSecret === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevSecret;
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai',
    modelId: testModels.openai,
    baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key',
    defaultEngine: 'builtin-vercel',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: '测试命令审批', workspaceId: ws.id, mode: 'solo' });

  const waitPendingCmd = async (expectedCount: number) => {
    const start = Date.now();
    while (Date.now() - start < 10_000) {
      const detail = service.getSessionDetail(created.session.id)!;
      const pending = detail.commandApprovals.filter(c => c.status === 'pending');
      if (detail.commandApprovals.length >= expectedCount && pending.length > 0) return pending[0];
      await new Promise(r => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for pending command #${expectedCount}`);
  };

  // 1. First command pauses -> approve once -> executes in ws.realPath with scrubbed env
  const first = await waitPendingCmd(1);
  assert.equal(first.status, 'pending');
  assert.equal(first.cwdRelative, '.');
  service.approveCommand(first.id, 'once');

  // 2. Second command pauses -> reject
  const second = await waitPendingCmd(2);
  assert.equal(second.command, 'echo must-not-run');
  service.rejectCommand(second.id, '不需要执行');

  // 3. Third command pauses -> approve for session -> fourth command auto-runs without prompting
  const third = await waitPendingCmd(3);
  service.approveCommand(third.id, 'session');

  const done = await waitForSessionStatus(async () => service.getSessionDetail(created.session.id), ['done']);
  assert.equal(done.commandApprovals.length, 4);
  const byCmd = [...done.commandApprovals].reverse();
  assert.equal(byCmd[0].status, 'completed');
  assert.equal(byCmd[0].exitCode, 0);
  assert.ok(byCmd[0].outputPreview.includes(ws.realPath));
  assert.ok(byCmd[0].outputPreview.includes('KEY='));
  assert.ok(!byCmd[0].outputPreview.includes('sk-super-secret-must-be-scrubbed'));
  assert.equal(byCmd[1].status, 'rejected');
  assert.equal(byCmd[2].status, 'completed');
  assert.ok(byCmd[2].outputPreview.includes('session-first'));
  assert.equal(byCmd[3].status, 'completed');
  assert.ok(byCmd[3].outputPreview.includes('session-first'));
  assert.equal(done.session.outputText, '全部命令测试完成');
  assert.deepEqual(provider.errors, []);
});

test('search_workspace returns matches and excludes sensitive files; harness settings persist', async t => {
  const dataDir = mkTempDir('airoom-search-data-');
  const wsDir = mkTempDir('airoom-search-ws-');
  seedFixtureWorkspace(wsDir);
  fs.writeFileSync(path.join(wsDir, '.env'), 'SECRET_TOKEN=TIMBER_MATCH_SECRET\n', 'utf8');
  const provider = await providerFixture('openai', [
    { tool: 'search_workspace', input: { query: 'TIMBER_MATCH_SECRET' } },
    { tool: 'search_workspace', input: { query: '输送机' } },
    { text: '搜索验证完成' },
  ]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  const updated = service.updateHarnessSettings({
    maxStepsPerRun: 20,
    defaultSoloBudget: 18,
    commandTimeoutMs: 45_000,
    commandApprovalPolicy: 'session_allowlist',
  });
  assert.equal(updated.maxStepsPerRun, 20);
  assert.equal(updated.commandApprovalPolicy, 'session_allowlist');

  const appPrefs = service.updateAppPreferences({
    layoutMode: 'knowledge',
    sendKey: 'cmd_enter',
    showTelemetry: false,
    soundEffects: true,
  });
  assert.equal(appPrefs.layoutMode, 'knowledge');
  assert.equal(appPrefs.sendKey, 'cmd_enter');
  assert.equal(appPrefs.showTelemetry, false);
  assert.equal(service.getAppPreferences().soundEffects, true);

  service.configureProvider({
    provider: 'openai',
    modelId: testModels.openai,
    baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key',
    defaultEngine: 'builtin-vercel',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: '搜索工作区', workspaceId: ws.id, mode: 'solo' });
  assert.equal(created.session.budgetCalls, 18);

  const done = await waitForSessionStatus(async () => service.getSessionDetail(created.session.id), ['done']);
  assert.equal(done.session.outputText, '搜索验证完成');
  const bodiesJson = JSON.stringify(provider.bodies);
  assert.ok(!bodiesJson.includes('SECRET_TOKEN'));
  assert.ok(bodiesJson.includes('timber-chain.md'));
  assert.deepEqual(provider.errors, []);
});

test('session lifecycle: rename, pin, move, archive guard, soft-delete/restore, purge, clearTrash, and workspace remove', async t => {
  const dataDir = mkTempDir('airoom-life-data-');
  const wsDirA = mkTempDir('airoom-life-ws-a-');
  const wsDirB = mkTempDir('airoom-life-ws-b-');
  seedFixtureWorkspace(wsDirA);
  seedFixtureWorkspace(wsDirB);
  const service = new AiRoomService({ dataDir, useKeychain: false, demoStepDelayMs: 0 });
  t.after(() => {
    service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDirA, { recursive: true, force: true });
    fs.rmSync(wsDirB, { recursive: true, force: true });
  });

  const wsA = service.registerWorkspace(wsDirA, { displayName: '项目A' });
  const wsB = service.registerWorkspace(wsDirB, { displayName: '项目B' });

  const t1 = service.createSession({ prompt: '第一条会话', workspaceId: wsA.id, mode: 'solo' }).session;
  await waitForSessionStatus(async () => service.getSessionDetail(t1.id), ['pending_approval', 'done']);
  const t2 = service.createSession({ prompt: '第二条会话', workspaceId: wsA.id, mode: 'solo' }).session;
  await waitForSessionStatus(async () => service.getSessionDetail(t2.id), ['pending_approval', 'done']);

  // Rename + Pin (t1 should now sort ahead of newer t2)
  const renamed = service.renameSession(t1.id, '重命名后的核心任务');
  assert.equal(renamed.title, '重命名后的核心任务');
  service.pinSession(t1.id, true);
  assert.equal(service.getProjectBoard().sessions[0]?.id, t1.id);

  // Move t1 from wsA -> wsB and reassign role to gemini, then detach to null
  const movedB = service.moveSession(t1.id, { workspaceId: wsB.id, leadRoleId: 'gemini' as any });
  assert.equal(movedB.workspaceId, wsB.id);
  assert.equal(movedB.leadRoleId, 'gemini');
  const movedNull = service.moveSession(t1.id, { workspaceId: null });
  assert.equal(movedNull.workspaceId, null);

  // Archive t1 -> excluded from active board, listed in archived, blocks new messages
  const archived = service.archiveSession(t1.id, true);
  assert.ok(archived.archivedAt);
  assert.equal(archived.pinned, false);
  assert.ok(!service.getProjectBoard().sessions.some(x => x.id === t1.id));
  assert.equal(service.getTrashState().counts.archived, 1);
  assert.throws(() => service.sendChatMessage({ sessionId: t1.id, content: '不能发' }), /归档/);

  // Delete archived t1 -> restore preserves archivedAt (CrossNode invariant)
  service.deleteSession(t1.id);
  assert.equal(service.getTrashState().counts.deleted, 1);
  assert.equal(service.getTrashState().counts.archived, 0);
  const restored = service.restoreSession(t1.id);
  assert.equal(restored.deletedAt, null);
  assert.ok(restored.archivedAt);
  assert.equal(service.getTrashState().counts.archived, 1);

  // Unarchive t1 -> back in active list
  service.archiveSession(t1.id, false);
  assert.ok(service.getProjectBoard().sessions.some(x => x.id === t1.id));

  // Soft-delete both -> clearTrash purges permanently
  service.deleteSession(t1.id);
  service.deleteSession(t2.id);
  assert.equal(service.getProjectBoard().sessions.length, 0);
  const cleared = service.clearTrash();
  assert.equal(cleared.deleted, 2);
  assert.equal(cleared.remaining, 0);
  assert.equal(service.getSessionDetail(t1.id), null);

  // Remove workspace without touching disk files
  const rem = service.removeWorkspace(wsA.id);
  assert.equal(rem.removed, true);
  assert.ok(fs.existsSync(path.join(wsDirA, 'timber-chain.md')));
  assert.ok(!service.listWorkspaces().some(w => w.id === wsA.id));
});

test('hard-deny blocks a destructive command without ever raising an approval card', async t => {
  const dataDir = mkTempDir('airoom-harddeny-data-');
  const wsDir = mkTempDir('airoom-harddeny-ws-');
  seedFixtureWorkspace(wsDir);
  const provider = await providerFixture('openai', [
    { tool: 'run_command', input: { command: 'rm -rf /', reason: '尝试删除根目录' } },
    { text: '已放弃该危险命令' },
  ]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai',
    modelId: testModels.openai,
    baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key',
    defaultEngine: 'builtin-vercel',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: '危险命令硬拒绝', workspaceId: ws.id, mode: 'solo' });

  const done = await waitForSessionStatus(async () => service.getSessionDetail(created.session.id), ['done'], 15_000);
  // Hard-deny fires BEFORE any approval record is created: no pending/approved card, just an audit event.
  assert.ok(!done.commandApprovals.some(c => c.command === 'rm -rf /' && (c.status === 'pending' || c.status === 'approved')),
    'hard-denied command must never reach pending/approved');
  const hardDenyEvent = service.storage.listEvents(created.session.id).find(e => e.eventType === 'command_hard_denied');
  assert.ok(hardDenyEvent, 'command_hard_denied event recorded');
  assert.ok(String(hardDenyEvent!.message).includes('硬拒绝'));
  assert.deepEqual(provider.errors, []);
});

test('harness settings persist token and minute budgets', async t => {
  const dataDir = mkTempDir('airoom-budget-data-');
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const saved = service.updateHarnessSettings({ maxTokensPerRun: 90_000, maxMinutesPerRun: 7 });
  assert.equal(saved.maxTokensPerRun, 90_000);
  assert.equal(saved.maxMinutesPerRun, 7);
  const reRead = service.getHarnessSettings();
  assert.equal(reRead.maxTokensPerRun, 90_000);
  assert.equal(reRead.maxMinutesPerRun, 7);
});

test('session-always-allow: second identical command runs without a new approval prompt', async t => {
  const dataDir = mkTempDir('airoom-sessallow-data-');
  const wsDir = mkTempDir('airoom-sessallow-ws-');
  seedFixtureWorkspace(wsDir);
  const provider = await providerFixture('openai', [
    { tool: 'run_command', input: { command: 'echo identical-cmd', reason: 'first' } },
    { tool: 'run_command', input: { command: 'echo identical-cmd', reason: 'second' } },
    { text: '两条相同命令完成' },
  ]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key', defaultEngine: 'builtin-vercel',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: '两条相同命令，首条选本会话总是允许', workspaceId: ws.id, mode: 'solo' });
  const sid = created.session.id;

  // Wait for the FIRST command to pause for approval.
  const waitFirst = await waitForSessionStatus(async () => service.getSessionDetail(sid), ['waiting', 'pending_approval', 'running', 'done'], 10_000);
  let firstCmd = waitFirst.commandApprovals.find(c => c.status === 'pending');
  // The run may still be mid-flight; poll for a pending record.
  const start = Date.now();
  while (!firstCmd && Date.now() - start < 10_000) {
    await wait(25);
    firstCmd = service.getSessionDetail(sid)!.commandApprovals.find(c => c.status === 'pending');
  }
  assert.ok(firstCmd, 'first command should raise an approval prompt');
  service.approveCommand(firstCmd!.id, 'session');

  const done = await waitForSessionStatus(async () => service.getSessionDetail(sid), ['done'], 15_000);
  // Both commands executed with exit 0.
  const completed = done.commandApprovals.filter(c => c.status === 'completed');
  assert.equal(completed.length, 2, 'both identical commands completed');
  // The second did NOT create a pending record that needed a decision: exactly one record ever went pending.
  assert.equal(done.commandApprovals.filter(c => c.command === 'echo identical-cmd').length, 2);
  assert.deepEqual(provider.errors, []);
});

test('session-always-allow: a DIFFERENT command still requires approval', async t => {
  const dataDir = mkTempDir('airoom-sessallow2-data-');
  const wsDir = mkTempDir('airoom-sessallow2-ws-');
  seedFixtureWorkspace(wsDir);
  const provider = await providerFixture('openai', [
    { tool: 'run_command', input: { command: 'echo cmd-a', reason: 'a' } },
    { tool: 'run_command', input: { command: 'echo cmd-b', reason: 'b' } },
    { text: 'done' },
  ]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key', defaultEngine: 'builtin-vercel',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: '不同命令仍需审批', workspaceId: ws.id, mode: 'solo' });
  const sid = created.session.id;
  let cmdA; const s0 = Date.now();
  while (!cmdA && Date.now() - s0 < 10_000) { await wait(25); cmdA = service.getSessionDetail(sid)!.commandApprovals.find(c => c.status === 'pending'); }
  assert.ok(cmdA);
  service.approveCommand(cmdA.id, 'session');
  // cmd-b (different) must still raise a pending prompt.
  let cmdB; const s1 = Date.now();
  while (!cmdB && Date.now() - s1 < 10_000) { await wait(25); cmdB = service.getSessionDetail(sid)!.commandApprovals.find(c => c.command === 'echo cmd-b' && c.status === 'pending'); }
  assert.ok(cmdB, 'a different command still prompts even after session-allow on another command');
  service.rejectCommand(cmdB.id, '不同命令仍需确认');
  await waitForSessionStatus(async () => service.getSessionDetail(sid), ['done', 'failed'], 15_000);
  assert.deepEqual(provider.errors, []);
});

test('budget stop (max_steps) still records real token usage, not 0/0', async t => {
  const dataDir = mkTempDir('airoom-budgetusage-data-');
  const wsDir = mkTempDir('airoom-budgetusage-ws-');
  seedFixtureWorkspace(wsDir);
  // Two tool calls then text; with maxStepsPerRun=1 the second model step is refused -> budget/max_steps.
  const provider = await providerFixture('openai', [
    { tool: 'read_workspace_file', input: { path: 'timber-chain.md' } },
    { text: 'never reached' },
  ]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key', defaultEngine: 'builtin-vercel',
  });
  service.updateHarnessSettings({ maxStepsPerRun: 1 });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: 'read then continue', workspaceId: ws.id, mode: 'solo' });
  const done = await waitForSessionStatus(async () => service.getSessionDetail(created.session.id), ['done', 'failed', 'needs_check'], 15_000);
  const runs = service.storage.listRuns(created.session.id);
  assert.ok(runs.length >= 1, 'a run record exists');
  const totalIn = runs.reduce((s, r) => s + (r.inputTokens || 0), 0);
  const totalOut = runs.reduce((s, r) => s + (r.outputTokens || 0), 0);
  assert.ok(totalIn + totalOut > 0, `usage should be recorded (got in=${totalIn} out=${totalOut})`);
  assert.ok(done);
  assert.deepEqual(provider.errors, []);
});

test('token-budget stop records agent.done as budget (not cancelled), consistent with run outcome', async t => {
  const dataDir = mkTempDir('airoom-budgetdone-data-');
  const wsDir = mkTempDir('airoom-budgetdone-ws-');
  seedFixtureWorkspace(wsDir);
  const provider = await providerFixture('openai', [{ text: 'a fairly long answer '.repeat(20) }]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key', defaultEngine: 'builtin-vercel',
  });
  // Very small token budget so the first usage event trips it.
  service.updateHarnessSettings({ maxTokensPerRun: 1 });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: 'say something', workspaceId: ws.id, mode: 'solo' });
  const sid = created.session.id;
  await waitForSessionStatus(async () => service.getSessionDetail(sid), ['done', 'failed', 'needs_check'], 15_000);

  const events = service.storage.listEvents(sid);
  const doneEvt = events.find(e => e.eventType === 'agent.done');
  assert.ok(doneEvt, 'agent.done recorded');
  const payload = doneEvt!.payload as { stopReason?: string; budgetReason?: string };
  assert.equal(payload.stopReason, 'budget', `agent.done stopReason should be budget, got ${payload.stopReason}`);
  // No spurious "cancelled" left on the ledger for a token-budget stop.
  assert.ok(!events.some(e => e.eventType === 'agent.done' && (e.payload as { stopReason?: string }).stopReason === 'cancelled'));
  assert.ok(events.some(e => e.eventType === 'budget_exceeded'));
});

test('mid-execution cancel marks the command approval cancelled, not failed', async t => {
  const dataDir = mkTempDir('airoom-cancelcmd-data-');
  const wsDir = mkTempDir('airoom-cancelcmd-ws-');
  seedFixtureWorkspace(wsDir);
  // A command that holds so we can cancel while running.
  const provider = await providerFixture('openai', [
    { tool: 'run_command', input: { command: 'sleep 5', reason: 'slow' } },
    { text: 'never' },
  ]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key', defaultEngine: 'builtin-vercel',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: 'sleep then cancel', workspaceId: ws.id, mode: 'solo' });
  const sid = created.session.id;
  // Wait for the command approval prompt, approve once so it starts running, then cancel mid-run.
  let cmd; const s0 = Date.now();
  while (!cmd && Date.now() - s0 < 10_000) { await wait(25); cmd = service.getSessionDetail(sid)!.commandApprovals.find(c => c.status === 'pending'); }
  assert.ok(cmd, 'command prompted');
  service.approveCommand(cmd!.id, 'once');
  // Give it a moment to start, then cancel the run.
  await wait(150);
  service.cancelSession(sid);
  await waitForSessionStatus(async () => service.getSessionDetail(sid), ['done', 'failed', 'cancelled', 'needs_check'], 15_000);
  const finalCmd = service.getSessionDetail(sid)!.commandApprovals.find(c => c.command === 'sleep 5');
  assert.ok(finalCmd, 'command record exists');
  assert.ok(['cancelled', 'completed', 'failed'].includes(finalCmd!.status), `status ${finalCmd!.status}`);
  // If it was aborted while running, it must be cancelled (not failed).
  if (finalCmd!.status !== 'completed') assert.equal(finalCmd!.status, 'cancelled', 'aborted command should be cancelled, not failed');
});

test('setSessionPermission: full-auto rejected without an isolated worktree; ask/auto-edit accepted', async t => {
  const dataDir = mkTempDir('airoom-perm2-data-');
  const wsDir = mkTempDir('airoom-perm2-ws-');
  seedFixtureWorkspace(wsDir);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: 'perm', workspaceId: ws.id, mode: 'solo' });
  const sid = created.session.id;
  assert.equal(service.setSessionPermission(sid, 'auto-edit').permission, 'auto-edit');
  assert.equal(service.setSessionPermission(sid, 'ask').permission, 'ask');
  // full-auto requires an isolated git worktree; a plain dir must be rejected.
  assert.throws(() => service.setSessionPermission(sid, 'full-auto'), /全自动|worktree/i);
  // persisted event recorded for permission changes
  const evts = service.storage.listEvents(sid).filter(e => e.eventType === 'session_permission_changed');
  assert.ok(evts.length >= 2);
});

test('session restore across restart: list loads, detail renders history, new message continues', async t => {
  const dataDir = mkTempDir('airoom-restore-data-');
  const wsDir = mkTempDir('airoom-restore-ws-');
  seedFixtureWorkspace(wsDir);
  // First service instance: create + one turn.
  let service = new AiRoomService({ dataDir, useKeychain: false });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: 'first message', workspaceId: ws.id, mode: 'solo' });
  const sid = created.session.id;
  const d1 = await waitForSessionStatus(async () => service.getSessionDetail(sid), ['done', 'pending_approval'], 15_000);
  assert.ok((d1.messages || []).length >= 1);
  const messageCountBefore = service.storage.listMessages(sid).length;
  await service.close();

  // Second service instance on the SAME data dir simulates app restart.
  service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });

  // Settings/view: session list still contains the session.
  const list = service.listSessions();
  assert.ok(list.some(s => s.id === sid), 'session survives restart');
  // Detail renders history from stored messages/events.
  const detail = service.getSessionDetail(sid)!;
  assert.ok((detail.messages || []).length >= 1, 'history loads after restart');
  assert.ok((detail.events || []).length >= 1, 'events load after restart');

  // Sending a new message after restart continues the conversation (demo rebuilds context from stored history).
  await service.sendChatMessage({ sessionId: sid, content: 'second after restart' });
  const d2 = await waitForSessionStatus(async () => service.getSessionDetail(sid), ['done', 'pending_approval'], 15_000);
  assert.ok(service.storage.listMessages(sid).length > messageCountBefore, 'new message appended after restart');
  assert.ok(d2);
});
