import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AgentRunner, Role, SessionDetailSnapshot, StartOptions } from '@ai-room/contracts';
import { AcpRunner } from '@ai-room/runners';
import { AiRoomService, LocalIpcClient, startDaemon } from '@ai-room/runtime';
import { providerFixture, testModels } from './provider-fixture.ts';
import type { FixtureReply } from './provider-fixture.ts';

function directories() {
  const data = mkdtempDisposableSync(join(tmpdir(), 'airoom-role-data-'));
  const workspace = mkdtempDisposableSync(join(tmpdir(), 'airoom-role-workspace-'));
  return { dataDir: data.path, workspaceDir: workspace.path, remove() { data.remove(); workspace.remove(); } };
}

async function setup(t: TestContext, replies: readonly FixtureReply[]) {
  const { dataDir, workspaceDir, remove } = directories();
  const server = await providerFixture('openai', replies);
  let daemon = await startDaemon({ dataDir, enableHttp: false, useKeychain: false, demoStepDelayMs: 0 });
  t.after(async () => { await daemon.close(); await server.close(); remove(); });
  const client = new LocalIpcClient(daemon.socketPath);
  await client.call('provider.configure', { provider: 'openai', modelId: testModels.openai,
    apiKey: 'synthetic-r01-key', baseUrl: server.baseUrl, defaultEngine: 'builtin-vercel' });
  const workspace = await client.call<{ id: string }>('workspace.register', { path: workspaceDir });
  return { client, server, workspaceDir, workspaceId: workspace.id, async restart() {
    await daemon.close();
    daemon = await startDaemon({ dataDir, enableHttp: false, useKeychain: false });
  } };
}

async function finished(client: LocalIpcClient, sessionId: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const detail = await client.call<SessionDetailSnapshot>('session.get', { sessionId });
    if (!['ready', 'running'].includes(detail.session.status)) {
      assert.equal(detail.session.status, 'done');
      return detail;
    }
    await wait(20);
  }
  assert.fail('Session did not finish');
}

function toolsIn(body: Record<string, unknown>) {
  return (body.tools as Array<{ name: string }>).map(tool => tool.name).sort();
}

test('role binding survives daemon restart and supplies the actual Pi model, prompt, permission and tools', { timeout: 8_000 }, async t => {
  const { client, server, workspaceId, workspaceDir, restart } = await setup(t, [{ text: 'Role selected' }]);
  writeFileSync(join(workspaceDir, 'note.md'), 'Synthetic fixture.');
  const binding = { engine: 'pi', provider: 'openai', model: 'gpt-5-mini', systemPrompt: 'ROLE_BOUND_PROMPT',
    defaultPermission: 'auto-edit', harnessTools: ['read_workspace_file'] };
  await client.call('role.configure', { roleId: 'codex', binding });
  await restart();
  const role = await client.call<Role>('role.get', { roleId: 'codex' });
  assert.equal(role.engine, 'pi');
  assert.ok((await client.call<Role[]>('role.list')).some(item => item.id === 'codex' && item.systemPrompt === 'ROLE_BOUND_PROMPT'));
  const created = await client.call<SessionDetailSnapshot>('session.create', { leadRoleId: 'codex', workspaceId, prompt: 'Start from role defaults' });
  const detail = await finished(client, created.session.id);
  assert.equal(detail.session.permission, 'auto-edit');
  assert.equal(detail.runs[0].modelId, 'gpt-5-mini');
  assert.equal(server.bodies[0].model, 'gpt-5-mini');
  assert.match(JSON.stringify(server.bodies[0]), /ROLE_BOUND_PROMPT/);
  assert.deepEqual(toolsIn(server.bodies[0]), ['read_workspace_file']);
});

