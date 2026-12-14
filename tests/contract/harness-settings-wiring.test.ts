import assert from 'node:assert/strict';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ToolBroker } from '@ai-room/broker';
import type { AgentRunner, StartOptions } from '@ai-room/contracts';
import { AiRoomService, Harness } from '@ai-room/runtime';
import type { SessionRunEvent } from '@ai-room/runtime';
import { providerFixture, testModels } from './provider-fixture.ts';

async function waitForSession(service: AiRoomService, id: string, statuses: string[], timeoutMs = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const detail = service.getSessionDetail(id);
    if (detail && statuses.includes(detail.session.status) && service.activeRunCount === 0) return detail;
    await wait(20);
  }
  assert.fail(`Session ${id} did not reach ${statuses.join('/')}; last=${service.getSessionDetail(id)?.session.status}`);
}

function startOptions(overrides: Partial<StartOptions> = {}): StartOptions {
  const now = new Date().toISOString();
  return {
    session: {
      id: 'settings-test', workspaceId: null, title: 'settings-test', prompt: '', mode: 'solo', source: 'cli', origin: 'cli',
      leadRoleId: 'test', engine: 'builtin-vercel', provider: 'openai', modelId: testModels.openai, status: 'ready',
      budgetCalls: 12, spentCalls: 0, outputText: '', notes: [], evidence: {}, createdAt: now, updatedAt: now,
    },
    role: { id: 'test', name: 'test', engine: 'vercel', systemPrompt: '', defaultPermission: 'ask', harnessTools: [], canDispatch: false },
    cwd: tmpdir(), systemPrompt: 'test', harnessTools: [], permissionGate: async () => 'deny', emit: () => {}, ...overrides,
  };
}

test('execution presets map command approval policy to new-session permission without changing existing sessions', { timeout: 10_000 }, async t => {
  const provider = await providerFixture('openai', [
    { tool: 'run_command', input: { command: 'echo POLICY_COMMAND_OK', reason: 'policy wiring' } },
    { text: 'policy command complete' },
  ]);
  const db = mkdtempDisposableSync(join(tmpdir(), 'airoom-policy-data-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'airoom-policy-ws-'));
  const service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  t.after(async () => { await service.close(); await provider.close(); db.remove(); project.remove(); });
  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, apiKey: 'synthetic-r01-key', baseUrl: provider.baseUrl, defaultEngine: 'builtin-vercel',
  });
  const workspace = service.registerWorkspace(project.path);

  service.updateHarnessSettings({ commandApprovalPolicy: 'session_allowlist', maxStepsPerRun: 20, defaultSoloBudget: 20 });
  const fast = service.createSession({ prompt: 'manual fast session', workspaceId: workspace.id, mode: 'manual' }).session;
  assert.equal(fast.permission, 'auto-edit', 'session allowlist maps to the closest existing mode: auto-edit');

  service.updateHarnessSettings({ commandApprovalPolicy: 'always_ask', maxStepsPerRun: 8, defaultSoloBudget: 8 });
  const strict = service.createSession({ prompt: 'manual strict session', workspaceId: workspace.id, mode: 'manual' }).session;
  assert.equal(strict.permission, 'ask');
  assert.equal(service.storage.getSession(fast.id)?.permission, 'auto-edit', 'existing session is not rewritten');

  // A real command under auto-edit still asks first; only file edits are automatic in this mode.
  service.updateHarnessSettings({ commandApprovalPolicy: 'session_allowlist' });
  const running = service.createSession({ prompt: 'run command', workspaceId: workspace.id, mode: 'solo' });
  assert.equal(running.session.permission, 'auto-edit');
  const sid = running.session.id;
  const started = Date.now();
  let approvalId: string | undefined;
  while (!approvalId && Date.now() - started < 5_000) {
    approvalId = service.listCommandApprovals(sid).find(item => item.status === 'pending')?.id;
    await wait(20);
  }
  assert.ok(approvalId, 'command approval card is requested');
  service.approveCommand(approvalId!, 'once');
  const done = await waitForSession(service, sid, ['done', 'failed']);
  assert.equal(done.messages.at(-1)?.content, 'policy command complete');
  assert.ok(done.events.some(event => event.eventType === 'command_executed'));
  assert.deepEqual(provider.errors, []);
});

