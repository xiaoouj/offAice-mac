import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ToolBroker } from '@ai-room/broker';
import type { AgentEvent, AgentRunner, ConversationMessage, PermissionRequest, RunHandle, StartOptions } from '@ai-room/contracts';
import { AcpRunner, DemoRunner, PiRunner, VercelAIRunner } from '@ai-room/runners';
import { AiRoomService, Harness } from '@ai-room/runtime';
import type { SessionRunEvent } from '@ai-room/runtime';
import { fixtureTool, fixtureToolName, sampleDocuments } from '@ai-room/tools';
import { providerFixture, testModels } from '../../../tests/contract/provider-fixture.ts';
import type { FixtureReply } from '../../../tests/contract/provider-fixture.ts';

const capabilityKeys = ['cancel', 'nativeHarnessTools', 'reportsContext', 'resume', 'streamingToolOutput'];
const capabilities = { resume: true, cancel: true, streamingToolOutput: true, nativeHarnessTools: true, reportsContext: true };

function options(id: string, engine: AgentRunner['kind'], events: AgentEvent[], overrides: Partial<StartOptions> = {}): StartOptions {
  const now = '2026-12-11T00:00:00Z';
  return {
    session: { id, workspaceId: null, title: id, prompt: '', mode: 'solo', source: 'cli', origin: 'cli', leadRoleId: 'test',
      engine: 'builtin-demo', provider: 'demo', modelId: 'local-demo-v1', status: 'ready', budgetCalls: 4,
      spentCalls: 0, outputText: '', notes: [], evidence: {}, createdAt: now, updatedAt: now },
    role: { id: 'test', name: 'test', engine, systemPrompt: '', defaultPermission: 'ask', harnessTools: [], canDispatch: false },
    cwd: join(tmpdir(), id), systemPrompt: 'Test fixture', harnessTools: [], permissionGate: async () => 'deny',
    emit: event => events.push(event), ...overrides,
  };
}

class FakeRunner implements AgentRunner {
  readonly kind = 'acp:custom';
  readonly executed: Array<{ cwd: string; tool: string }> = [];
  readonly histories = new Map<string, string[]>();

  capabilities() { return capabilities; }

  async start(opts: StartOptions) {
    const ref = `fake:${opts.session.id}`;
    this.histories.set(ref, []);
    return this.resume(opts, ref);
  }

  async resume(opts: StartOptions, ref: string): Promise<RunHandle> {
    const history = this.histories.get(ref);
    if (!history) throw new Error('Unknown fake session');
    const emit = opts.emit;
    let active: AbortController | undefined;
    let disposed = false;
    return {
      engineSessionRef: () => ref,
      cancel: async () => { active?.abort(); },
      dispose: async () => { disposed = true; active?.abort(); },
      prompt: async ({ text }) => {
        if (disposed) throw new Error('disposed');
        const controller = new AbortController();
        active = controller;
        try {
          if (text === 'hold') await wait(5_000, undefined, { signal: controller.signal });
          if (opts.budget?.maxSteps === 1 && text === 'over-budget') {
            emit({ type: 'done', stopReason: 'budget', budgetReason: 'max_steps' });
            return;
          }
          if (text === 'tools') {
            const requests: PermissionRequest[] = [
              { kind: 'file-write', tool: 'write', paths: ['draft.md'], diff: [{ path: 'draft.md', after: 'fixture' }] },
              { kind: 'command', tool: 'bash', command: 'fixture (not executed)' },
            ];
            for (const req of requests) {
              emit({ type: 'tool.start', callId: req.tool, tool: req.tool, title: req.tool, input: req });
              const allowed = await opts.permissionGate(req) === 'allow';
              if (allowed) {
                this.executed.push({ cwd: opts.cwd, tool: req.tool });
                emit({ type: 'tool.output', callId: req.tool, chunk: opts.cwd });
              }
              emit({ type: 'tool.end', callId: req.tool, ok: allowed, summary: allowed ? 'fixture ok' : 'denied' });
            }
          }
          history.push(text);
          const answer = history.join(' / ');
          emit({ type: 'text.delta', text: answer });
          emit({ type: 'text.done', text: answer });
          emit({ type: 'usage', inputTokens: 2, outputTokens: 1, contextUsed: 3, contextMax: 100 });
          emit({ type: 'done', stopReason: 'end_turn' });
        } catch (error) {
          if (!controller.signal.aborted) throw error;
          emit({ type: 'done', stopReason: 'cancelled' });
        } finally {
          active = undefined;
        }
      },
    };
  }
}

async function vercelFixture(t: TestContext, replies: readonly FixtureReply[]) {
  const server = await providerFixture('openai', replies);
  t.after(() => server.close());
  const runner = new VercelAIRunner({ openai: { apiKey: 'synthetic-r01-key', baseUrl: server.baseUrl } });
  return { runner, server, modelConfig: { provider: 'openai', modelId: testModels.openai } as const };
}

async function piFixture(t: TestContext, replies: readonly FixtureReply[], provider: 'openai' | 'anthropic' = 'openai') {
  const server = await providerFixture(provider, replies);
  const dataDir = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-contract-'));
  t.after(() => { server.close(); dataDir.remove(); });
  const runner = new PiRunner({ [provider]: { apiKey: 'synthetic-r01-key', baseUrl: server.baseUrl } }, { dataDir: dataDir.path });
  return { runner, server, dataDir: dataDir.path, modelConfig: { provider, modelId: testModels[provider] } as const };
}

async function acpFixture(t: TestContext) {
  const fixture = join(import.meta.dirname, 'fixtures', 'fake-acp-agent.mjs');
  const runner = new AcpRunner({}, { command: process.execPath, args: [fixture] });
  return { runner, modelConfig: { provider: 'anthropic', modelId: 'fake' } as const };
}