test('explicit choices override a role and persisted session switches use a fresh native handle with history', { timeout: 8_000 }, async t => {
  const { client, server } = await setup(t, [{ text: 'FIRST_REPLY' }, { text: 'SECOND_REPLY' }, { text: 'THIRD_REPLY' }]);
  await client.call('role.configure', { roleId: 'iris', binding: { engine: 'vercel', model: 'unused-role-model' } });
  const created = await client.call<SessionDetailSnapshot>('session.create', { leadRoleId: 'iris', engine: 'pi', modelId: testModels.openai, prompt: 'FIRST_QUESTION' });
  const id = created.session.id;
  const first = await finished(client, id);
  assert.equal(first.session.engine, 'pi');
  assert.ok(first.session.engineSessionRef);
  const configured = await client.call<SessionDetailSnapshot>('session.configure', { sessionId: id, modelId: 'gpt-5-mini' });
  assert.equal(configured.session.engineSessionRef, null);
  await client.call('session.sendMessage', { sessionId: id, content: 'SECOND_QUESTION' });
  const second = await finished(client, id);
  assert.ok(second.session.engineSessionRef && second.session.engineSessionRef !== first.session.engineSessionRef);
  assert.equal(server.bodies[1].model, 'gpt-5-mini');
  assert.match(JSON.stringify(server.bodies[1]), /FIRST_QUESTION.*FIRST_REPLY.*SECOND_QUESTION/);
  await client.call('session.sendMessage', { sessionId: id, engine: 'vercel', modelId: 'fixture-vercel-override', content: 'THIRD_QUESTION' });
  const third = await finished(client, id);
  assert.equal(third.session.engine, 'vercel');
  assert.equal(server.bodies[2].model, 'fixture-vercel-override');
  assert.match(JSON.stringify(server.bodies[2]), /SECOND_REPLY.*THIRD_QUESTION/);
  assert.equal((await client.call<Role>('role.get', { roleId: 'iris' })).model, 'unused-role-model');
});

test('readonly role exposes the four Broker tools and provider defaults still accept legacy aliases', { timeout: 8_000 }, async t => {
  const { client, server, workspaceId } = await setup(t, [{ text: 'Restricted review' }]);
  const catalog = await client.call<{ availableEngines: string[] }>('provider.list');
  assert.ok(catalog.availableEngines.includes('acp:claude'));
  assert.deepEqual(await client.call('provider.test', { provider: 'anthropic', engine: 'acp:claude' }), { ok: true });
  await client.call('provider.setEngine', { engine: 'builtin-pi' });
  await client.call('role.configure', { roleId: 'vela', binding: { engine: 'readonly' } });
  const created = await client.call<SessionDetailSnapshot>('session.create', { leadRoleId: 'vela', workspaceId, prompt: 'Review only' });
  const detail = await finished(client, created.session.id);
  const expected = ['git_readonly', 'list_workspace_files', 'propose_file_change', 'read_workspace_file'];
  assert.equal(detail.session.engine, 'readonly');
  assert.deepEqual(toolsIn(server.bodies[0]), expected);
  assert.deepEqual(detail.runs[0].grantedTools.map(tool => tool.name).sort(), expected);
  await assert.rejects(client.call('session.configure', { sessionId: detail.session.id, engine: 'never-registered' }), /Unsupported engine/);
  assert.equal((await client.call<SessionDetailSnapshot>('session.get', { sessionId: detail.session.id })).session.engine, 'readonly');
});

