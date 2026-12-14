import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ToolBroker } from '@ai-room/broker';
import type { LegacyAgentRunner, ModelProvider, RunEvent } from '@ai-room/contracts';
import { VercelAIRunner } from '@ai-room/runners';
import { LegacyHarness as Harness } from '@ai-room/runtime';
import type { RunHandle, StartRun } from '@ai-room/runtime';
import { fixtureTool, fixtureToolName, sampleDocuments } from '@ai-room/tools';
import { providerFixture, testModels } from './provider-fixture.ts';
import type { FixtureReply } from './provider-fixture.ts';

const engines = [VercelAIRunner] as const;
const providers = ['openai', 'anthropic'] as const;

const fixtureCall = { tool: fixtureToolName, resource: 'timber-chain' };
const reply = { text: 'Fixture result ready.' };

function runRequest(engine: StartRun['engine'], provider: ModelProvider): StartRun {
  return {
    runId: 'r01-run',
    idempotencyKey: 'r01-key',
    engine,
    modelConfig: { provider, modelId: testModels[provider] },
    systemPrompt: 'Use only the synthetic read-only tool when authorized.',
    messages: [{ role: 'user', content: 'Read the timber-chain note.' }],
    grants: [{ name: fixtureToolName, resources: ['timber-chain'] }],
    limits: { maxSteps: 2, timeoutMs: 5_000 },
  };
}

async function setup(
  t: TestContext,
  Engine: typeof engines[number],
  provider: ModelProvider,
  script: readonly FixtureReply[],
  delayMs?: number,
) {
  const server = await providerFixture(provider, script);
  t.after(() => server.close());
  const runner = new Engine({ [provider]: { apiKey: 'synthetic-r01-key', baseUrl: server.baseUrl } });
  const reads: string[] = [];
  const broker = new ToolBroker([fixtureTool({ delayMs, onRead: value => reads.push(value) })]);
  const legacy: LegacyAgentRunner = {
    kind: runner.legacyKind,
    run: runner.run.bind(runner),
    healthCheck: runner.preflight.bind(runner),
  };
  const harness = new Harness(broker, [legacy]);
  return { request: runRequest(legacy.kind, provider), harness, server, reads };
}

async function eventsOf(handle: RunHandle): Promise<RunEvent[]> {
  const events: RunEvent[] = [];
  for await (const event of handle.events()) events.push(event);
  return events;
}

async function waitForEvent(handle: RunHandle, type: RunEvent['type']) {
  for await (const event of handle.events()) {
    if (event.type === type) return event;
  }
  assert.fail('Missing event: ' + type);
}