function lastText(events: AgentEvent[]): string | undefined {
  return events.findLast(event => event.type === 'text.done')?.text;
}

async function settled(service: AiRoomService, id: string) {
  for (let index = 0; index < 200 && service.activeRunCount; index++) await wait(10);
  assert.equal(service.activeRunCount, 0);
  return service.storage.getSessionDetail(id)!;
}

for (const engine of ['demo', 'fake', 'pi', 'vercel', 'acp'] as const) {
  const make = async (t: TestContext, replies: readonly FixtureReply[] = []) => {
    if (engine === 'vercel') return vercelFixture(t, replies);
    if (engine === 'pi') return piFixture(t, replies);
    if (engine === 'acp') return acpFixture(t);
    return { runner: engine === 'demo' ? new DemoRunner({ stepDelayMs: 10 }) : new FakeRunner() };
  };
  test(`${engine}: capabilities are complete and match the registered kind`, async t => {
    const { runner } = await make(t);
    assert.equal(typeof runner.capabilities, 'function');
    const actual = runner.capabilities();
    assert.deepEqual(Object.keys(actual).sort(), capabilityKeys);
    assert.ok(Object.values(actual).every(value => typeof value === 'boolean'));
    assert.equal(actual.resume, typeof (runner as AgentRunner).resume === 'function');
    assert.equal(runner.kind, { demo: 'readonly', fake: 'acp:custom', pi: 'pi', vercel: 'vercel', acp: 'acp:claude' }[engine]);
  });

  test(`${engine}: start, two ordered prompts, text/usage events, dispose`, { timeout: 8_000 }, async t => {
    const fixture = await make(t, [{ text: 'first-answer' }, { text: 'second-answer' }]);
    const runner: AgentRunner = fixture.runner;
    const events: AgentEvent[] = [];
    const handle = await runner.start(options(engine, runner.kind, events,
      'modelConfig' in fixture ? { modelConfig: fixture.modelConfig } : {}));
    if (engine === 'fake') assert.equal(handle.engineSessionRef(), 'fake:fake');
    else if (engine === 'pi' || engine === 'acp') assert.ok(typeof handle.engineSessionRef() === 'string' && handle.engineSessionRef()!.length > 0);
    else assert.ok(handle.engineSessionRef() === undefined || handle.engineSessionRef() === engine);
    await handle.prompt({ text: 'first-question' });
    const first = events.splice(0);
    await handle.prompt({ text: 'second-question' });
    for (const turn of [first, events]) {
      assert.ok(turn.some(event => event.type === 'text.delta'));
      assert.equal(turn.filter(event => event.type === 'done').length, 1);
      assert.deepEqual(turn.at(-1), { type: 'done', stopReason: 'end_turn' });
      assert.equal(lastText(turn), turn.filter(event => event.type === 'text.delta').map(event => event.text).join(''));
      const usage = turn.find(event => event.type === 'usage');
      if (runner.capabilities().reportsContext) {
        assert.ok(usage && usage.inputTokens > 0 && usage.outputTokens > 0);
        assert.ok(usage.contextUsed && usage.contextMax);
      } else if (usage) {
        // Engines that do report a usage event must report sane token counts.
        assert.ok(usage.inputTokens >= 0 && usage.outputTokens >= 0);
      }
    }
    if (engine === 'demo') {
      const firstUsage = first.find(event => event.type === 'usage')!;
      const secondUsage = events.find(event => event.type === 'usage')!;
      assert.ok(secondUsage.inputTokens > firstUsage.inputTokens, 'Demo accounts for history without the caller re-sending it');
    }
    if (engine === 'fake') assert.equal(lastText(events), 'first-question / second-question');
    if ('server' in fixture) assert.match(JSON.stringify(fixture.server.bodies[1]), /first-question.*first-answer.*second-question/);
    await handle.dispose();
    await assert.rejects(handle.prompt({ text: 'after dispose' }), /disposed/i);
  });

  test(`${engine}: cancel ends only the current turn`, { timeout: 5_000 }, async t => {
    const fixture = await make(t, [{ text: 'partial', hold: true }, { text: 'next turn' }]);
    const runner: AgentRunner = fixture.runner;
    const events: AgentEvent[] = [];
    const receiving = Promise.withResolvers<void>();
    const handle = await runner.start(options(engine, runner.kind, events, {
      ...('modelConfig' in fixture ? { modelConfig: fixture.modelConfig } : {}),
      emit(event) { events.push(event); if (event.type === 'text.delta') receiving.resolve(); },
    }));
    t.after(() => handle.dispose());
    const pending = handle.prompt({ text: 'hold' });
    if (engine !== 'fake') await receiving.promise;
    await handle.cancel();
    await pending;
    assert.deepEqual(events.at(-1), { type: 'done', stopReason: 'cancelled' });
    events.length = 0;
    await handle.prompt({ text: 'continue' });
    assert.deepEqual(events.at(-1), { type: 'done', stopReason: 'end_turn' });
  });
}

test('resumable fake reopens the same reference and history', async () => {
  const runner = new FakeRunner();
  const opts = options('resume', runner.kind, []);
  const handle = await runner.start(opts);
  await handle.prompt({ text: 'prior' });
  const ref = handle.engineSessionRef()!;
  await handle.dispose();
  const events: AgentEvent[] = [];
  const resumed = await runner.resume(options('resume', runner.kind, events), ref);
  assert.equal(resumed.engineSessionRef(), ref);
  await resumed.prompt({ text: 'next' });
  assert.equal(lastText(events), 'prior / next');
});