test('modern harness defaults to unlimited steps/tokens (0) and explicit budgets persist across restart', async t => {
  const db = mkdtempDisposableSync(join(tmpdir(), 'airoom-zero-token-data-'));
  let service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  t.after(async () => { await service.close(); db.remove(); });

  assert.equal(service.getHarnessSettings().maxStepsPerRun, 0, 'fresh installs default to unlimited steps (0)');
  assert.equal(service.getHarnessSettings().maxTokensPerRun, 0, 'fresh installs default to unlimited tokens (0)');
  assert.equal(service.updateHarnessSettings({ maxTokensPerRun: 0, maxStepsPerRun: 0 }).maxTokensPerRun, 0);
  await service.close();

  service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  assert.equal(service.getHarnessSettings().maxTokensPerRun, 0, '0 survives service restart');
  assert.equal(service.getHarnessSettings().maxStepsPerRun, 0, '0 steps survives service restart');

  service.updateHarnessSettings({ maxTokensPerRun: 250_000, maxStepsPerRun: 120 });
  await service.close();
  service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  assert.equal(service.getHarnessSettings().maxTokensPerRun, 250_000);
  assert.equal(service.getHarnessSettings().maxStepsPerRun, 120);
});

test('Harness enforces wall-clock timeout, cancels the engine, and labels the active tool with the time budget', { timeout: 5_000 }, async () => {
  const harness = new Harness();
  let engineCancelled = 0;
  let engineDisposed = 0;
  const runner: AgentRunner = {
    kind: 'vercel',
    capabilities: () => ({ resume: false, cancel: true, streamingToolOutput: false, nativeHarnessTools: false, reportsContext: false }),
    async start(opts) {
      return {
        engineSessionRef: () => undefined,
        async prompt() {
          opts.emit({ type: 'tool.start', callId: 'slow-call', tool: 'bash', title: 'slow command', input: { command: 'sleep 10' } });
          await new Promise<void>(() => {});
        },
        async cancel() { engineCancelled++; },
        async dispose() { engineDisposed++; },
      };
    },
  };
  const handle = await harness.start(runner, startOptions());
  const turn = harness.prompt(handle, {
    runId: 'time-budget', idempotencyKey: 'time-budget', text: 'slow', broker: new ToolBroker([]), grants: [],
    limits: { maxSteps: 2, timeoutMs: 25 },
  });
  const events: SessionRunEvent[] = [];
  for await (const event of turn.events()) events.push(event);
  assert.deepEqual(await turn.done, { status: 'timed_out' });
  assert.equal(engineCancelled, 1);
  assert.equal(engineDisposed, 1);
  assert.ok(events.some(event => event.type === 'tool.end' && event.callId === 'slow-call'
    && event.ok === false && event.summary === '超出单轮时间预算'));
  assert.ok(events.some(event => event.type === 'done' && event.stopReason === 'budget' && event.budgetReason === 'max_minutes'));
});