for (const Engine of engines) {
  for (const provider of providers) {
    const name = Engine.name + ' / ' + provider;

    test(name + ' sends the card reasoning effort to a supported model', async t => {
      const { request, harness, server } = await setup(t, Engine, provider, [reply]);
      const modelId = provider === 'openai' ? 'gpt-5-mini' : 'claude-sonnet-4-6';
      const handle = harness.start({
        ...request,
        modelConfig: { provider, modelId, reasoningEffort: 'high', maxTokens: 1024 },
      });
      await eventsOf(handle);
      assert.equal((await handle.done).status, 'done');
      const body = server.bodies[0];
      const config = provider === 'openai' ? body.reasoning : body.output_config;
      assert.equal((config as { effort: string }).effort, 'high');
    });

    test(name + ' streams a scoped read through Broker and normalizes usage', { timeout: 8_000 }, async t => {
      const { request, harness, reads, server } = await setup(t, Engine, provider, [fixtureCall, reply]);
      const handle = harness.start(request);
      const events = await eventsOf(handle);
      assert.deepEqual(await handle.done, { status: 'done', reason: 'stop' });
      assert.deepEqual(reads, ['timber-chain']);
      assert.deepEqual(server.errors, []);
      assert.equal(server.bodies.length, 2);
      assert.match(JSON.stringify(server.bodies[0].tools), /read_sample/);
      assert.ok(JSON.stringify(server.bodies[1]).includes(sampleDocuments['timber-chain']));
      assert.ok(events.some(event => event.type === 'tool_call_end' && event.ok));
      assert.equal(events.filter(event => event.type === 'text_delta').map(event => event.delta).join(''), reply.text);
      assert.ok(events.some(event => event.type === 'usage' && event.inputTokens === 26 && event.outputTokens === 14));
      assert.deepEqual(events.map(event => event.seq), events.map((_, index) => index + 1));
      assert.ok(events.every(event => event.runId === request.runId));
      assert.deepEqual(await eventsOf(handle), events);
    });

    test(name + ' does not advertise ungranted tools and ignores invented calls', { timeout: 8_000 }, async t => {
      const { request, harness, reads, server } = await setup(t, Engine, provider, [fixtureCall, reply]);
      const handle = harness.start({ ...request, grants: [] });
      const events = await eventsOf(handle);
      assert.deepEqual(reads, []);
      assert.ok(server.bodies.length >= 1);
      assert.deepEqual(server.errors, []);
      assert.doesNotMatch(JSON.stringify(server.bodies[0].tools ?? []), /read_sample/);
      assert.ok(!events.some(event => event.type === 'tool_call_start'));
    });

    test(name + ' rejects out-of-scope resources in a granted tool', { timeout: 8_000 }, async t => {
      const { request, harness, reads, server } = await setup(t, Engine, provider, [
        { ...fixtureCall, resource: 'steel-chain' }, reply,
      ]);
      const events = await eventsOf(harness.start(request));
      assert.deepEqual(reads, []);
      assert.deepEqual(server.errors, []);
      assert.ok(events.some(event => event.type === 'tool_call_denied' && event.reason === 'outside_scope'));
      assert.match(JSON.stringify(server.bodies[1]), /outside_scope/);
      assert.ok(!JSON.stringify(server.bodies).includes(sampleDocuments['steel-chain']));
    });

    test(name + ' cancels during a tool and prevents the next model step', { timeout: 8_000 }, async t => {
      const { request, harness, reads, server } = await setup(t, Engine, provider, [fixtureCall], 3_000);
      const handle = harness.start(request);
      await waitForEvent(handle, 'tool_call_start');
      assert.equal(harness.cancel({ runId: handle.runId }), true);
      assert.deepEqual(await handle.done, { status: 'cancelled' });
      assert.equal(harness.cancel({ runId: handle.runId }), false);
      assert.deepEqual(reads, []);
      assert.equal(server.bodies.length, 1);
      assert.deepEqual(server.errors, []);
      const events = await eventsOf(handle);
      assert.ok(!events.some(event => event.type === 'tool_call_end'));
      assert.equal(events.at(-1)?.type, 'completed');
    });

    test(name + ' interrupts an open provider stream', { timeout: 8_000 }, async t => {
      const { request, harness, server } = await setup(t, Engine, provider, [{ ...reply, hold: true }]);
      const handle = harness.start(request);
      await waitForEvent(handle, 'text_delta');
      assert.equal(harness.cancel({ runId: handle.runId }), true);
      assert.deepEqual(await handle.done, { status: 'cancelled' });
      await Promise.race([server.aborted, wait(1_500, undefined, { ref: false }).then(() => {
        assert.fail('Provider connection remained open');
      })]);
      assert.equal(server.bodies.length, 1);
      assert.deepEqual(server.errors, []);
    });

    test(name + ' does not start a model step over the Harness limit', { timeout: 8_000 }, async t => {
      const { request, harness, reads, server } = await setup(t, Engine, provider, [fixtureCall]);
      const handle = harness.start({ ...request, limits: { ...request.limits, maxSteps: 1 } });
      assert.deepEqual(await handle.done, { status: 'done', reason: 'tool_limit' });
      assert.equal(server.bodies.length, 1);
      assert.deepEqual(reads, ['timber-chain']);
      assert.deepEqual(server.errors, []);
    });
  }
}

test('the Broker rejects a direct ungranted call even when the runner bypasses its tool list', async () => {
  const reads: string[] = [];
  const runner: LegacyAgentRunner = {
    kind: 'builtin-pi',
    async healthCheck() { return { ok: true }; },
    async *run({ tools, callTool, beginModelStep }) {
      assert.deepEqual(tools, []);
      beginModelStep();
      assert.deepEqual(await callTool({ callId: 'direct', name: fixtureToolName, args: { resource: 'timber-chain' } }),
        { ok: false, code: 'not_granted' });
      yield { type: 'model_finished', reason: 'stop' };
    },
  };
  const harness = new Harness(new ToolBroker([fixtureTool({ onRead: value => reads.push(value) })]), [runner]);
  const events = await eventsOf(harness.start({ ...runRequest(runner.kind, 'openai'), grants: [] }));
  assert.ok(events.some(event => event.type === 'tool_call_denied' && event.reason === 'not_granted'));
  assert.deepEqual(reads, []);
});