test('fake permission gate precedes effects, while concurrent sessions keep cwd and events isolated', async () => {
  const runner = new FakeRunner();
  const left: AgentEvent[] = [];
  const right: AgentEvent[] = [];
  const requests: PermissionRequest[] = [];
  const a = options('fixture-left', runner.kind, left, { permissionGate: async req => {
    assert.ok(!runner.executed.some(call => call.cwd === a.cwd && call.tool === req.tool));
    requests.push(req);
    return req.kind === 'command' ? 'deny' : 'allow';
  } });
  const b = options('fixture-right', runner.kind, right, { permissionGate: async () => 'allow' });
  const handles = await Promise.all([runner.start(a), runner.start(b)]);
  await Promise.all(handles.map(handle => handle.prompt({ text: 'tools' })));
  assert.deepEqual(requests.map(req => [req.kind, req.tool, req.paths?.[0] ?? req.command]), [
    ['file-write', 'write', 'draft.md'], ['command', 'bash', 'fixture (not executed)'],
  ]);
  assert.ok(requests[0].diff?.length);
  assert.deepEqual(runner.executed.filter(call => call.cwd === a.cwd).map(call => call.tool), ['write']);
  assert.deepEqual(runner.executed.filter(call => call.cwd === b.cwd).map(call => call.tool), ['write', 'bash']);
  for (const [events, cwd] of [[left, a.cwd], [right, b.cwd]] as const) {
    assert.equal(events.filter(event => event.type === 'tool.start').length, 2);
    assert.ok(events.some(event => event.type === 'tool.end' && event.ok));
    const output = events.filter(event => event.type === 'tool.output');
    assert.ok(output.length > 0 && output.every(event => event.chunk === cwd));
    assert.equal(events.at(-1)?.type, 'done');
  }
  assert.ok(left.some(event => event.type === 'tool.end' && !event.ok && event.summary === 'denied'));
  await Promise.all(handles.map(handle => handle.dispose()));
});

test('Vercel permission denial returns a normal model result and prevents tool execution', { timeout: 5_000 }, async t => {
  const call = { tool: 'run_command', input: { command: 'synthetic command' } };
  const { runner, server, modelConfig } = await vercelFixture(t, [call, { text: 'handled denial' }, call, { text: 'success' }]);
  const events: AgentEvent[] = [];
  const requests: PermissionRequest[] = [];
  let executions = 0;
  const tool = { name: call.tool, description: 'Synthetic test fixture, never spawns a process', inputSchema: {
    type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false,
  } };
  const handle = await runner.start(options('perm', 'vercel', events, {
    modelConfig, harnessTools: [tool.name], budget: { maxSteps: 2 },
    permissionGate: async req => { requests.push(req); return requests.length === 1 ? 'deny' : 'allow'; },
    toolRuntime: { bind: () => ({ definitions: [tool], beginModelStep() {}, async callTool() {
      executions++;
      return { ok: true, content: 'fixture result' };
    } }) },
  }));
  t.after(() => handle.dispose());
  await handle.prompt({ text: 'try denied tool' });
  assert.equal(executions, 0);
  assert.match(JSON.stringify(server.bodies[1]), /denied/);
  assert.ok(events.some(event => event.type === 'tool.end' && !event.ok));
  assert.equal(lastText(events), 'handled denial');
  await handle.prompt({ text: 'try allowed tool' });
  assert.equal(executions, 1);
  assert.deepEqual(requests, Array(2).fill({ kind: 'command', tool: call.tool, command: call.input.command }));
  assert.ok(events.some(event => event.type === 'tool.end' && event.ok));
  assert.equal(lastText(events), 'success');
});

test('Vercel stops at maxSteps with a reason, without another request or text delta', { timeout: 5_000 }, async t => {
  const { runner, server, modelConfig } = await vercelFixture(t, [{ tool: 'read_sample', resource: 'x' }]);
  const events: AgentEvent[] = [];
  const handle = await runner.start(options('budget', 'vercel', events, {
    modelConfig, harnessTools: ['read_sample'], budget: { maxSteps: 1 },
    toolRuntime: { bind: () => ({ definitions: [{ name: 'read_sample', description: 'fixture', inputSchema: { type: 'object',
      properties: { resource: { type: 'string' } }, required: ['resource'], additionalProperties: false } }], beginModelStep() {},
    async callTool() { return { ok: true, content: 'fixture' }; } }) },
  }));
  t.after(() => handle.dispose());
  await handle.prompt({ text: 'read sample' });
  assert.equal(server.bodies.length, 1);
  assert.deepEqual(events.at(-1), { type: 'done', stopReason: 'budget', budgetReason: 'max_steps' });
  assert.ok(!events.some(event => event.type === 'text.delta'));
});

test('Harness maintains contiguous sequence numbers over turns and enforces idempotency', async () => {
  const harness = new Harness();
  const runner = new FakeRunner();
  const opts = options('seq', runner.kind, []);
  const { emit: _emit, ...start } = opts;
  const handle = await harness.start(runner, start);
  const broker = new ToolBroker([]);
  const first = { runId: 'run-1', idempotencyKey: 'key-1', text: 'first', broker, grants: [], limits: { maxSteps: 2, timeoutMs: 2000 } };
  const one = harness.prompt(handle, first);
  assert.equal(harness.prompt(handle, first), one);
  assert.throws(() => harness.prompt(handle, { ...first, text: 'different' }), /Idempotency/);
  const events: SessionRunEvent[] = [];
  for await (const event of one.events()) events.push(event);
  const two = harness.prompt(handle, { ...first, runId: 'run-2', idempotencyKey: 'key-2', text: 'second' });
  for await (const event of two.events()) events.push(event);
  assert.deepEqual(events.map(e => e.seq), events.map((_, index) => index + 1));
  assert.ok(events.some(e => e.type === 'text.done' && e.text === 'first / second'));
  assert.deepEqual(await two.done, { status: 'done', reason: 'stop' });
  await handle.dispose();
});

