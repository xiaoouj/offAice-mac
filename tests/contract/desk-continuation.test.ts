import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { AiRoomService } from '@ai-room/runtime';

const draft = '已核对的文件与结论。'.repeat(160) + '### 五、交给第二位';
const tail = '成员核实的清单与出处。';
async function setup(t: TestContext, engine: 'pi' | 'builtin-vercel', replies: string[], stops: string[], budget = 0) {
  const bodies: Array<{ max_tokens?: number; max_completion_tokens?: number; tools?: unknown[] }> = [];
  const server = createServer(async (req, res) => {
    const data: Buffer[] = [];
    for await (const chunk of req) data.push(chunk);
    const n = bodies.length;
    bodies.push(JSON.parse(Buffer.concat(data).toString()));
    if (req.url !== '/v1/chat/completions' || !replies[n]) { res.writeHead(400).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const usage = { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 };
    for (const choice of [{ delta: { role: 'assistant', content: replies[n] }, finish_reason: null },
      { delta: {}, finish_reason: stops[n] || 'stop' }]) {
      const event = { id: 'chat-' + n, object: 'chat.completion.chunk', created: 1700000000, model: 'local-test',
        choices: [{ index: 0, ...choice }], usage };
      res.write('data: ' + JSON.stringify(event) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const data = mkdtempDisposableSync(join(tmpdir(), 'desk-continuation-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'desk-workspace-'));
  const start = () => new AiRoomService({ dataDir: data.path, useKeychain: false });
  let service = start();
  t.after(async () => { await service.close(); server.close(); server.closeAllConnections(); data.remove(); project.remove(); });
  service.configureProvider({ provider: 'openai', modelId: 'local-test', engine, serviceId: 'chat',
    apiKey: 'synthetic-r01-key', baseUrl: 'http://127.0.0.1:' + addr.port + '/v1',
    generation: { apiFormat: 'chat', maxTokens: 1024 } });
  service.updateHarnessSettings({ maxTokensPerRun: budget, maxStepsPerRun: 20 });
  const plan = service.createSession({ prompt: '分工分析并复核', workspaceId: service.registerWorkspace(project.path).id,
    mode: 'auto', origin: 'office', engine });
  const sessionId = plan.session.id;
  service.approveAutoPlan({ sessionId, budgetCalls: 2, subtasks: plan.subtasks.map((s, i) => ({
    id: s.id, roleId: i ? 'ernie' : 'fable',
  })) });
  const idle = async () => {
    for (let i = 0; i < 500 && service.activeRunCount; i++) await wait(20);
    assert.equal(service.activeRunCount, 0);
    return service.getSessionDetail(sessionId)!;
  };
  return { bodies, get service() { return service; }, idle, sessionId, async restart() { await service.close(); service = start(); } };
}

for (const engine of ['builtin-vercel', 'pi'] as const) {
  test(engine + ' continues length stops in the same desk, producing a complete reviewable handoff', async t => {
    const f = await setup(t, engine, [draft, tail, '核对完成'], ['length']);
    const result = await f.idle();
    assert.equal(result.session.status, 'waiting');
    assert.equal(f.bodies.length, 2);
    assert.equal(result.session.spentCalls, 1);
    assert.equal(result.runs.length, 1);
    assert.equal(result.runs[0].outputTokens, 20);
    assert.equal(result.subtasks[0].outputText, draft + tail);
    assert.equal(result.messages.at(-1)?.content, draft + tail);
    assert.equal(result.handoffs[0].artifactSummary, draft + tail);
    assert.ok(result.events.some(e => e.eventType === 'output_continuation'));
    assert.ok(JSON.stringify(f.bodies[1]).includes('交给第二位'));
    assert.equal(f.bodies[0].max_tokens ?? f.bodies[0].max_completion_tokens, 1024);
    f.service.acceptHandoff(result.handoffs[0].id);
    const reviewed = await f.idle();
    assert.equal(reviewed.session.status, 'done');
    assert.equal(reviewed.session.spentCalls, 2);
    assert.ok(JSON.stringify(f.bodies[2]).includes(tail));
  });
}

test('legacy failed desk resumes after restart on a fresh budget, leaving the reviewer slot intact', async t => {
  const f = await setup(t, 'builtin-vercel', [draft, tail, '核对完成'], ['length'], 55);
  const interrupted = await f.idle();
  assert.equal(interrupted.session.status, 'needs_check');
  assert.equal(interrupted.subtasks[0].status, 'paused');
  assert.equal(f.bodies.length, 1);
  f.service.storage.updateSubtask(interrupted.subtasks[0].id, { status: 'failed' });
  await f.restart();
  f.service.continueSession(f.sessionId);
  assert.throws(() => f.service.continueSession(f.sessionId));
  const result = await f.idle();
  assert.equal(result.session.status, 'waiting');
  assert.equal(result.session.spentCalls, 1);
  assert.equal(result.subtasks[0].outputText, draft + tail);
  assert.equal(result.subtasks[0].retryCount, 1);
  assert.equal(result.handoffs[0].artifactSummary, draft + tail);
  assert.ok(result.session.outputText.endsWith(draft + tail));
  assert.equal(f.bodies[1].tools?.length ?? 0, 0);
  assert.ok(JSON.stringify(f.bodies[1]).includes('交给第二位'));
  f.service.acceptHandoff(result.handoffs[0].id);
  assert.equal((await f.idle()).session.status, 'done');
  assert.ok(JSON.stringify(f.bodies[2]).includes(tail));
});

test('repeated length stops are bounded, preserve all partial text and never release an incomplete handoff', async t => {
  const f = await setup(t, 'builtin-vercel', ['one', 'two', 'three'], ['length', 'length', 'length']);
  const result = await f.idle();
  assert.equal(result.session.status, 'needs_check');
  assert.equal(f.bodies.length, 3);
  assert.equal(result.handoffs.length, 0);
  assert.equal(result.runs[0].outputTokens, 30);
  assert.equal(result.subtasks[0].outputText, 'onetwothree');
});

test('approved desks pin distinct services and models across restart, with independent concise briefs', async t => {
  const { providerFixture } = await import('./provider-fixture.ts');
  const author = await providerFixture('openai', [{ text: '可核实的初稿。' }]);
  const reviewer = await providerFixture('openai', [{ text: '已复核，无差异。' }]);
  const data = mkdtempDisposableSync(join(tmpdir(), 'team-services-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'team-project-'));
  const start = () => new AiRoomService({ dataDir: data.path, useKeychain: false });
  let service = start();
  t.after(async () => {
    await service.close(); await author.close(); await reviewer.close(); data.remove(); project.remove();
  });
  const config = { provider: 'openai', engine: 'builtin-vercel', apiKey: 'synthetic-r01-key' } as const;
  service.configureProvider({ ...config, serviceId: 'author', modelId: 'writer', baseUrl: author.baseUrl });
  service.configureProvider({ ...config, serviceId: 'review', modelId: 'other', baseUrl: reviewer.baseUrl, activate: false });
  const plan = service.createSession({ mode: 'auto', prompt: '分析并复核',
    workspaceId: service.registerWorkspace(project.path).id, engine: config.engine, serviceId: 'author' });
  const sessionId = plan.session.id;
  const subtasks = [{ id: plan.subtasks[0].id, roleId: 'fable', serviceId: 'author', modelId: 'writer' },
    { id: plan.subtasks[1].id, roleId: 'ernie', serviceId: 'review', modelId: 'reviewer' }];
  const idle = async () => {
    for (let i = 0; i < 250 && service.activeRunCount; i++) await wait(20);
    return service.getSessionDetail(sessionId)!;
  };
  assert.throws(() => service.approveAutoPlan({ sessionId, budgetCalls: 2, subtasks: [
    subtasks[0], { ...subtasks[1], serviceId: 'deleted' },
  ] }), /工位连接已移除/);
  assert.equal(service.getSessionDetail(sessionId)!.session.status, 'planned');
  service.approveAutoPlan({ sessionId, budgetCalls: 2, subtasks });
  const draft = await idle();
  assert.equal(draft.session.status, 'waiting');
  assert.equal(author.bodies[0].model, 'writer');
  assert.match(JSON.stringify(author.bodies[0]), /800 字/);
  assert.equal(reviewer.bodies.length, 0);
  await service.close();
  service = start();
  service.updateHarnessSettings({ maxTokensPerRun: 19 });
  service.acceptHandoff(draft.handoffs[0].id);
  const result = await idle();
  assert.equal(reviewer.bodies[0].model, 'reviewer');
  assert.match(JSON.stringify(reviewer.bodies[0]), /500 字/);
  assert.match(JSON.stringify(reviewer.bodies[0]), /可核实的初稿/);
  assert.equal(result.session.status, 'needs_check');
  assert.throws(() => service.acceptDeskResult(sessionId, draft.runs[0].id));
  const accepted = service.acceptDeskResult(sessionId, result.runs[0].id);
  assert.equal(accepted.session.status, 'done');
  assert.equal(accepted.subtasks[1].status, 'done');
  assert.equal(accepted.subtasks[1].serviceId, 'review');
  const board = service.getProjectBoard();
  assert.deepEqual(board.assignments.map(a => [a.id, a.serviceId, a.modelId, a.status]), [
    [subtasks[0].id, 'author', 'writer', 'done'],
    [subtasks[1].id, 'review', 'reviewer', 'done'],
  ]);
  assert.equal(board.assignments[1].dependsOnSubtaskId, subtasks[0].id);
  assert.equal(Object.hasOwn(board.assignments[0], 'outputText'), false);
  assert.equal(accepted.runs[0].outputTokens, 7);
  assert.ok(accepted.events.some(e => e.eventType === 'budget_exceeded'));
  assert.equal(author.bodies.length, 1);
  assert.equal(reviewer.bodies.length, 1);
});

test('length-limited review cannot be accepted as a complete result', async t => {
  const f = await setup(t, 'builtin-vercel', [draft, tail], ['stop', 'length'], 55);
  const first = await f.idle();
  f.service.acceptHandoff(first.handoffs[0].id);
  const result = await f.idle();
  assert.equal(result.session.status, 'needs_check');
  assert.throws(() => f.service.acceptDeskResult(f.sessionId, result.runs[0].id));
});

test('acknowledging an over-budget but complete draft opens a handoff without starting the reviewer', async t => {
  const f = await setup(t, 'builtin-vercel', [draft, tail], ['stop', 'stop'], 45);
  const result = await f.idle();
  assert.equal(result.session.status, 'needs_check');
  const check = f.service.acceptDeskResult(f.sessionId, result.runs[0].id);
  assert.equal(check.session.status, 'waiting');
  assert.equal(check.handoffs[0].artifactSummary, draft);
  assert.equal(check.subtasks[1].status, 'review');
  assert.equal(f.bodies.length, 1);
  assert.throws(() => f.service.acceptDeskResult(f.sessionId, result.runs[0].id));
  f.service.updateHarnessSettings({ maxTokensPerRun: 0 });
  f.service.acceptHandoff(check.handoffs[0].id);
  assert.equal((await f.idle()).session.status, 'done');
  assert.equal(f.bodies.length, 2);
});

test('a read-only plan cannot upgrade a desk through service selection or manual assignment', async t => {
  const data = mkdtempDisposableSync(join(tmpdir(), 'desk-readonly-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'desk-project-'));
  const service = new AiRoomService({ dataDir: data.path, useKeychain: false });
  t.after(async () => { await service.close(); data.remove(); project.remove(); });
  service.configureProvider({ provider: 'openai', serviceId: 'vercel', engine: 'builtin-vercel',
    apiKey: 'synthetic-r01-key', modelId: 'local-test', baseUrl: 'http://127.0.0.1:1/v1' });
  const plan = service.createSession({ mode: 'auto', prompt: '只读复核', engine: 'readonly',
    workspaceId: service.registerWorkspace(project.path).id });
  const sessionId = plan.session.id;
  assert.throws(() => service.approveAutoPlan({ sessionId, budgetCalls: 2, subtasks: [
    { id: plan.subtasks[1].id, serviceId: 'vercel' }
  ] }), /只读会话/);
  assert.throws(() => service.createSubtask({ sessionId, title: '额外任务', roleId: 'ernie', engine: 'pi' }), /只读会话/);
  assert.equal(service.getSessionDetail(sessionId)!.session.status, 'planned');
});
