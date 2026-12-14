import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { AiRoomService } from '@ai-room/runtime';
import { createHarnessTools, HARNESS_TOOL_LIST } from '@ai-room/tools';

function mkTempDir(p: string): string { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }

test('createHarnessTools exposes the 7 named tools with JSON schemas', () => {
  const tools = createHarnessTools({
    sessionId: 's', listRoles: () => [], dispatchTask: async () => ({ taskId: 't', depth: 1 }),
    listDispatchedTasks: () => [], getDispatchedTask: () => null, cancelDispatchedTask: () => ({ cancelled: true }),
    reportProgress: () => {}, completeTask: () => {},
  });
  assert.deepEqual(tools.map(t => t.name).sort(), [...HARNESS_TOOL_LIST].sort());
  assert.equal(tools.length, 7);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(typeof t.execute, 'function');
    assert.equal(typeof t.resourceFor, 'function');
  }
});

test('dispatch_task creates a real background child session that runs; depth + list/get wired', async t => {
  const dataDir = mkTempDir('airoom-ht-data-');
  const wsDir = mkTempDir('airoom-ht-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 5 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });

  // Parent is an assistant (opus/luma) session.
  const parent = service.createSession({ prompt: 'orchestrate', workspaceId: ws.id, mode: 'solo', leadRoleId: 'opus', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  const parentId = parent.session.id;

  const { taskId, depth } = await service.dispatchTaskFromTool(parentId, {
    title: 'write catalog', brief: 'produce a short catalog', roleId: 'iris',
  });
  assert.ok(taskId && taskId !== parentId, 'child task created');
  assert.equal(depth, 1, 'depth 1');
  const child = service.getSessionDetail(taskId)!.session;
  assert.equal(child.parentSessionId, parentId, 'lineage recorded in sessions.task_id');
  assert.equal(child.leadRoleId, 'iris');

  // The dispatched child really runs (demo engine completes) — poll listDispatchedTasks.
  const start = Date.now();
  let listed: any[] = [];
  while (Date.now() - start < 8000) {
    listed = service.listDispatchedTasks(parentId);
    const c = listed.find(x => x.taskId === taskId);
    if (c && ['done', 'failed', 'pending_approval', 'needs_check'].includes(c.status)) break;
    await wait(30);
  }
  assert.ok(listed.some(x => x.taskId === taskId), 'list_tasks shows the child');
  const got = service.getDispatchedTask(taskId)!;
  assert.equal(got.taskId, taskId);
  assert.ok(['done', 'failed', 'pending_approval', 'needs_check', 'running'].includes(got.status), `child ran, status=${got.status}`);
});

test('dispatch depth is capped at 2 (grandchild cannot dispatch a third level)', async t => {
  const dataDir = mkTempDir('airoom-ht2-data-');
  const wsDir = mkTempDir('airoom-ht2-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 1 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });
  // Only canDispatch roles can dispatch, so the chain uses a mid role configured as dispatch-capable.
  service.configureRole('iris', { canDispatch: true });
  const parent = service.createSession({ prompt: 'p', workspaceId: ws.id, mode: 'solo', leadRoleId: 'opus', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  const d1 = await service.dispatchTaskFromTool(parent.session.id, { title: 'l1', brief: 'b', roleId: 'iris' });
  assert.equal(d1.depth, 1);
  // The depth-1 child (iris, now dispatch-capable) can dispatch one more (depth 2).
  const d2 = await service.dispatchTaskFromTool(d1.taskId, { title: 'l2', brief: 'b', roleId: 'iris' });
  assert.equal(d2.depth, 2);
  // Depth 3 must be rejected.
  await assert.rejects(() => service.dispatchTaskFromTool(d2.taskId, { title: 'l3', brief: 'b', roleId: 'iris' }), /深度|上限|depth/i);
});

test('cancel_task and report/complete update dispatched state', async t => {
  const dataDir = mkTempDir('airoom-ht3-data-');
  const wsDir = mkTempDir('airoom-ht3-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 30 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });
  const parent = service.createSession({ prompt: 'p', workspaceId: ws.id, mode: 'solo', leadRoleId: 'opus', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  const { taskId } = await service.dispatchTaskFromTool(parent.session.id, { title: 'long', brief: 'b', roleId: 'iris' });
  const cancelled = service.cancelDispatchedTask(taskId);
  assert.equal(cancelled.cancelled, true);
  assert.equal(service.getDispatchedTask(taskId)!.status, 'cancelled');

  // report_progress + complete_task on the parent itself (self-report path)
  service.reportSessionProgress(parent.session.id, 'halfway', 50);
  service.completeSessionTask(parent.session.id, 'all done', ['out.md'], 'done');
  const after = service.getSessionDetail(parent.session.id)!.session;
  assert.equal(after.status, 'done');
  assert.match(after.outputText, /all done/);
  const evTypes = service.storage.listEvents(parent.session.id).map(e => e.eventType);
  assert.ok(evTypes.includes('progress_report'));
  assert.ok(evTypes.includes('task_completed'));
});

test('dispatch_task tool executes against the service (real child session) via createHarnessTools', async t => {
  const dataDir = mkTempDir('airoom-ht4-data-');
  const wsDir = mkTempDir('airoom-ht4-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 3 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });
  const parent = service.createSession({ prompt: 'p', workspaceId: ws.id, mode: 'solo', leadRoleId: 'opus', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  const parentId = parent.session.id;

  // Build the same context the run injects (mirrors AiRoomService#harnessToolContext), then drive execute().
  const ctx = {
    sessionId: parentId,
    listRoles: () => service.listDispatchableRoles(),
    dispatchTask: (input: any) => service.dispatchTaskFromTool(parentId, input),
    listDispatchedTasks: () => service.listDispatchedTasks(parentId),
    getDispatchedTask: (taskId: string) => service.getDispatchedTask(taskId),
    cancelDispatchedTask: (taskId: string) => service.cancelDispatchedTask(taskId),
    reportProgress: (text: string, percent?: number) => service.reportSessionProgress(parentId, text, percent),
    completeTask: (summary: string, artifacts?: string[], status?: 'done' | 'blocked') => service.completeSessionTask(parentId, summary ?? '', artifacts ?? [], status ?? 'done'),
  };
  const tools = createHarnessTools(ctx);
  const dispatch = tools.find(x => x.name === 'dispatch_task')!;
  const out = await dispatch.execute('*', new AbortController().signal, { title: 'by tool', brief: 'run it', roleId: 'iris' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.accepted, true);
  assert.ok(parsed.taskId);
  // list_tasks tool sees it
  const listTool = tools.find(x => x.name === 'list_tasks')!;
  const listed = JSON.parse(await listTool.execute('*', new AbortController().signal));
  assert.ok(listed.some((x: any) => x.taskId === parsed.taskId));
  // get_task tool
  const getTool = tools.find(x => x.name === 'get_task')!;
  const got = JSON.parse(await getTool.execute('*', new AbortController().signal, { taskId: parsed.taskId }));
  assert.equal(got.found, true);
  // list_roles tool returns roles (non-empty), excluding dispatch assistants
  const roles = JSON.parse(await tools.find(x => x.name === 'list_roles')!.execute('*', new AbortController().signal));
  assert.ok(Array.isArray(roles) && roles.length > 0);
});

test('execution role (canDispatch=false) cannot dispatch; refusal is a typed error surfaced by the tool', async t => {
  const dataDir = mkTempDir('airoom-ht5-data-');
  const wsDir = mkTempDir('airoom-ht5-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 3 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });
  // An execution-role session (iris) — canDispatch false.
  const exec = service.createSession({ prompt: 'do work', workspaceId: ws.id, mode: 'solo', leadRoleId: 'iris', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  await assert.rejects(
    () => service.dispatchTaskFromTool(exec.session.id, { title: 'x', brief: 'b', roleId: 'vela' }),
    (err: any) => err?.code === 'dispatch_forbidden' || /无权派遣/.test(String(err?.message)),
  );

  // The tool layer must surface the refusal (accepted:false), not swallow it.
  const ctx = {
    sessionId: exec.session.id, listRoles: () => service.listDispatchableRoles(),
    dispatchTask: (i: any) => service.dispatchTaskFromTool(exec.session.id, i),
    listDispatchedTasks: () => service.listDispatchedTasks(exec.session.id),
    getDispatchedTask: (id: string) => service.getDispatchedTask(id, exec.session.id),
    cancelDispatchedTask: (id: string) => service.cancelDispatchedTask(id, exec.session.id),
    reportProgress: () => {}, completeTask: () => {},
  };
  const dispatch = createHarnessTools(ctx).find(x => x.name === 'dispatch_task')!;
  const out = JSON.parse(await dispatch.execute('*', new AbortController().signal, { title: 'x', brief: 'b', roleId: 'vela' }));
  assert.equal(out.accepted, false, 'refusal surfaced to the model, not swallowed');
  assert.equal(out.code, 'dispatch_forbidden');
});

test('dispatch end-to-end: background task finishes and the PARENT session receives a dispatch_result', async t => {
  const dataDir = mkTempDir('airoom-ht6-data-');
  const wsDir = mkTempDir('airoom-ht6-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 3 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });
  const parent = service.createSession({ prompt: 'orchestrate', workspaceId: ws.id, mode: 'solo', leadRoleId: 'opus', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  const parentId = parent.session.id;
  const { taskId } = await service.dispatchTaskFromTool(parentId, { title: 'child job', brief: 'produce output', roleId: 'iris' });

  // Wait until the child reaches a terminal state and the parent gets a dispatch_result event.
  const start = Date.now();
  let resultEvt: any = null;
  while (Date.now() - start < 10_000) {
    const evts = service.storage.listEvents(parentId).filter(e => e.eventType === 'dispatch_result');
    resultEvt = evts.find(e => (e.payload as any)?.taskId === taskId) ?? null;
    if (resultEvt) break;
    await wait(30);
  }
  assert.ok(resultEvt, 'parent received a dispatch_result event for the finished child');
  assert.equal((resultEvt.payload as any).taskId, taskId);
  assert.ok(['done', 'failed', 'cancelled'].includes((resultEvt.payload as any).status));
  assert.ok(typeof (resultEvt.payload as any).summary === 'string');
  // The finish is reported exactly once (dedup guard).
  const count = service.storage.listEvents(parentId).filter(e => e.eventType === 'dispatch_result' && (e.payload as any)?.taskId === taskId).length;
  assert.equal(count, 1, 'dispatch_result recorded once');
});

test('daily token budget: over-budget dispatch is refused with a clear error (not swallowed)', async t => {
  const dataDir = mkTempDir('airoom-ht7-data-');
  const wsDir = mkTempDir('airoom-ht7-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 1 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });
  service.updateHarnessSettings({ maxTokensPerDay: 1000 });
  const parent = service.createSession({ prompt: 'p', workspaceId: ws.id, mode: 'solo', leadRoleId: 'opus', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  // Deterministically seed today's usage above the limit via a real run record + recordRunUsage.
  const seededRunId = `run_seed_${Date.now()}`;
  service.storage.createRun({
    id: seededRunId, sessionId: parent.session.id, subtaskId: null, idempotencyKey: `idem_seed_${Date.now()}`,
    roleId: 'opus', engine: 'builtin-demo', provider: 'demo', modelId: 'demo',
    grantedTools: [], status: 'running', inputTokens: 0, outputTokens: 0,
  });
  service.storage.recordRunUsage(seededRunId, 5000, 0); // 5000 > 1000 limit
  assert.ok(service.storage.dailyTokenUsage() >= 1000, 'daily usage seeded above limit');

  await assert.rejects(
    () => service.dispatchTaskFromTool(parent.session.id, { title: 'b', brief: 'b', roleId: 'iris' }),
    (err: any) => err?.code === 'daily_token_budget' || /预算/.test(String(err?.message)),
  );
  // The tool layer must surface the budget refusal (accepted:false), not swallow it.
  const ctx = {
    sessionId: parent.session.id, listRoles: () => service.listDispatchableRoles(),
    dispatchTask: (i: any) => service.dispatchTaskFromTool(parent.session.id, i),
    listDispatchedTasks: () => [], getDispatchedTask: () => null, cancelDispatchedTask: () => ({ cancelled: false }),
    reportProgress: () => {}, completeTask: () => {},
  };
  const dispatch = createHarnessTools(ctx).find(x => x.name === 'dispatch_task')!;
  const out = JSON.parse(await dispatch.execute('*', new AbortController().signal, { title: 'c', brief: 'b', roleId: 'iris' }));
  assert.equal(out.accepted, false);
  assert.equal(out.code, 'daily_token_budget');
});

test('P0-1: Personal Agent authority is decoupled from character persona and model (e.g. DeepSeek can still dispatch)', async t => {
  const dataDir = mkTempDir('airoom-p01-auth-data-');
  const wsDir = mkTempDir('airoom-p01-auth-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 2 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });

  // Personal Agent wearing DeepSeek persona (NOT opus/luma) still has authority='personal' and can dispatch even to opus!
  const personal = service.createSession({
    prompt: '梳理项目并分派任务',
    workspaceId: ws.id,
    mode: 'solo',
    origin: 'personal',
    authority: 'personal',
    leadRoleId: 'deepseek',
    provider: 'demo',
    modelId: 'demo',
    engine: 'builtin-demo',
  });
  assert.equal(personal.session.authority, 'personal');
  assert.equal(personal.session.leadRoleId, 'deepseek');

  // Wait for initial demo run to finish so we inspect its grantedTools too
  const start = Date.now();
  while (Date.now() - start < 5000) {
    const det = service.getSessionDetail(personal.session.id)!;
    if (det.runs.length > 0 && det.session.status !== 'running') break;
    await wait(20);
  }
  const detail = service.getSessionDetail(personal.session.id)!;
  assert.ok(detail.runs[0]?.grantedTools.some(g => g.name === 'dispatch_task'), 'Personal Agent wearing deepseek gets dispatch_task grant');

  // Can dispatch to opus (formerly excluded) and child is forced to authority='worker'
  const { taskId } = await service.dispatchTaskFromTool(personal.session.id, {
    title: '架构审阅',
    brief: '检查核心模块',
    roleId: 'opus',
  });
  const child = service.getSessionDetail(taskId)!.session;
  assert.equal(child.authority, 'worker');
  assert.equal(child.leadRoleId, 'opus');

  // Direct desk chat (origin='desk') gets authority='worker' and cannot dispatch — even if caller passes authority='personal'!
  const desk = service.createSession({
    prompt: '直接问 DeepSeek',
    workspaceId: ws.id,
    mode: 'solo',
    origin: 'desk',
    authority: 'personal',
    leadRoleId: 'deepseek',
    provider: 'demo',
    modelId: 'demo',
    engine: 'builtin-demo',
  });
  assert.equal(desk.session.authority, 'worker', 'Runtime must override caller authority=personal on desk origin');
  await assert.rejects(
    () => service.dispatchTaskFromTool(desk.session.id, { title: 'sub', brief: 'b', roleId: 'gemini' }),
    (err: any) => err?.code === 'dispatch_forbidden',
  );
  const deskStart = Date.now();
  while (Date.now() - deskStart < 5000) {
    const det = service.getSessionDetail(desk.session.id)!;
    if (det.runs.length > 0 && det.session.status !== 'running') break;
    await wait(20);
  }
  const deskDetail = service.getSessionDetail(desk.session.id)!;
  assert.ok(!deskDetail.runs[0]?.grantedTools.some(g => g.name === 'dispatch_task'), 'desk session must never receive dispatch_task tool grant');
});

test('P0-1: moveSession changing character persona preserves session permission and Personal Agent authority', async t => {
  const dataDir = mkTempDir('airoom-p01-move-data-');
  const wsDir = mkTempDir('airoom-p01-move-ws-');
  const service = new AiRoomService({ dataDir, demoStepDelayMs: 2 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir, { isSample: true });

  const created = service.createSession({
    prompt: '初始会话',
    workspaceId: ws.id,
    mode: 'solo',
    origin: 'personal',
    authority: 'personal',
    leadRoleId: 'deepseek',
    provider: 'demo',
    modelId: 'demo',
    engine: 'builtin-demo',
  });
  const start = Date.now();
  while (Date.now() - start < 5000) {
    if (service.getSessionDetail(created.session.id)!.session.status !== 'running') break;
    await wait(20);
  }
  service.setSessionPermission(created.session.id, 'auto-edit');
  assert.equal(service.getSessionDetail(created.session.id)!.session.permission, 'auto-edit');

  // Switch persona to gemini (whose defaultPermission is 'ask') -> must NOT reset permission or authority!
  const moved = service.moveSession(created.session.id, { leadRoleId: 'gemini' });
  assert.equal(moved.leadRoleId, 'gemini');
  assert.equal(moved.permission, 'auto-edit', 'changing role persona must keep auto-edit permission');
  assert.equal(moved.authority, 'personal', 'changing role persona must keep personal authority');
});