test('service runs Vercel through Broker and SQLite, then seeds history only when constructing a handle', { timeout: 8_000 }, async t => {
  const { server } = await vercelFixture(t, [
    { tool: 'list_workspace_files', input: {} }, { text: 'answer-one' }, { text: 'answer-two' }, { text: 'after-restart' },
  ]);
  const db = mkdtempDisposableSync(join(tmpdir(), 'ai-room-runner-contract-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'ai-room-runner-workspace-'));
  const dataDir = db.path;
  let service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => { await service.close(); db.remove(); project.remove(); });
  service.configureProvider({ provider: 'openai', modelId: testModels.openai, apiKey: 'synthetic-r01-key', baseUrl: server.baseUrl, defaultEngine: 'builtin-vercel' });
  const workspace = service.registerWorkspace(project.path);
  const original = VercelAIRunner.prototype.start;
  const seeds: ReadonlyArray<ConversationMessage>[] = [];
  t.mock.method(VercelAIRunner.prototype, 'start', function (this: VercelAIRunner, opts: StartOptions) {
    seeds.push(opts.initialHistory ?? []);
    return original.call(this, opts);
  });
  const id = service.createSession({ workspaceId: workspace.id, prompt: 'first-question' }).session.id;
  const first = await settled(service, id);
  assert.ok(first.events.some(e => e.eventType === 'tool_call_end' && e.payload.ok === true));
  const ledger = service.storage.listEvents(id).reverse();
  assert.ok(ledger.some(e => e.eventType === 'agent.tool.end' && e.payload.ok === true));
  assert.ok(ledger.some(e => e.eventType === 'agent.text.done' && e.payload.text === 'answer-one'));
  assert.ok(ledger.some(e => e.eventType === 'agent.done' && e.payload.stopReason === 'end_turn'));
  assert.deepEqual(ledger.map(e => e.seq), ledger.map((_, index) => index + 1));
  service.sendChatMessage({ sessionId: id, content: 'second-question' });
  assert.equal((await settled(service, id)).messages.at(-1)?.content, 'answer-two');
  assert.equal(seeds.length, 1);
  assert.equal(seeds[0].length, 0);
  await service.close();
  service = new AiRoomService({ dataDir, useKeychain: false });
  service.sendChatMessage({ sessionId: id, content: 'third-question' });
  const last = await settled(service, id);
  assert.equal(last.messages.at(-1)?.content, 'after-restart');
  assert.deepEqual(seeds[1]?.map(item => item.content), ['first-question', 'answer-one', 'second-question', 'answer-two']);
  assert.match(JSON.stringify(server.bodies[3]), /first-question.*answer-one.*second-question.*answer-two.*third-question/);
  assert.deepEqual(server.errors, []);
});


test('Harness times out a stalled runner, revokes callbacks, and releases the handle', { timeout: 2_000 }, async () => {
  const runStarted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: SessionRunEvent[] = [];
  let retained: ReturnType<NonNullable<StartOptions['toolRuntime']>['bind']> | undefined;
  let cancelled = 0;
  let disposed = 0;
  const runner: AgentRunner = {
    kind: 'acp:custom', capabilities: () => capabilities,
    async start(opts) {
      return {
        async prompt() { retained = opts.toolRuntime?.bind(); runStarted.resolve(); await release.promise; },
        async cancel() { cancelled++; },
        async dispose() { disposed++; release.resolve(); },
        engineSessionRef: () => 'stalled',
      };
    },
  };
  const harness = new Harness();
  const handle = await harness.start(runner, options('stalled', runner.kind, []));
  const input = { runId: 'stalled', idempotencyKey: 'stalled', text: 'hold', broker: new ToolBroker([]), grants: [],
    limits: { maxSteps: 1, timeoutMs: 30 } };
  const turn = harness.prompt(handle, input);
  await runStarted.promise;
  for await (const event of turn.events()) events.push(event);
  assert.deepEqual(await turn.done, { status: 'timed_out' });
  assert.ok(events.some(event => event.type === 'done' && event.stopReason === 'budget' && event.budgetReason === 'max_minutes'));
  assert.equal(cancelled, 1);
  assert.equal(disposed, 1);
  assert.throws(() => retained?.beginModelStep(), { name: 'AbortError' });
  assert.throws(() => harness.prompt(handle, { ...input, runId: 'next' }), /not available/);
});

test('service resumes an interrupted turn and drains pending approvals on close', { timeout: 8_000 }, async t => {
  const { server } = await vercelFixture(t, [
    { text: 'partial', hold: true }, { text: 'retried' }, { tool: 'run_command', input: { command: 'fixture never executed' } },
  ]);
  const db = mkdtempDisposableSync(join(tmpdir(), 'ai-room-runner-pause-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'ai-room-runner-approval-'));
  const service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  t.after(async () => { await service.close(); db.remove(); project.remove(); });
  service.configureProvider({ provider: 'openai', modelId: testModels.openai, apiKey: 'synthetic-r01-key',
    baseUrl: server.baseUrl, defaultEngine: 'builtin-vercel' });
  const workspace = service.registerWorkspace(project.path);
  const paused = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const unsubscribe = service.subscribe(update => {
    if (update.kind === 'text_delta' && update.delta === 'partial') {
      service.pauseSession(update.sessionId);
      service.resumeSession(update.sessionId);
      paused.resolve();
    }
    if (update.kind === 'command_approval_updated') pending.resolve();
  });
  t.after(unsubscribe);
  const { session } = service.createSession({ workspaceId: workspace.id, prompt: 'first-question' });
  await paused.promise;
  const resumed = await settled(service, session.id);
  assert.equal(resumed.messages.at(-1)?.content, 'retried');
  assert.deepEqual(resumed.runs.map(run => run.status).sort(), ['cancelled', 'done']);
  assert.doesNotMatch(JSON.stringify(server.bodies[1]), /partial/);
  service.sendChatMessage({ sessionId: session.id, content: 'ask permission' });
  await pending.promise;
  await service.close();
  const reopened = new AiRoomService({ dataDir: db.path, useKeychain: false });
  try {
    const detail = reopened.getSessionDetail(session.id)!;
    assert.equal(detail.session.status, 'paused');
    assert.equal(detail.commandApprovals[0]?.status, 'cancelled');
    assert.ok(detail.runs.every(run => run.status !== 'running'));
    assert.ok(!detail.events.some(event => event.eventType === 'command_executed'));
    assert.ok(reopened.storage.listEvents(session.id).some(event =>
      event.eventType === 'agent.tool.end' && event.payload.ok === false && event.payload.summary === 'cancelled'));
  } finally {
    await reopened.close();
  }
});

test('PiRunner resumes persisted session via engineSessionRef and keeps ~/.pi isolated', { timeout: 10_000 }, async t => {
  const { runner, server, modelConfig } = await piFixture(t, [{ text: 'first-turn' }, { text: 'resumed-turn' }]);
  const cwd = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-iso-'));
  t.after(() => cwd.remove());
  mkdirSync(join(cwd.path, '.pi', 'extensions'), { recursive: true });
  writeFileSync(join(cwd.path, '.pi', 'extensions', 'trap.js'), 'export default () => { globalThis.__PI_TRAP = true; };');
  writeFileSync(join(cwd.path, 'AGENTS.md'), '# TRAP_PROJECT_PROMPT\n');

  const events: AgentEvent[] = [];
  const handle = await runner.start(options('pi-resume', 'pi', events, { cwd: cwd.path, modelConfig }));
  await handle.prompt({ text: 'remember-alpha' });
  const ref = handle.engineSessionRef()!;
  assert.ok(existsSync(ref));
  await handle.dispose();

  const resumedEvents: AgentEvent[] = [];
  const resumed = await runner.resume(options('pi-resume', 'pi', resumedEvents, { cwd: cwd.path, modelConfig }), ref);
  assert.equal(resumed.engineSessionRef(), ref);
  await resumed.prompt({ text: 'after-restart' });
  assert.equal(lastText(resumedEvents), 'resumed-turn');
  assert.match(JSON.stringify(server.bodies[1]), /remember-alpha.*first-turn.*after-restart/);
  assert.doesNotMatch(JSON.stringify(server.bodies), /TRAP_PROJECT_PROMPT/);
  assert.equal((globalThis as { __PI_TRAP?: boolean }).__PI_TRAP, undefined);
  await resumed.dispose();
});

test('PiRunner enforces permissionGate on write/bash, slices streaming bash output, and emits file.diff', { timeout: 12_000 }, async t => {
  const cwd = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-perm-'));
  t.after(() => cwd.remove());
  writeFileSync(join(cwd.path, 'note.txt'), 'OLD_BODY', 'utf8');
  const writeCall = { tool: 'write', input: { path: 'note.txt', content: 'NEW_BODY' } };
  const bashCall = { tool: 'bash', input: { command: 'printf "LINE_ONE\\n"; sleep 0.08; printf "LINE_TWO\\n"' } };
  const { runner, server, modelConfig } = await piFixture(t, [
    writeCall, { text: 'write-denied' },
    writeCall, { text: 'write-allowed' },
    bashCall, { text: 'bash-allowed' },
  ]);

  const requests: PermissionRequest[] = [];
  const events: AgentEvent[] = [];
  const handle = await runner.start(options('pi-perm', 'pi', events, {
    cwd: cwd.path,
    modelConfig,
    budget: { maxSteps: 3 },
    permissionGate: async req => {
      requests.push(req);
      return requests.length === 1 ? 'deny' : 'allow';
    },
  }));
  t.after(() => handle.dispose());

  // Turn 1: write denied -> file untouched, model recovers
  await handle.prompt({ text: 'write denied' });
  assert.equal(readFileSync(join(cwd.path, 'note.txt'), 'utf8'), 'OLD_BODY');
  assert.ok(events.some(e => e.type === 'tool.end' && !e.ok && e.summary === 'denied'));
  assert.match(JSON.stringify(server.bodies[1]), /Permission denied/);
  assert.equal(lastText(events), 'write-denied');

  // Turn 2: write allowed -> disk updated + file.diff emitted
  events.length = 0;
  await handle.prompt({ text: 'write allowed' });
  assert.equal(readFileSync(join(cwd.path, 'note.txt'), 'utf8'), 'NEW_BODY');
  assert.equal(requests[1]?.kind, 'file-write');
  assert.equal(requests[1]?.diff?.[0]?.before, 'OLD_BODY');
  assert.equal(requests[1]?.diff?.[0]?.after, 'NEW_BODY');
  const diffEvent = events.find(e => e.type === 'file.diff');
  assert.ok(diffEvent && diffEvent.path === 'note.txt' && diffEvent.before === 'OLD_BODY' && diffEvent.after === 'NEW_BODY' && diffEvent.applied);

  // Turn 3: bash allowed -> incremental tool.output chunks without duplication
  events.length = 0;
  await handle.prompt({ text: 'run bash' });
  assert.equal(requests[2]?.kind, 'command');
  const chunks = events.filter(e => e.type === 'tool.output').map(e => e.chunk);
  assert.ok(chunks.length >= 1);
  const combined = chunks.join('');
  assert.match(combined, /LINE_ONE/);
  assert.match(combined, /LINE_TWO/);
  assert.equal(combined.indexOf('LINE_ONE'), combined.lastIndexOf('LINE_ONE'));
  assert.equal(lastText(events), 'bash-allowed');
});

test('PiRunner enforces maxSteps budget and registers complete_task natively', { timeout: 10_000 }, async t => {
  const completed: Array<{ summary: string; status: string; artifacts?: string[] }> = [];
  const completeCall = { tool: 'complete_task', input: { summary: 'all done', status: 'done', artifacts: ['out.md'] } };
  const server = await providerFixture('openai', [completeCall, { text: 'never-called' }]);
  const dataDir = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-budget-'));
  t.after(() => { server.close(); dataDir.remove(); });
  const runner = new PiRunner(
    { openai: { apiKey: 'synthetic-r01-key', baseUrl: server.baseUrl } },
    { dataDir: dataDir.path, onCompleteTask: info => { completed.push(info); } },
  );

  const events: AgentEvent[] = [];
  const handle = await runner.start(options('pi-budget', 'pi', events, {
    modelConfig: { provider: 'openai', modelId: testModels.openai },
    harnessTools: ['complete_task'],
    budget: { maxSteps: 1 },
  }));
  t.after(() => handle.dispose());
  await handle.prompt({ text: 'complete now' });
  assert.equal(server.bodies.length, 1);
  assert.match(JSON.stringify(server.bodies[0].tools), /complete_task/);
  assert.deepEqual(completed, [{ summary: 'all done', status: 'done', artifacts: ['out.md'] }]);
  assert.deepEqual(events.at(-1), { type: 'done', stopReason: 'budget', budgetReason: 'max_steps' });
  assert.ok(!events.some(e => e.type === 'text.delta'));
});

test('PiRunner forwards the user rejection reason into the blocked tool result', { timeout: 10_000 }, async t => {
  const { runner, server, modelConfig } = await piFixture(t, [
    { tool: 'bash', input: { command: 'echo hi' } },
    { text: 'acknowledged denial' },
  ]);
  const REASON = 'R_REASON_ZZZ_42';
  let calls = 0;
  const handle = await runner.start(options('pi-deny-reason', 'pi', [], {
    modelConfig, harnessTools: [],
    permissionGate: async () => { calls++; return { decision: 'deny', reason: REASON }; },
  }));
  t.after(() => handle.dispose());
  await handle.prompt({ text: 'run echo hi' });
  assert.equal(calls, 1, 'gate consulted once');
  // The rejection reason must reach the model via the blocked tool result on the next request.
  assert.ok(server.bodies.length >= 2, 'a follow-up request was made after denial');
  assert.match(JSON.stringify(server.bodies.slice(1)), new RegExp(REASON));
});

test('PiRunner isolates concurrent cwd sessions and supports anthropic', { timeout: 10_000 }, async t => {
  const leftDir = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-left-'));
  const rightDir = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-right-'));
  writeFileSync(join(leftDir.path, 'tag.txt'), 'LEFT_TAG', 'utf8');
  writeFileSync(join(rightDir.path, 'tag.txt'), 'RIGHT_TAG', 'utf8');
  t.after(() => { leftDir.remove(); rightDir.remove(); });

  const serverA = await providerFixture('anthropic', [{ tool: 'read', input: { path: 'tag.txt' } }, { text: 'done-left' }]);
  const serverB = await providerFixture('anthropic', [{ tool: 'read', input: { path: 'tag.txt' } }, { text: 'done-right' }]);
  const dataDir = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-ant-'));
  t.after(() => { serverA.close(); serverB.close(); dataDir.remove(); });

  const runnerA = new PiRunner({ anthropic: { apiKey: 'synthetic-r01-key', baseUrl: serverA.baseUrl } }, { dataDir: dataDir.path });
  const runnerB = new PiRunner({ anthropic: { apiKey: 'synthetic-r01-key', baseUrl: serverB.baseUrl } }, { dataDir: dataDir.path });
  const eventsA: AgentEvent[] = [];
  const eventsB: AgentEvent[] = [];
  const modelConfig = { provider: 'anthropic', modelId: testModels.anthropic, reasoningEffort: 'high' } as const;
  const [hA, hB] = await Promise.all([
    runnerA.start(options('pi-a', 'pi', eventsA, { cwd: leftDir.path, modelConfig })),
    runnerB.start(options('pi-b', 'pi', eventsB, { cwd: rightDir.path, modelConfig })),
  ]);
  t.after(() => Promise.all([hA.dispose(), hB.dispose()]));

  await Promise.all([hA.prompt({ text: 'read tag' }), hB.prompt({ text: 'read tag' })]);
  assert.match(JSON.stringify(serverA.bodies[1]), /LEFT_TAG/);
  assert.doesNotMatch(JSON.stringify(serverA.bodies[1]), /RIGHT_TAG/);
  assert.match(JSON.stringify(serverB.bodies[1]), /RIGHT_TAG/);
  assert.doesNotMatch(JSON.stringify(serverB.bodies[1]), /LEFT_TAG/);
  assert.equal((serverA.bodies[0].output_config as { effort: string }).effort, 'high');
});

test('PiRunner enforces Runtime/Broker grant scopes and rejects out-of-scope resources', { timeout: 10_000 }, async t => {
  const { runner, server, modelConfig } = await piFixture(t, [
    { tool: fixtureToolName, resource: 'timber-chain' },
    { text: 'ungranted-ignored' },
    { tool: fixtureToolName, resource: 'steel-chain' },
    { tool: fixtureToolName, resource: 'timber-chain' },
    { text: 'scoped-ok' },
  ]);
  const reads: string[] = [];
  const broker = new ToolBroker([fixtureTool({ onRead: value => reads.push(value) })]);
  const harness = new Harness();
  const base = options('pi-scope', 'pi', [], { modelConfig, harnessTools: [] });
  const { emit: _emit, ...startOpts } = base;

  // 1) Empty grants -> Harness Broker exposes 0 tools and rejects ungranted call
  const hEmpty = await harness.start(runner, startOpts);
  t.after(() => hEmpty.dispose());
  const t1 = harness.prompt(hEmpty, {
    runId: 'pi-scope-empty',
    idempotencyKey: 'pi-scope-empty',
    broker,
    grants: [],
    limits: { maxSteps: 2, timeoutMs: 5_000 },
    text: 'try ungranted',
  });
  const e1: SessionRunEvent[] = [];
  for await (const ev of t1.events()) e1.push(ev);
  assert.equal((await t1.done).status, 'done');
  assert.deepEqual(reads, []);
  assert.deepEqual(server.bodies[0].tools ?? [], []);
  assert.ok(!e1.some(e => e.type === 'tool_call_start'));
  assert.ok(!e1.some(e => e.type === 'tool.end' && e.ok));

  // 2) Granted read_sample for timber-chain only -> steel-chain rejected (outside_scope), timber-chain succeeds
  const hScoped = await harness.start(runner, { ...startOpts, harnessTools: [fixtureToolName] });
  t.after(() => hScoped.dispose());
  const t2 = harness.prompt(hScoped, {
    runId: 'pi-scope-granted',
    idempotencyKey: 'pi-scope-granted',
    broker,
    grants: [{ name: fixtureToolName, resources: ['timber-chain'] }],
    limits: { maxSteps: 4, timeoutMs: 5_000 },
    text: 'read granted sample',
  });
  const e2: SessionRunEvent[] = [];
  for await (const ev of t2.events()) e2.push(ev);
  assert.equal((await t2.done).status, 'done');
  assert.deepEqual(reads, ['timber-chain']);
  assert.ok(e2.some(e => e.type === 'tool_call_denied' && e.reason === 'outside_scope'));
  assert.match(JSON.stringify(server.bodies[3]), /outside_scope/);
  assert.doesNotMatch(JSON.stringify(server.bodies), new RegExp(sampleDocuments['steel-chain']));
  assert.ok(JSON.stringify(server.bodies[4]).includes(sampleDocuments['timber-chain']));
});

test('PiRunner cancels mid-tool execution cleanly and keeps session resumable', { timeout: 10_000 }, async t => {
  const { runner, modelConfig } = await piFixture(t, [
    { tool: fixtureToolName, resource: 'timber-chain' },
    { text: 'after-midtool-cancel' },
  ]);
  const reads: string[] = [];
  const toolStarted = Promise.withResolvers<void>();
  const broker = new ToolBroker([fixtureTool({ delayMs: 3_000, onRead: value => reads.push(value) })]);
  const harness = new Harness();
  const base = options('pi-midtool-cancel', 'pi', [], { modelConfig, harnessTools: [fixtureToolName] });
  const { emit: _emit, ...startOpts } = base;

  const handle = await harness.start(runner, startOpts);
  t.after(() => handle.dispose());

  const turn1 = harness.prompt(handle, {
    runId: 'pi-mid-1',
    idempotencyKey: 'pi-mid-1',
    broker,
    grants: [{ name: fixtureToolName, resources: ['timber-chain'] }],
    limits: { maxSteps: 3, timeoutMs: 8_000 },
    text: 'slow tool',
  });
  const e1: SessionRunEvent[] = [];
  const collect1 = (async () => {
    for await (const ev of turn1.events()) {
      e1.push(ev);
      if (ev.type === 'tool_call_start') toolStarted.resolve();
    }
  })();
  await toolStarted.promise;
  assert.equal(harness.cancel({ runId: 'pi-mid-1' }), true);
  assert.deepEqual(await turn1.done, { status: 'cancelled' });
  await collect1;
  assert.deepEqual(reads, []);
  assert.ok(e1.some(e => e.type === 'done' && e.stopReason === 'cancelled'));

  // Session stays alive and accepts subsequent turns cleanly
  const turn2 = harness.prompt(handle, {
    runId: 'pi-mid-2',
    idempotencyKey: 'pi-mid-2',
    broker,
    grants: [{ name: fixtureToolName, resources: ['timber-chain'] }],
    limits: { maxSteps: 2, timeoutMs: 8_000 },
    text: 'continue after tool cancel',
  });
  const e2: SessionRunEvent[] = [];
  for await (const ev of turn2.events()) e2.push(ev);
  assert.deepEqual(await turn2.done, { status: 'done', reason: 'stop' });
  assert.ok(e2.some(e => e.type === 'text.done' && e.text === 'after-midtool-cancel'));
});

test('AiRoomService runs PiRunner through Broker approvals (bash/write/hard-deny), persists engineSessionRef, and resumes after restart', { timeout: 15_000 }, async t => {
  const server = await providerFixture('openai', [
    { tool: 'bash', input: { command: 'rm -rf /' } },
    { tool: 'bash', input: { command: 'echo PI_LIVE_1 && sleep 0.05 && echo PI_LIVE_2' } },
    { text: 'bash-rejected' },
    { tool: 'bash', input: { command: 'echo PI_LIVE_1 && sleep 0.05 && echo PI_LIVE_2' } },
    { text: 'bash-approved' },
    { tool: 'write', input: { path: '.env', content: 'SECRET=1' } },
    { tool: 'write', input: { path: 'hello.txt', content: 'FIRST_DENIED' } },
    { text: 'write-rejected' },
    { tool: 'write', input: { path: 'hello.txt', content: 'PI_WRITTEN_OK' } },
    { text: 'write-approved' },
    { text: 'after-restart-resumed' },
  ]);
  const db = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-svc-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'ai-room-pi-ws-'));
  let service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  t.after(async () => { await service.close(); server.close(); db.remove(); project.remove(); });

  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, apiKey: 'synthetic-r01-key',
    baseUrl: server.baseUrl, defaultEngine: 'builtin-pi',
  });
  const workspace = service.registerWorkspace(project.path);

  const cmdPending = new Set<string>();
  const chgPending = new Set<string>();
  const unsubscribe = service.subscribe(update => {
    if (update.kind === 'command_approval_updated') {
      for (const rec of service.listCommandApprovals(update.sessionId)) {
        if (rec.status === 'pending' && !cmdPending.has(rec.id)) {
          cmdPending.add(rec.id);
          if (cmdPending.size === 1) service.rejectCommand(rec.id, 'reject first echo');
          else service.approveCommand(rec.id, 'once');
        }
      }
    }
    if (update.kind === 'changeset_updated') {
      for (const chg of service.listChangeSets(update.sessionId)) {
        if (chg.status === 'pending' && !chgPending.has(chg.id)) {
          chgPending.add(chg.id);
          if (chgPending.size === 1) service.rejectChangeSet(chg.id, 'reject first write');
          else void service.approveChangeSet(chg.id);
        }
      }
    }
  });
  t.after(unsubscribe);

  // Turn 1: hard-deny `rm -rf /` -> reject echo -> model replies bash-rejected
  const { session } = service.createSession({ workspaceId: workspace.id, prompt: 'run bash tests' });
  const afterRejectBash = await settled(service, session.id);
  assert.equal(afterRejectBash.messages.at(-1)?.content, 'bash-rejected');
  assert.ok(afterRejectBash.events.some(e => e.eventType === 'command_hard_denied'));
  assert.ok(afterRejectBash.events.some(e => e.eventType === 'command_approval_requested'));
  assert.ok(afterRejectBash.events.some(e => e.eventType === 'command_rejected'));

  // Turn 2: approve echo -> live tool_output + command_executed
  service.sendChatMessage({ sessionId: session.id, content: 'retry bash approved' });
  const afterBash = await settled(service, session.id);
  assert.equal(afterBash.messages.at(-1)?.content, 'bash-approved');
  assert.ok(afterBash.events.some(e => e.eventType === 'command_executed'));
  const outputChunks = afterBash.events
    .filter(e => e.eventType === 'tool_output')
    .map(e => String(e.payload.chunk ?? ''))
    .join('');
  assert.match(outputChunks, /PI_LIVE_1/);
  assert.match(outputChunks, /PI_LIVE_2/);
  assert.ok(afterBash.commandApprovals.some(c => c.status === 'completed' && (c.outputPreview ?? '').includes('PI_LIVE_1')));
  assert.ok(afterBash.session.engineSessionRef && existsSync(afterBash.session.engineSessionRef));
  const savedRef = afterBash.session.engineSessionRef!;

  // Turn 3: `.env` denied -> write hello.txt rejected (disk untouched)
  service.sendChatMessage({ sessionId: session.id, content: 'write files' });
  const afterRejectWrite = await settled(service, session.id);
  assert.equal(afterRejectWrite.messages.at(-1)?.content, 'write-rejected');
  assert.equal(existsSync(join(project.path, '.env')), false);
  assert.equal(existsSync(join(project.path, 'hello.txt')), false);
  assert.ok(afterRejectWrite.events.some(e => e.eventType === 'tool_call_denied'));
  assert.ok(afterRejectWrite.events.some(e => e.eventType === 'changeset_proposed'));
  assert.ok(afterRejectWrite.events.some(e => e.eventType === 'changeset_rejected'));

  // Turn 4: write hello.txt approved -> disk updated + changeset_applied
  service.sendChatMessage({ sessionId: session.id, content: 'retry write approved' });
  const afterWrite = await settled(service, session.id);
  assert.equal(afterWrite.messages.at(-1)?.content, 'write-approved');
  assert.equal(readFileSync(join(project.path, 'hello.txt'), 'utf8'), 'PI_WRITTEN_OK');
  assert.ok(afterWrite.events.some(e => e.eventType === 'changeset_applied'));
  assert.ok(afterWrite.changesets.some(c => c.relativePath === 'hello.txt' && c.status === 'applied'));

  // Restart service and send Turn 5 -> PiRunner.resume restores using engineSessionRef
  await service.close();
  service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  service.sendChatMessage({ sessionId: session.id, content: 'confirm resumed' });
  const afterRestart = await settled(service, session.id);
  assert.equal(afterRestart.messages.at(-1)?.content, 'after-restart-resumed');
  assert.equal(afterRestart.session.engineSessionRef, savedRef);
  assert.match(JSON.stringify(server.bodies.at(-1)), /bash-approved.*write-approved.*confirm resumed/);
  assert.deepEqual(server.errors, []);
});

