import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, SessionRecord } from '@ai-room/contracts';
import { CodexRunner, detectLocalClis, resolveCliBinary } from '@ai-room/runners';
import { AiRoomService } from '@ai-room/runtime';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function tempRoot(prefix = 'ai-room-p1-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function writeFakeCodexScript(scriptPath: string) {
  writeFileSync(scriptPath, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('codex-cli 0.177.1-mock');
  process.exit(0);
}

import { createInterface } from 'node:readline';
const emit = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const iter = createInterface({input:process.stdin})[Symbol.asyncIterator]();
async function read(){ return JSON.parse((await iter.next()).value); }
if (args[0] !== 'app-server') process.exit(1);
const init = await read();
emit({id:init.id,result:{}});
await read();
const req = await read();
const isResume = req.method === 'thread/resume';
const threadId = req.params.threadId || 'thr_p1_mock_01';
const sandboxMode = req.params.sandbox;
const workdir = req.params.cwd;
emit({id:req.id,result:{thread:{id:threadId}}});
const start = await read();
const stdin = start.params.input[0].text;
emit({id:start.id,result:{turn:{id:'turn1'}}});
const notify = (method, params) => emit({method, params:{threadId,turnId:'turn1', ...params}});
const item = (phase, item) => notify('item/'+phase,{item});
item('completed',{id:'r1',type:'reasoning',summary:['Inspecting task requirements']});
const cmd = {id:'c1',type:'commandExecution',command:'echo codex-ok'};
if(!stdin.includes('CHECK_TOOL_CEILING'))item('started',cmd);
const approval = async (id,method,params) => {
  emit({id,method,params:{threadId,turnId:'turn1',...params}});
  const response = await read();
  if(response.id!==id) process.exit(2);
  return response.result.decision;
};
let decision = '';
if (stdin.includes('ASK_APPROVAL')) {
  decision = await approval(9,'item/commandExecution/requestApproval',{itemId:'c1',command:cmd.command,cwd:workdir});
}
if(!stdin.includes('CHECK_TOOL_CEILING'))item('completed',{...cmd,aggregatedOutput:'codex-ok',exitCode:0,status:'completed'});
if (stdin.includes('WRITE_WORKTREE_FILE') || stdin.includes('ASK_APPROVAL')) {
  const file = {id:'f1',type:'fileChange',changes:[{path:'codex-output.txt',diff:'+ revised'}]};
  item('started',file);
  const allowed = !decision || (await approval(10,'item/fileChange/requestApproval',{itemId:'f1'}))==='accept';
  if (req.params.dynamicTools || (isResume && req.params.approvalPolicy==='never')) {
    if (req.params.approvalPolicy !== 'never' || sandboxMode !== 'read-only' || (decision && allowed)) process.exit(4);
    emit({id:11,method:'item/tool/call',params:{threadId,turnId:'turn1',tool:'propose_file_change',callId:'broker1',
      arguments:{path:'codex-output.txt',content:decision?'revised':'produced by codex in isolated worktree\\n'}}});
    const response=await read();
    if (!response.result.success) process.exit(5);
  } else if (allowed) writeFileSync(join(workdir, 'codex-output.txt'), decision ? 'revised' : 'produced by codex in isolated worktree\\n', 'utf8');
  item('completed',{...file,status:allowed?'completed':'failed'});
}
if(stdin.includes('CHECK_TOOL_CEILING')){
  const call=async(id,tool,args)=>{
    emit({id,method:'item/tool/call',params:{threadId,turnId:'turn1',tool,callId:'bound'+id,arguments:args}});
    const response=await read();
    return response.result.success;
  };
  const one=await call(50,'read_workspace_file',{path:'scope.md'});
  const two=await call(51,'read_workspace_file',{path:'scope.md'});
  const last=await call(52,'complete_task',{summary:'核对完成',artifacts:[],status:'done'});
  if(!one||two||!last)process.exit(27);
}
const report = { decision,
  isResume,
  threadId,
  sandboxMode,
  workdir,
  promptLen: stdin.trim().length,
  hasDangerousFlag: args.some(a => /danger/i.test(a)),
  envChecks: {
    hasHome: typeof process.env.HOME === 'string' && process.env.HOME.length > 0,
    openaiBaseUrl: process.env.OPENAI_BASE_URL ?? null,
    hasAnthropicSecret: 'ANTHROPIC_API_KEY' in process.env,
    hasAwsSecret: 'AWS_SECRET_ACCESS_KEY' in process.env,
    hasGithubSecret: 'GITHUB_TOKEN' in process.env,
  },
};

item('completed',{id:'m1',type:'agentMessage',text:JSON.stringify(report)});
notify('thread/tokenUsage/updated',{tokenUsage:{last:{inputTokens:120,outputTokens:45,cachedInputTokens:30}}});
notify('turn/completed',{turn:{id:'turn1',status:'completed'}});
`, 'utf8');
  chmodSync(scriptPath, 0o755);
}

test('P1: detectLocalClis probes binary path, version, local auth, and runnable state safely', t => {
  const { root, cleanup } = tempRoot('ai-room-p1-detect-');
  t.after(cleanup);

  const binDir = join(root, 'bin');
  const fakeHome = join(root, 'home');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(fakeHome, '.codex'), { recursive: true });
  writeFileSync(join(fakeHome, '.codex', 'auth.json'), '{"tokens":{}}\n', 'utf8');

  const fakeCodexBin = join(binDir, 'codex');
  writeFileSync(fakeCodexBin, '#!/bin/sh\necho "codex-cli 0.177.1"\n', 'utf8');
  chmodSync(fakeCodexBin, 0o755);

  const clis = detectLocalClis(
    { env: { PATH: binDir, HOME: fakeHome }, homeDir: fakeHome },
    new Set(['acp:codex', 'acp:claude']),
  );

  const codex = clis.find(c => c.id === 'codex')!;
  assert.equal(codex.installed, true);
  assert.equal(codex.source, 'path');
  assert.equal(codex.binaryPath, fakeCodexBin);
  assert.equal(codex.version, 'codex-cli 0.177.1');
  assert.equal(codex.hasLocalAuth, true);
  assert.equal(codex.runnable, true);
  assert.equal(codex.sandboxSupport, 'native-os');

  for (const id of ['agy', 'dsh'] as const) {
    const detect = detectLocalClis({ env: { PATH: binDir, ['AI_ROOM_' + id.toUpperCase() + '_BIN']: fakeCodexBin }, homeDir: fakeHome, skipVersionProbe: true }).find(cli => cli.id === id)!;
    assert.equal(detect.installed, true);
    assert.equal(detect.runnable, false);
    assert.equal(detect.engine, null);
  }
  const gemini = clis.find(c => c.id === 'gemini')!;
  assert.equal(gemini.label, 'Gemini CLI');
  assert.match(gemini.note ?? '', /不是 Antigravity/);

  const opencode = clis.find(c => c.id === 'opencode')!;
  assert.equal(opencode.label, 'OpenCode');
  assert.equal(opencode.installed, false);
  assert.equal(opencode.runnable, false);
  assert.equal(opencode.source, 'missing');
});

test('P1: resolveCliBinary finds Codex shipped inside ChatGPT.app when it is not on PATH', t => {
  const { root, cleanup } = tempRoot('ai-room-p1-appbundle-');
  t.after(cleanup);
  const apps = join(root, 'Applications');
  const bundleBin = join(apps, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS');
  mkdirSync(bundleBin, { recursive: true });
  const codexBin = join(bundleBin, 'codex');
  writeFileSync(codexBin, '#!/bin/sh\necho "codex-cli 0.177.0"\n', 'utf8');
  chmodSync(codexBin, 0o755);
  const fakeHome = join(root, 'home');
  mkdirSync(fakeHome, { recursive: true });
  const emptyBin = join(root, 'empty-bin');
  mkdirSync(emptyBin, { recursive: true });

  const opts = { env: { PATH: emptyBin, HOME: fakeHome }, homeDir: fakeHome, appBundleRoots: [apps] };
  assert.deepEqual(resolveCliBinary('codex', opts), { source: 'app-bundle', binaryPath: codexBin });
  const codex = detectLocalClis(opts, new Set(['acp:codex'])).find(c => c.id === 'codex')!;
  assert.equal(codex.installed, true);
  assert.equal(codex.source, 'app-bundle');
  assert.equal(codex.version, 'codex-cli 0.177.0');
  assert.equal(codex.runnable, true);
  assert.equal(resolveCliBinary('codex', { ...opts, appBundleRoots: [] }).source, 'missing');
});

test('P1: CodexRunner streams JSONL events, resumes threads, scrubs secrets, and enforces OS sandbox flags', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p1-codex-');
  const prevSecrets = {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
  };
  process.env.ANTHROPIC_API_KEY = 'sk-ant-must-not-leak';
  process.env.AWS_SECRET_ACCESS_KEY = 'aws-must-not-leak';
  process.env.GITHUB_TOKEN = 'ghp-must-not-leak';
  t.after(() => {
    for (const [k, v] of Object.entries(prevSecrets)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    cleanup();
  });

  const mockCodex = join(root, 'fake-codex.mjs');
  writeFakeCodexScript(mockCodex);

  const runner = new CodexRunner(
    { openai: { apiKey: 'test-key', baseUrl: 'http://127.0.0.1:3425/v1' } },
    { command: process.execPath, argsPrefix: [mockCodex] },
  );

  assert.deepEqual(await runner.preflight({ provider: 'openai', modelId: 'gpt-5-codex' }), { ok: true });
  assert.equal((await runner.preflight({ provider: 'demo', modelId: 'local-demo-v1' })).ok, false);

  const events: AgentEvent[] = [];
  const baseSession: SessionRecord = {
    id: 'sess-codex-1',
    workspaceId: null,
    title: 'Codex Test',
    prompt: 'first',
    mode: 'solo',
    source: 'desktop',
    origin: 'personal',
    authority: 'personal',
    leadRoleId: 'ernie',
    permission: 'ask',
    engine: 'acp:codex',
    provider: 'openai',
    modelId: 'gpt-5-codex',
    status: 'ready',
    budgetCalls: 10,
    spentCalls: 0,
    outputText: '',
    notes: [],
    evidence: {},
    pinned: false,
    archivedAt: null,
    deletedAt: null,
    parentSessionId: null,
    dispatchDependsOn: null,
    engineSessionRef: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const handle = await runner.start({
    session: baseSession,
    role: { id: 'ernie', name: 'Ernie', engine: 'acp:codex', systemPrompt: 'You are Codex.', defaultPermission: 'ask', harnessTools: [], canDispatch: false },
    cwd: root,
    systemPrompt: 'You are Codex.',
    harnessTools: [],
    modelConfig: { provider: 'openai', modelId: 'gpt-5-codex' },
    permissionGate: async () => 'deny',
    emit: ev => events.push(ev),
  });
  t.after(async () => { await handle.dispose(); });

  await handle.prompt({ text: 'first turn' });
  assert.equal(handle.engineSessionRef(), 'thr_p1_mock_01');

  const firstText = events
    .filter((e): e is Extract<AgentEvent, { type: 'text.delta' }> => e.type === 'text.delta')
    .map(e => e.text)
    .join('');
  const firstReport = JSON.parse(firstText) as {
    isResume: boolean;
    sandboxMode: string;
    hasDangerousFlag: boolean;
    envChecks: Record<string, unknown>;
  };

  assert.equal(firstReport.isResume, false);
  assert.equal(firstReport.sandboxMode, 'read-only');
  assert.equal(firstReport.hasDangerousFlag, false);
  assert.equal(firstReport.envChecks.hasHome, true);
  assert.equal(firstReport.envChecks.openaiBaseUrl, 'http://127.0.0.1:3425/v1');
  assert.equal(firstReport.envChecks.hasAnthropicSecret, false);
  assert.equal(firstReport.envChecks.hasAwsSecret, false);
  assert.equal(firstReport.envChecks.hasGithubSecret, false);

  assert.ok(events.some(e => e.type === 'thinking.delta'));
  assert.ok(events.some(e => e.type === 'tool.start' && e.tool === 'bash'));
  assert.ok(events.some(e => e.type === 'tool.output' && e.chunk.includes('codex-ok')));
  assert.ok(events.some(e => e.type === 'tool.end' && e.ok === true));
  assert.ok(events.some(e => e.type === 'usage' && e.inputTokens === 120 && e.outputTokens === 45 && e.cacheReadTokens === 30));

  // Turn 2 resumes the thread natively via `thread/resume`.
  const turn2Start = events.length;
  await handle.prompt({ text: 'second turn' });
  const secondText = events.slice(turn2Start)
    .filter((e): e is Extract<AgentEvent, { type: 'text.delta' }> => e.type === 'text.delta')
    .map(e => e.text)
    .join('');
  const secondReport = JSON.parse(secondText) as { isResume: boolean; threadId: string };
  assert.equal(secondReport.isResume, true);
  assert.equal(secondReport.threadId, 'thr_p1_mock_01');
});

test('P1: Personal Agent dispatches Codex worker into isolated Git worktree, reviews, requests rework and merges only approved changes', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p1-dispatch-');
  t.after(cleanup);

  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(join(repoDir, 'README.md'), '# Main Repo\n', 'utf8');

  const noHooks = join(root, 'no-hooks');
  const git = (...args: string[]) => execFileSync('git', ['-C', repoDir, '-c', `core.hooksPath=${noHooks}`, ...args], { stdio: 'ignore' });
  git('init');
  git('add', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'init');

  const mockCodex = join(root, 'fake-codex.mjs');
  writeFakeCodexScript(mockCodex);

  const service = new AiRoomService({
    dataDir,
    useKeychain: false,
    runnerFactories: {
      'acp:codex': connections => new CodexRunner(connections, { command: process.execPath, argsPrefix: [mockCodex] }),
    },
  });
  t.after(async () => { await service.close(); });

  const ws = service.registerWorkspace(repoDir, { displayName: 'Demo Repo' });
  service.updateHarnessSettings({ defaultPermission: 'auto-edit' });

  const parent = service.createSession({
    workspaceId: ws.id,
    origin: 'personal',
    mode: 'manual',
    prompt: 'Coordinate Codex worker',
  }).session;
  assert.equal(parent.authority, 'personal');
  assert.equal(parent.permission, 'auto-edit');

  const dispatched = await service.dispatchTaskFromTool(parent.id, {
    title: 'Codex 隔离实现',
    brief: 'WRITE_WORKTREE_FILE 并汇报结果',
    roleId: 'ernie',
    engine: 'acp:codex',
    permission: 'auto-edit',
    isolatedWorktree: true,
  });

  assert.ok(dispatched.taskId);
  assert.ok(dispatched.worktreePath);
  assert.notEqual(dispatched.worktreePath, repoDir);
  const worker = service.getProjectBoard().sessions.find(row => row.id === dispatched.taskId)!;
  assert.equal(worker.projectWorkspaceId, ws.id);
  assert.notEqual(worker.workspaceId, ws.id);
  assert.equal(worker.workspaceId, service.getSessionDetail(dispatched.taskId)?.session.workspaceId);

  for (let i = 0; i < 150 && (service.activeRunCount > 0 || service.storage.getSession(dispatched.taskId)?.status !== 'done'); i++) {
    await wait(25);
  }

  const child = service.getSessionDetail(dispatched.taskId)!;
  assert.equal(child.session.status, 'done');
  assert.equal(child.session.engine, 'acp:codex');
  assert.equal(child.session.authority, 'worker');

  // Verify isolation: new file exists in worktree, main repo stays untouched!
  assert.equal(existsSync(join(repoDir, 'codex-output.txt')), false);
  assert.equal(existsSync(join(dispatched.worktreePath!, 'codex-output.txt')), true);
  assert.match(readFileSync(join(dispatched.worktreePath!, 'codex-output.txt'), 'utf8'), /isolated worktree/);

  // Verify report inside Codex output confirms read-only sandbox & no dangerous flag.
  const codexReport = JSON.parse(child.session.outputText) as { sandboxMode: string; hasDangerousFlag: boolean };
  assert.equal(codexReport.sandboxMode, 'read-only');
  assert.equal(codexReport.hasDangerousFlag, false);

  // Dispatch board shows worktreePath, diffStat, canAccept, and acceptance closes the loop & cleans worktree.
  const boardBefore = service.listDispatchBoard(parent.id);
  const entry = boardBefore.find(item => item.taskId === dispatched.taskId)!;
  assert.equal(entry.engine, 'acp:codex');
  assert.equal(entry.worktreePath, dispatched.worktreePath);
  assert.match(entry.diffStat || '', /codex-output\.txt/);
  assert.equal(entry.accepted, false);
  assert.equal(entry.canAccept, true);

  const staged = service.acceptDispatchFromBoard(parent.id, dispatched.taskId);
  assert.equal(staged.accepted, false);
  assert.equal(staged.changeIds?.length, 1);
  assert.equal(existsSync(join(repoDir, 'codex-output.txt')), false);
  service.reworkDispatch(parent.id, dispatched.taskId, 'ASK_APPROVAL');
  assert.equal(service.storage.getChangeSet(staged.changeIds![0])?.status, 'rejected');
  assert.equal(service.getSessionDetail(dispatched.taskId)?.commandApprovals.some(c=>c.status==='pending'),false);
  for (let n = 0; n < 100 && service.activeRunCount; n++) await wait(25);
  assert.match(service.getDispatchedTask(dispatched.taskId, parent.id)!.output, /decline/);
  assert.equal(readFileSync(join(dispatched.worktreePath!, 'codex-output.txt'), 'utf8'), 'revised');
  writeFileSync(join(dispatched.worktreePath!, 'README.md'), 'worker revision');
  writeFileSync(join(repoDir, 'README.md'), 'pending user edit');
  assert.throws(() => service.acceptDispatchFromBoard(parent.id, dispatched.taskId), /冲突/);
  assert.equal(readFileSync(join(repoDir, 'README.md'), 'utf8'), 'pending user edit');
  writeFileSync(join(repoDir, 'README.md'), '# Main Repo\n');
  const review = service.acceptDispatchFromBoard(parent.id, dispatched.taskId);
  assert.equal(review.accepted, false);
  assert.deepEqual(service.acceptDispatchFromBoard(parent.id, dispatched.taskId).changeIds, review.changeIds);
  assert.equal(existsSync(join(repoDir, 'codex-output.txt')), false);
  assert.equal(review.changeIds!.length, 2);
  await service.approveChangeSet(review.changeIds![0]);
  assert.equal(readFileSync(join(repoDir, 'README.md'), 'utf8'), 'worker revision');
  assert.equal(existsSync(join(repoDir, 'codex-output.txt')), false);
  const left = service.acceptDispatchFromBoard(parent.id, dispatched.taskId);
  assert.equal(left.accepted, false);
  assert.equal(left.changeIds!.length, 1);
  await service.approveChangeSet(left.changeIds![0]);
  assert.equal(readFileSync(join(repoDir, 'codex-output.txt'), 'utf8'), 'revised');
  const accepted = service.acceptDispatchFromBoard(parent.id, dispatched.taskId, {
    note: '输出已核对，隔离有效',
    cleanupWorktree: true,
  });
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.worktreeRemoved, false, 'uncommitted worker output must never be force-deleted on accept');
  assert.match(accepted.worktreeKeptReason ?? '', /未合并的改动/);
  assert.equal(existsSync(join(dispatched.worktreePath!, 'codex-output.txt')), true);

  const boardAfter = service.listDispatchBoard(parent.id);
  assert.equal(boardAfter.find(item => item.taskId === dispatched.taskId)?.accepted, true);
});

test('P1: already-dispatched subtask can switch engine/model (e.g. to acp:codex) and rerun cleanly', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p1-subtask-reconfig-');
  t.after(cleanup);

  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(join(repoDir, 'README.md'), '# Subtask Reconfig\n', 'utf8');

  const mockCodex = join(root, 'fake-codex.mjs');
  writeFakeCodexScript(mockCodex);

  const service = new AiRoomService({
    dataDir,
    useKeychain: false,
    runnerFactories: {
      'acp:codex': connections => new CodexRunner(connections, { command: process.execPath, argsPrefix: [mockCodex] }),
    },
  });
  t.after(async () => { await service.close(); });

  service.configureProvider({
    serviceId: 'codex-svc',
    serviceName: 'Magpie · Codex',
    engine: 'acp:codex',
    provider: 'openai',
    baseUrl: 'http://127.0.0.1:3425/v1',
    modelId: 'gpt-5-codex',
  });

  const ws = service.registerWorkspace(repoDir, { displayName: 'Subtask Repo' });
  const planned = service.createSession({
    workspaceId: ws.id,
    mode: 'auto',
    origin: 'office',
    prompt: '先初稿再复核',
    engine: 'builtin-demo',
    provider: 'demo',
    modelId: 'local-demo-v1',
  });
  assert.equal(planned.subtasks.length, 2);

  // Approve plan with Demo first so both steps complete.
  service.approveAutoPlan({ sessionId: planned.session.id, budgetCalls: 2 });
  for (let i = 0; i < 150 && (service.activeRunCount > 0 || service.getSessionDetail(planned.session.id)?.session.status === 'running'); i++) {
    await wait(20);
  }
  const waiting = service.getSessionDetail(planned.session.id)!;
  if (waiting.handoffs[0]?.status === 'pending') {
    service.acceptHandoff(waiting.handoffs[0].id);
    for (let i = 0; i < 150 && (service.activeRunCount > 0 || service.getSessionDetail(planned.session.id)?.session.status === 'running'); i++) {
      await wait(20);
    }
  }

  const before = service.getSessionDetail(planned.session.id)!;
  assert.ok(['done', 'pending_approval'].includes(before.session.status));
  const reviewStep = before.subtasks[1];

  // Now reconfigure the ALREADY-COMPLETED review step to switch role + engine (acp:codex) + model, and rerun it!
  service.configureSubtask({
    sessionId: planned.session.id,
    subtaskId: reviewStep.id,
    roleId: 'codex',
    serviceId: 'codex-svc',
    engine: 'acp:codex',
    provider: 'openai',
    modelId: 'gpt-5-codex',
    rerun: true,
  });
  for (let i = 0; i < 150 && (service.activeRunCount > 0 || service.getSessionDetail(planned.session.id)?.session.status === 'running'); i++) {
    await wait(25);
  }

  const after = service.getSessionDetail(planned.session.id)!;
  assert.ok(['done', 'pending_approval'].includes(after.session.status));
  const updatedReview = after.subtasks.find(s => s.id === reviewStep.id)!;
  assert.equal(updatedReview.roleId, 'codex');
  assert.equal(updatedReview.serviceId, 'codex-svc');
  assert.equal(updatedReview.engine, 'acp:codex');
  assert.equal(updatedReview.modelId, 'gpt-5-codex');
  assert.equal(updatedReview.status, 'done');
  assert.equal(updatedReview.retryCount, 1);
  // Output now comes from the Codex mock runner (JSON report).
  const parsed = JSON.parse(updatedReview.outputText) as { sandboxMode: string };
  assert.equal(parsed.sandboxMode, 'read-only');
  assert.equal(service.listDispatchBoard(planned.session.id).length, 2);
  service.reworkDispatch(planned.session.id, reviewStep.id, '再核对一次');
  for (let n = 0; n < 100 && service.activeRunCount; n++) await wait(25);
  assert.equal(service.getDispatchedTask(reviewStep.id, planned.session.id)?.status, 'done');
  assert.equal(service.acceptDispatchFromBoard(planned.session.id, reviewStep.id).accepted, true);
  assert.throws(() => service.reworkDispatch(planned.session.id, reviewStep.id, '重复返工'));
});

test('Codex 工位在工具上限前保留最后一次交付，越界读取不占用 complete_task',async t=>{
  const {root,cleanup}=tempRoot();
  const script=join(root,'mock-codex.mjs');
  writeFakeCodexScript(script);
  const service=new AiRoomService({dataDir:join(root,'data'),useKeychain:false,runnerFactories:{
    'acp:codex':conn=>new CodexRunner(conn,{command:process.execPath,argsPrefix:[script]})
  }});
  t.after(async()=>{await service.close();cleanup()});
  const dir=join(root,'ws');mkdirSync(dir);writeFileSync(join(dir,'scope.md'),'example');
  const ws=service.registerWorkspace(dir);
  service.setDefaultEngine('acp:codex');
  service.updateHarnessSettings({maxStepsPerRun:2});
  const parent=service.createSession({workspaceId:ws.id,origin:'personal',mode:'manual',prompt:'scope'});
  const child=service.dispatchManual({sessionId:parent.session.id,title:'CHECK_TOOL_CEILING',roleId:'codex',
    serviceId:'@local/codex',modelId:'test',isolatedWorktree:false});
  for(let i=0;i<200;i++){
    if(service.getSessionDetail(child.taskId)?.runs[0]?.endedAt)break;
    await wait(15);
  }
  const d=service.getSessionDetail(child.taskId)!;
  assert.equal(d.session.status,'done');
  assert.deepEqual(d.events.filter(e=>e.eventType==='tool_call_start').map(e=>e.payload.toolName).sort(),['complete_task','read_workspace_file']);
  assert.equal(service.listDispatchBoard(parent.session.id)[0].delivery?.ready,true);
});
