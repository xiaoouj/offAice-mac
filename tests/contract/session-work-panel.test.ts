import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { CheckpointSummary, SessionDetailSnapshot } from '@ai-room/contracts';
import { LocalIpcClient, startDaemon } from '@ai-room/runtime';
import { providerFixture, testModels } from './provider-fixture.ts';

const app = readFileSync(new URL('../../apps/studio/app.js', import.meta.url), 'utf8');
const panelCode = app.slice(app.indexOf('function renderSessionToolLinks('), app.indexOf('/**\n * Right Collapsible Agent Harness Inspector'));
const escapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function renderers(activeDetail?:unknown) {
  const context = { ui: { activeDetail, sessions: [], sessionToolMutation: false }, esc: (value: unknown) => String(value).replace(/[&<>"]/g, c => escapes[c]),
    getCharacter: (id: string) => ({ name: id }), btn: (label: string) => label };
  return runInNewContext(`${panelCode}\n({ renderCheckpointInspector, renderDispatchInspector })`, context) as {
    renderCheckpointInspector: (session: unknown, data: unknown, renderSection: typeof section) => string;
    renderDispatchInspector: (session: unknown, data: unknown, renderSection: typeof section) => string;
  };
}
const section = (title: string, inner: string) => `<section><h3>${title}</h3>${inner}</section>`;

async function setup(t: TestContext) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'airoom-work-panel-'));
  const workspace = mkdtempDisposableSync(join(tmpdir(), 'airoom-work-panel-files-'));
  const daemon = await startDaemon({ dataDir: dir.path, enableHttp: false, useKeychain: false, demoStepDelayMs: 1 });
  t.after(async () => { await daemon.close(); workspace.remove(); dir.remove(); });
  const client = new LocalIpcClient(daemon.socketPath);
  const ws = await client.call<{ id: string }>('workspace.register', { path: workspace.path });
  return { client, ws, daemon, workspace: workspace.path };
}
async function until<T>(probe: () => Promise<T | undefined>): Promise<T> {
  for (let n = 0; n < 150; n++) {
    const value = await probe();
    if (value !== undefined) return value;
    await wait(20);
  }
  assert.fail('Runtime fixture did not reach the expected state');
}

test('checkpoint panel renders persisted history and its latest action restores one run by RPC', { timeout: 10_000 }, async t => {
  const { client, ws, workspace } = await setup(t);
  const write = (content: string) => ({ tool: 'propose_file_change', input: { path: 'note.md', content } });
  const mock = await providerFixture('openai', [write('one'), { text: 'first' }, write('two'), { text: 'second' }]);
  t.after(() => mock.close());
  await client.call('provider.configure', { provider: 'openai', defaultEngine: 'builtin-vercel', modelId: testModels.openai,
    baseUrl: mock.baseUrl, apiKey: 'synthetic-r01-key' });
  const file = join(workspace, 'note.md');
  writeFileSync(file, 'original');
  const created = await client.call<SessionDetailSnapshot>('session.create', { workspaceId: ws.id, leadRoleId: 'iris', prompt: 'First edit' });
  const sessionId = created.session.id;
  const snapshot = () => client.call<SessionDetailSnapshot>('session.get', { sessionId });
  async function approve() {
    const change = await until(async () => {
      const d = await snapshot();
      return d.session.status === 'pending_approval' ? d.changesets.find(row => row.status === 'pending') : undefined;
    });
    await client.call('changeset.approve', { changeId: change.id });
  }
  await approve();
  await client.call('session.sendMessage', { sessionId, content: 'Second edit' });
  await approve();
  assert.equal(readFileSync(file, 'utf8'), 'two');
  const before = await snapshot();
  const list = () => client.call<CheckpointSummary[]>('checkpoint.list', { sessionId });
  const rows = await list();
  const rendered = renderers().renderCheckpointInspector(before.session, { rows }, section);
  assert.match(rendered, /最新检查点/);
  assert.match(rendered, /更早的检查点/);
  assert.match(rendered, /note\.md/);
  assert.ok(rendered.includes(`data-id="${rows[0].id}"`));
  assert.equal(rows.length, 2);
  await assert.rejects(client.call('checkpoint.undo', { sessionId, checkpointId: rows[1].id }), /最新检查点/);
  await client.call('checkpoint.undo', { sessionId, checkpointId: rows[0].id });
  assert.equal(readFileSync(file, 'utf8'), 'one');
  assert.equal((await list()).length, 1);
  assert.deepEqual((await snapshot()).messages, before.messages);
});