test('service passes exact minute budget to Harness and Vercel stops on token usage without another request', { timeout: 10_000 }, async t => {
  const provider = await providerFixture('openai', [
    { tool: 'read_workspace_file', input: { path: 'note.md' } },
    { text: 'summary after continuing' },
  ]);
  const db = mkdtempDisposableSync(join(tmpdir(), 'airoom-budget-wire-data-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'airoom-budget-wire-ws-'));
  writeFileSync(join(project.path, 'note.md'), 'budget fixture', 'utf8');
  const service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  t.after(async () => { await service.close(); await provider.close(); db.remove(); project.remove(); });
  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, apiKey: 'synthetic-r01-key', baseUrl: provider.baseUrl, defaultEngine: 'builtin-vercel',
  });
  service.updateHarnessSettings({ maxMinutesPerRun: 1, maxTokensPerRun: 1 });
  const workspace = service.registerWorkspace(project.path);

  const originalPrompt = Harness.prototype.prompt;
  let observedTimeoutMs = 0;
  t.mock.method(Harness.prototype, 'prompt', function (this: Harness,
    handle: Parameters<Harness['prompt']>[0], request: Parameters<Harness['prompt']>[1]) {
    observedTimeoutMs = request.limits.timeoutMs;
    return originalPrompt.call(this, handle, request);
  });

  const created = service.createSession({ prompt: 'long answer', workspaceId: workspace.id, mode: 'solo' });
  const stopped = await waitForSession(service, created.session.id, ['needs_check']);
  assert.equal(stopped.runs[0]?.status, 'needs_check');
  assert.ok(stopped.events.some(e => e.eventType === 'run_incomplete' && e.payload.reason === 'max_tokens'));
  assert.ok(!stopped.events.some(e => e.eventType === 'run_completed'));
  assert.equal(observedTimeoutMs, 60_000, 'one-minute setting reaches Harness unchanged');
  assert.equal(provider.bodies.length, 1, 'token budget prevents a second provider request');
  const ledger = service.storage.listEvents(created.session.id);
  assert.ok(ledger.some(event => event.eventType === 'budget_exceeded' && event.payload.maxTokens === 1));
  assert.ok(ledger.some(event => event.eventType === 'agent.done'
    && (event.payload as { stopReason?: string }).stopReason === 'budget'));
  const run = service.storage.listRuns(created.session.id)[0];
  assert.ok(run && run.inputTokens + run.outputTokens > 0, 'real usage is persisted');
  service.updateHarnessSettings({ maxTokensPerRun: 120_000 });
  service.sendChatMessage({ sessionId: created.session.id, content: 'continue' });
  const resumed = await waitForSession(service, created.session.id, ['done']);
  assert.equal(resumed.session.outputText, 'summary after continuing');
  assert.equal(resumed.session.workspaceId, workspace.id);
  assert.deepEqual(provider.errors, []);
});

test('Vercel reserves a final answer step when another pair of requests would exceed the budget', async t => {
  const provider = await providerFixture('openai', [
    { tool: 'read_workspace_file', input: { path: 'note.md' } },
    { text: 'here is the summary' },
  ]);
  const db = mkdtempDisposableSync(join(tmpdir(), 'airoom-summary-data-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'airoom-summary-ws-'));
  writeFileSync(join(project.path, 'note.md'), 'evidence text');
  const service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  t.after(async () => { await service.close(); await provider.close(); db.remove(); project.remove(); });
  service.configureProvider({
    provider: 'openai', modelId: testModels.openai, apiKey: 'synthetic-r01-key', baseUrl: provider.baseUrl, defaultEngine: 'builtin-vercel',
  });
  service.updateHarnessSettings({ maxTokensPerRun: 55 });
  const workspace = service.registerWorkspace(project.path);
  const { session } = service.createSession({ prompt: 'summarize', workspaceId: workspace.id });
  const result = await waitForSession(service, session.id, ['done']);
  assert.equal(result.session.outputText, 'here is the summary');
  assert.equal(provider.bodies.length, 2);
  assert.match(JSON.stringify(provider.bodies[1]), /evidence text/);
  assert.match(JSON.stringify(provider.bodies[1]), /本轮已接近执行上限/);
  assert.equal((provider.bodies[1]?.tools as unknown[] | undefined)?.length ?? 0, 0);
  assert.equal(result.runs[0]?.inputTokens, 26);
  assert.equal(result.runs[0]?.outputTokens, 14);
});