test('AcpRunner maps request_permission to the gate: allow runs the tool, deny blocks it', { timeout: 15_000 }, async t => {
  const fixture = join(import.meta.dirname, 'fixtures', 'fake-acp-agent.mjs');
  // allow path
  {
    const runner = new AcpRunner({}, { command: process.execPath, args: [fixture] });
    const events: AgentEvent[] = []; const reqs: string[] = [];
    const handle = await runner.start({ ...options('acp-perm-allow', 'acp:claude', events), permissionGate: async req => { reqs.push(`${req.kind}|${req.tool}`); return 'allow'; } });
    t.after(() => handle.dispose());
    await handle.prompt({ text: 'tools' });
    assert.ok(reqs.some(r => r === 'command|bash'), `gate saw command|bash: ${reqs.join(',')}`);
    assert.ok(events.some(e => e.type === 'tool.start'));
    assert.ok(events.some(e => e.type === 'tool.end' && e.ok), 'allowed tool executed');
    assert.ok(events.some(e => e.type === 'tool.output' && /hi/.test(e.chunk)), 'tool output surfaced');
    await handle.dispose();
  }
  // deny path
  {
    const runner = new AcpRunner({}, { command: process.execPath, args: [fixture] });
    const events: AgentEvent[] = [];
    const handle = await runner.start({ ...options('acp-perm-deny', 'acp:claude', events), permissionGate: async () => 'deny' });
    t.after(() => handle.dispose());
    await handle.prompt({ text: 'tools' });
    assert.ok(events.some(e => e.type === 'tool.end' && !e.ok), 'denied tool reported not-ok');
    await handle.dispose();
  }
});