test('idempotent replay shares the same run; cancel revokes a retained call capability', async () => {
  const received = Promise.withResolvers<Parameters<LegacyAgentRunner['run']>[0]>();
  const runner: LegacyAgentRunner = {
    kind: 'builtin-pi',
    async healthCheck() { return { ok: true }; },
    async *run(params) {
      params.beginModelStep();
      received.resolve(params);
      await wait(3_000, undefined, { signal: params.signal });
      yield { type: 'model_finished', reason: 'stop' };
    },
  };
  const harness = new Harness(new ToolBroker([fixtureTool()]), [runner]);
  const request = runRequest(runner.kind, 'openai');
  const handle = harness.start(request);
  assert.equal(harness.start(request), handle);
  assert.throws(() => harness.start({ ...request, systemPrompt: 'changed' }), /Idempotency key conflicts/);
  const capability = await received.promise;
  harness.cancel({ runId: handle.runId });
  assert.deepEqual(await handle.done, { status: 'cancelled' });
  await assert.rejects(capability.callTool({ callId: 'late', name: fixtureToolName, args: { resource: 'timber-chain' } }),
    { name: 'AbortError' });
  assert.ok(!(await eventsOf(handle)).some(event => event.type === 'tool_call_start'));
});

test('timeouts and cancellation before execution are owned by the Harness', async () => {
  let starts = 0;
  const runner: LegacyAgentRunner = {
    kind: 'builtin-pi',
    async healthCheck() { return { ok: true }; },
    async *run(params) {
      starts += 1;
      params.beginModelStep();
      await wait(3_000, undefined, { signal: params.signal });
      yield { type: 'model_finished', reason: 'stop' };
    },
  };
  const harness = new Harness(new ToolBroker([fixtureTool()]), [runner]);
  const request = runRequest(runner.kind, 'openai');
  const cancelled = harness.start(request);
  harness.cancel({ runId: cancelled.runId });
  assert.deepEqual(await cancelled.done, { status: 'cancelled' });
  assert.equal(starts, 0);
  const timed = harness.start({
    ...request, runId: 'timed', idempotencyKey: 'timed', limits: { maxSteps: 1, timeoutMs: 25 },
  });
  assert.deepEqual(await timed.done, { status: 'timed_out' });
  assert.equal(starts, 1);
});

test('a runner cannot start tools before the first step or after attempting to exceed the budget', async () => {
  const reads: string[] = [];
  const runner: LegacyAgentRunner = {
    kind: 'builtin-pi',
    async healthCheck() { return { ok: true }; },
    async *run(params) {
      const request = { callId: 'blocked', name: fixtureToolName, args: { resource: 'timber-chain' } };
      await assert.rejects(params.callTool(request), /No authorized model step/);
      params.beginModelStep();
      assert.throws(params.beginModelStep, /Model-step budget exhausted/);
      await assert.rejects(params.callTool(request), /No authorized model step/);
      yield { type: 'model_finished', reason: 'stop' };
    },
  };
  const harness = new Harness(new ToolBroker([fixtureTool({ onRead: value => reads.push(value) })]), [runner]);
  const request = runRequest(runner.kind, 'openai');
  const handle = harness.start({ ...request, limits: { ...request.limits, maxSteps: 1 } });
  assert.deepEqual(await handle.done, { status: 'done', reason: 'tool_limit' });
  assert.deepEqual(reads, []);
});

test('Magpie aliases receive configured output and reasoning through Responses', async t => {
  const { request, harness, server } = await setup(t, VercelAIRunner, 'openai', [reply]);
  const handle = harness.start({
    ...request,
    modelConfig: { provider: 'openai', modelId: 'group/cheap-first', maxTokens: 1234, reasoningEffort: 'ultra' },
  });
  await eventsOf(handle);
  assert.equal((await handle.done).status, 'done');
  assert.equal(server.bodies[0].model, 'group/cheap-first');
  assert.equal(server.bodies[0].max_output_tokens, 1234);
  assert.deepEqual((server.bodies[0].reasoning as {effort: string}).effort, 'ultra');
});

test('Manual model ID and zero temperature reach the gateway', async t => {
  const { request, harness, server } = await setup(t, VercelAIRunner, 'openai', [reply]);
  const handle = harness.start({
    ...request,
    modelConfig: { provider: 'openai', modelId: 'my-custom-id', temperature: 0, maxTokens: 2048 },
  });
  await eventsOf(handle);
  assert.equal((await handle.done).status, 'done');
  assert.equal(server.bodies[0].model, 'my-custom-id');
  assert.equal(server.bodies[0].temperature, 0);
});