test('dispatch panel shows real progress and results, and cancellation is limited to the owning session', { timeout: 10_000 }, async t => {
  const { daemon, client, ws } = await setup(t);
  const mock = await providerFixture('openai', [{ text: 'result <script> marker' }, { text: 'running', hold: true }]);
  t.after(() => mock.close());
  const parent = daemon.service.createSession({ prompt: 'Fixture assistant', workspaceId: ws.id, leadRoleId: 'luma', mode: 'manual' }).session;
  const other = daemon.service.createSession({ prompt: 'Different assistant', workspaceId: ws.id, leadRoleId: 'luma', mode: 'manual' }).session;
  await client.call('provider.configure', { provider: 'openai', defaultEngine: 'builtin-vercel', modelId: testModels.openai,
    baseUrl: mock.baseUrl, apiKey: 'synthetic-r01-key' });
  const completed = await daemon.service.dispatchTaskFromTool(parent.id, { roleId: 'iris', title: 'Completed <work>', brief: 'Complete this' });
  const list = (sessionId = parent.id) => client.call<Array<{ taskId: string; status: string; canCancel: boolean; summary: string; progress: {text: string; percent: number} | null }>>('dispatch.list', { sessionId });
  await until(async () => (await list()).find(task => task.taskId === completed.taskId && task.status === 'done'));
  const running = await daemon.service.dispatchTaskFromTool(parent.id, { roleId: 'iris', title: 'Running task', brief: 'Hold stream' });
  await until(async () => mock.bodies.length === 2 ? true : undefined);
  daemon.service.reportSessionProgress(running.taskId, 'working <now>', 35);
  const rows = await list();
  assert.deepEqual(rows.find(row => row.taskId === running.taskId)?.progress, { text: 'working <now>', percent: 35 });
  const html = renderers().renderDispatchInspector(parent, { rows }, section);
  // A successful run with only text is still pending human review.
  assert.match(html, /待核对/);
  assert.doesNotMatch(html, /ip-status good">已完成/);
  assert.match(html, /35%：working &lt;now&gt;/);
  assert.match(html, /result &lt;script&gt; marker/);
  assert.ok(!html.includes('<script>'));
  assert.deepEqual(await list(other.id), []);
  assert.deepEqual(await client.call('dispatch.cancel', { sessionId: other.id, taskId: running.taskId }), { cancelled: false });
  assert.deepEqual(await client.call('dispatch.cancel', { sessionId: parent.id, taskId: running.taskId }), { cancelled: true });
  const terminal = await until(async () => (await list()).find(task => task.taskId === running.taskId && task.status === 'cancelled'));
  assert.equal(terminal.canCancel, false);
  assert.deepEqual(await client.call('dispatch.cancel', { sessionId: parent.id, taskId: running.taskId }), { cancelled: false });
});

test('landed work shows the current host verdict without reopening an old worker to-do',()=>{
  const task={taskId:'t',title:'写入',roleId:'codex',engine:'acp:codex',status:'done',accepted:true,landed:true,
    landedCommitOid:'12345678',verificationExitCode:0,summary:'旧待办：验收未执行',delivery:{
      runId:'r',structured:true,checks:[],openIssues:['验收未执行'],summary:'已暂存文件',
      evidence:{files:[],operations:[],capturedAt:new Date().toISOString()}}};
  const html=renderers().renderDispatchInspector({id:'p',engine:'pi'},{rows:[task]},section);
  assert.match(html,/合流验证通过/);
  assert.doesNotMatch(html,/验收未执行/);
});

test('分工抽屉显示实际型号卡面、交付与等待原因；文字结果必须先核对',()=>{
  const team={jobs:[{taskId:'p2',status:'done',ready:false}]};
  const rows=[
    {taskId:'p1',title:'前端',roleId:'ernie',displayRoleId:'minimax',modelId:'auto/minimax-m4',status:'done',delivery:{ready:true,checks:[],openIssues:[],summary:'完成版面',evidence:{files:[],operations:[]}}},
    {taskId:'p2',title:'架构',roleId:'deepseek',status:'done',canAccept:true,delivery:{ready:false,checks:[],openIssues:[],summary:'待核',evidence:{files:[],operations:[]}}},
    {taskId:'p3',title:'QC',roleId:'glm',status:'pending',waitingFor:'等待核对架构的文字交付'}
  ];
  const html=renderers({team}).renderDispatchInspector({id:'p',engine:'pi'},{rows},section);
  assert.match(html,/minimax · auto\/minimax-m4/);
  assert.match(html,/已交付/);assert.equal(html.match(/等待核对架构的文字交付/g)?.length,1);
  assert.match(html,/data-action="lead-receipt" data-id="p2"/);
  assert.doesNotMatch(html,/data-action="dispatch-accept"/);
});