test('the registry dispatches Claude by EngineKind with its own default model and rejects full-auto outside a worktree', async t => {
  const { dataDir, workspaceDir, remove } = directories();
  const starts: StartOptions[] = [];
  const runner: AgentRunner = {
    kind: 'acp:claude',
    capabilities: () => ({ resume: false, cancel: true, streamingToolOutput: false, nativeHarnessTools: false, reportsContext: false }),
    async start(opts) {
      starts.push(opts);
      return { async prompt() { opts.emit({ type: 'text.delta', text: 'ACP dispatched' }); opts.emit({ type: 'done', stopReason: 'end_turn' }); },
        async cancel() {}, async dispose() {}, engineSessionRef: () => undefined };
    },
  };
  const service = new AiRoomService({ dataDir, runnerFactories: { 'acp:claude': () => runner } });
  t.after(async () => { await service.close(); remove(); });
  service.setDefaultEngine('acp:claude');
  const session = service.createSession({ prompt: 'Use the global Claude engine' }).session;
  for (let attempt = 0; attempt < 100 && service.activeRunCount; attempt++) await wait(10);
  assert.equal(service.getSessionDetail(session.id)?.session.outputText, 'ACP dispatched');
  assert.equal(starts[0].role.engine, 'acp:claude');
  assert.equal(starts[0].modelConfig?.provider, 'anthropic');
  assert.equal(starts[0].modelConfig?.modelId, '');
  const ws = service.registerWorkspace(workspaceDir);
  service.configureRole('unattended', { engine: 'acp:claude', defaultPermission: 'full-auto' });
  assert.throws(() => service.createSession({ workspaceId: ws.id, leadRoleId: 'unattended', prompt: 'Unsafe workspace' }), /Git worktree/);
  assert.equal(service.listSessions().length, 1);

  const git = (...args: string[]) => execFileSync('git', ['-C', workspaceDir, '-c', `core.hooksPath=${join(workspaceDir, 'no-hooks')}`, ...args], { stdio: 'ignore' });
  git('init');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'fixture');
  const linkedPath = join(workspaceDir, 'checkout');
  git('worktree', 'add', '--detach', linkedPath);
  const linked = service.registerWorkspace(linkedPath);
  const isolated = service.createSession({ workspaceId: linked.id, leadRoleId: 'unattended', prompt: 'Use isolated checkout', mode: 'manual' });
  assert.equal(service.storage.getSession(isolated.session.id)?.permission, 'full-auto');
});


test('Claude receives the bound role prompt before the first user message', { timeout: 8_000 }, async t => {
  const { dataDir, remove } = directories();
  const fixture = fileURLToPath(new URL('../../packages/runners/__tests__/fixtures/fake-acp-agent.mjs', import.meta.url));
  const service = new AiRoomService({ dataDir, runnerFactories: {
    'acp:claude': () => new AcpRunner({}, { command: process.execPath, args: [fixture] }),
  } });
  t.after(async () => { await service.close(); remove(); });
  service.configureRole('planner', { engine: 'acp:claude', systemPrompt: 'CLAUDE_ROLE_FIXTURE' });
  const { session } = service.createSession({ leadRoleId: 'planner', prompt: 'FIRST_CLAUDE_PROMPT' });
  for (let attempt = 0; attempt < 100 && service.activeRunCount; attempt++) await wait(20);
  const first = service.storage.getSessionDetail(session.id)!;
  assert.equal(first.session.status, 'done');
  assert.match(first.session.outputText, /^CLAUDE_ROLE_FIXTURE[\s\S]*FIRST_CLAUDE_PROMPT$/);
  service.sendChatMessage({ sessionId: session.id, content: 'SECOND_CLAUDE_PROMPT' });
  for (let attempt = 0; attempt < 100 && service.activeRunCount; attempt++) await wait(20);
  const second = service.storage.getSessionDetail(session.id)!;
  assert.match(second.session.outputText, /FIRST_CLAUDE_PROMPT.*SECOND_CLAUDE_PROMPT/);
  assert.equal(second.session.outputText.match(/CLAUDE_ROLE_FIXTURE/g)?.length, 1);
});

test('a missing Claude adapter executable fails the run without taking down the service', { timeout: 8_000 }, async t => {
  const { dataDir, remove } = directories();
  const service = new AiRoomService({ dataDir, runnerFactories: {
    'acp:claude': () => new AcpRunner({}, { command: join(dataDir, 'missing-claude-adapter') }),
  } });
  t.after(async () => { await service.close(); remove(); });
  const { session } = service.createSession({ engine: 'acp:claude', prompt: 'Operator has no adapter' });
  for (let attempt = 0; attempt < 100 && service.activeRunCount; attempt++) await wait(20);
  const detail = service.storage.getSessionDetail(session.id)!;
  assert.equal(detail.session.status, 'failed');
  assert.equal(detail.runs[0].status, 'failed');
  assert.ok(detail.events.some(event => event.eventType === 'run_failed'));
  assert.equal(service.getRole('luma').id, 'luma');
});
