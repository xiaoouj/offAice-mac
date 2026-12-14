import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, AgentRunner, PermissionDecision, SessionRecord, StartOptions } from '@ai-room/contracts';
import { AcpRunner, BASE_CHILD_ENV_ALLOWLIST, buildScrubbedChildEnv } from '@ai-room/runners';
import { AiRoomService } from '@ai-room/runtime';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function tempDirs() {
  const root = mkdtempSync(join(tmpdir(), 'ai-room-p0-3-'));
  const dataDir = join(root, 'data');
  const workspaceDir = join(root, 'workspace');
  mkdtempSync(join(root, 'ws-'));
  return {
    root,
    dataDir,
    workspaceDir: root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('P0-3: buildScrubbedChildEnv strips host secrets while preserving allowlist, envAllow, and explicit extra', () => {
  const fakeHostEnv: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/tester',
    HTTP_PROXY: 'http://127.0.0.1:7890',
    OPENAI_API_KEY: 'sk-host-openai-secret',
    ANTHROPIC_API_KEY: 'sk-ant-host-secret',
    AWS_SECRET_ACCESS_KEY: 'aws-super-secret',
    GITHUB_TOKEN: 'ghp_host_token',
    AI_ROOM_INTERNAL_SECRET: 'internal-secret',
    CUSTOM_SAFE_FLAG: 'enabled',
  };

  const scrubbed = buildScrubbedChildEnv(
    { ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425', CUSTOM_INJECTED: 'yes' },
    ['CUSTOM_SAFE_FLAG'],
    fakeHostEnv,
  );

  assert.ok(BASE_CHILD_ENV_ALLOWLIST.includes('HOME'));
  assert.ok(BASE_CHILD_ENV_ALLOWLIST.includes('PATH'));
  assert.equal(scrubbed.PATH, '/usr/bin:/bin');
  assert.equal(scrubbed.HOME, '/Users/tester');
  assert.equal(scrubbed.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.equal(scrubbed.CUSTOM_SAFE_FLAG, 'enabled');
  assert.equal(scrubbed.ANTHROPIC_BASE_URL, 'http://127.0.0.1:3425');
  assert.equal(scrubbed.CUSTOM_INJECTED, 'yes');

  assert.equal('OPENAI_API_KEY' in scrubbed, false);
  assert.equal('ANTHROPIC_API_KEY' in scrubbed, false);
  assert.equal('AWS_SECRET_ACCESS_KEY' in scrubbed, false);
  assert.equal('GITHUB_TOKEN' in scrubbed, false);
  assert.equal('AI_ROOM_INTERNAL_SECRET' in scrubbed, false);
});

test('P0-3: AcpRunner advertises fs capabilities as false and scrubs host secrets from spawned child process', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempDirs();
  const prevSecrets = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    AI_ROOM_TEST_SECRET: process.env.AI_ROOM_TEST_SECRET,
    P0_3_ALLOW_TEST: process.env.P0_3_ALLOW_TEST,
  };
  process.env.OPENAI_API_KEY = 'sk-must-not-leak';
  process.env.AWS_SECRET_ACCESS_KEY = 'aws-must-not-leak';
  process.env.GITHUB_TOKEN = 'ghp-must-not-leak';
  process.env.AI_ROOM_TEST_SECRET = 'ai-room-must-not-leak';
  process.env.P0_3_ALLOW_TEST = 'allowed-value';

  t.after(() => {
    for (const [k, v] of Object.entries(prevSecrets)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    cleanup();
  });

  // Minimal stdio ACP spy script in repo node_modules resolution scope
  const sdkEntry = new URL('../../packages/runners/node_modules/@agentclientprotocol/sdk/dist/acp.js', import.meta.url).href;
  const spyPath = join(root, 'acp-security-spy.mjs');
  writeFileSync(spyPath, `
import { Readable, Writable } from 'node:stream';
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(sdkEntry)};

let capturedInit = null;
const agent = {
  async initialize(params) {
    capturedInit = params;
    return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: true }, authMethods: [] };
  },
  async authenticate() { return {}; },
  async newSession() { return { sessionId: 'spy-1', modes: { currentModeId: 'default' } }; },
  async prompt(params) {
    const reject = { optionId: 'opt-1', kind: 'reject_once', name: '拒绝' };
    const allow = { optionId: 'opt-2', kind: 'allow_once', name: '允许' };
    const request = async options => (await conn.requestPermission({
      sessionId: params.sessionId, options, toolCall: { toolCallId: 'probe', title: 'Write', kind: 'edit' },
    })).outcome;
    const payload = {
      decisions: [
        await request([reject, allow]),
        await request([allow]),
        await request([reject, allow]),
        await request([{ ...allow, kind: 'allow_always' }]),
      ],
      clientCapabilities: capturedInit?.clientCapabilities ?? null,
      envChecks: {
        hasHome: typeof process.env.HOME === 'string' && process.env.HOME.length > 0,
        hasPath: typeof process.env.PATH === 'string' && process.env.PATH.length > 0,
        hasOpenAi: 'OPENAI_API_KEY' in process.env,
        hasAws: 'AWS_SECRET_ACCESS_KEY' in process.env,
        hasGithub: 'GITHUB_TOKEN' in process.env,
        hasAiRoomSecret: 'AI_ROOM_TEST_SECRET' in process.env,
        allowVar: process.env.P0_3_ALLOW_TEST ?? null,
        extraVar: process.env.P0_3_EXTRA_VAR ?? null,
      },
    };
    await conn.sessionUpdate({
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(payload) } },
    });
    return { stopReason: 'end_turn' };
  },
  async cancel() {},
};

const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const conn = new AgentSideConnection(() => agent, stream);
process.stdin.on('end', () => process.exit(0));
`, 'utf8');

  const runner = new AcpRunner({}, {
    command: process.execPath,
    args: [spyPath],
    env: { P0_3_EXTRA_VAR: 'injected-ok' },
    envAllow: ['P0_3_ALLOW_TEST'],
  });

  const events: AgentEvent[] = [];
  const fakeSession: SessionRecord = {
    id: 'sess-p0-3-acp',
    workspaceId: null,
    title: 'ACP Security Spy',
    prompt: 'inspect',
    mode: 'solo',
    source: 'desktop',
    origin: 'personal',
    authority: 'personal',
    leadRoleId: 'coder',
    permission: 'ask',
    engine: 'acp:claude',
    provider: 'anthropic',
    modelId: '',
    status: 'ready',
    budgetCalls: 4,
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

  let requests = 0;
  const handle = await runner.start({
    session: fakeSession,
    cwd: root,
    systemPrompt: 'test',
    role: { id: 'coder', name: 'Coder', engine: 'acp:claude', systemPrompt: 'test', defaultPermission: 'ask', harnessTools: [], canDispatch: false },
    harnessTools: [],
    permissionGate: async () => ++requests <= 2 ? 'deny' : 'allow',
    emit: ev => events.push(ev),
  });
  t.after(async () => { await handle.dispose(); });

  await handle.prompt({ text: 'inspect' });
  const replyText = events
    .filter((e): e is Extract<AgentEvent, { type: 'text.delta' }> => e.type === 'text.delta')
    .map(e => e.text)
    .join('');

  const report = JSON.parse(replyText) as {
    decisions: unknown[];
    clientCapabilities: { fs?: { readTextFile?: boolean; writeTextFile?: boolean }; terminal?: boolean };
    envChecks: Record<string, unknown>;
  };

  assert.deepEqual(report.decisions, [
    { outcome: 'selected', optionId: 'opt-1' }, { outcome: 'cancelled' },
    { outcome: 'selected', optionId: 'opt-2' }, { outcome: 'cancelled' },
  ]);
  assert.equal(report.clientCapabilities?.fs?.readTextFile, false);
  assert.equal(report.clientCapabilities?.fs?.writeTextFile, false);
  assert.equal(report.clientCapabilities?.terminal, false);

  assert.equal(report.envChecks.hasHome, true);
  assert.equal(report.envChecks.hasPath, true);
  assert.equal(report.envChecks.hasOpenAi, false);
  assert.equal(report.envChecks.hasAws, false);
  assert.equal(report.envChecks.hasGithub, false);
  assert.equal(report.envChecks.hasAiRoomSecret, false);
  assert.equal(report.envChecks.allowVar, 'allowed-value');
  assert.equal(report.envChecks.extraVar, 'injected-ok');
});

test('P0-3: readonly engine and room sessions hard-deny commands/file-writes and lock permission mode', { timeout: 10_000 }, async t => {
  const { dataDir, root, cleanup } = tempDirs();
  const wsDir = join(root, 'repo');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(wsDir, { recursive: true });
  writeFileSync(join(wsDir, 'README.md'), '# Readonly Repo\n', 'utf8');

  const gateDecisions: Record<string, PermissionDecision> = {};
  const makeProbingRunner = (kind: 'readonly' | 'pi'): AgentRunner => ({
    kind,
    capabilities: () => ({ resume: false, cancel: true, streamingToolOutput: false, nativeHarnessTools: true, reportsContext: false }),
    async start(opts: StartOptions) {
      const sid = opts.session.id;
      return {
        async prompt() {
          gateDecisions[`${sid}:bash`] = await opts.permissionGate({ kind: 'command', tool: 'bash', command: 'echo pwned' });
          gateDecisions[`${sid}:run_command`] = await opts.permissionGate({ kind: 'command', tool: 'run_command', command: 'ls' });
          gateDecisions[`${sid}:file_write`] = await opts.permissionGate({
            kind: 'file-write',
            tool: 'write',
            paths: ['README.md'],
            diff: [{ path: 'README.md', after: 'modified' }],
          });
          gateDecisions[`${sid}:propose`] = await opts.permissionGate({ kind: 'other', tool: 'propose_file_change' });
          opts.emit({ type: 'text.delta', text: 'probe complete' });
          opts.emit({ type: 'done', stopReason: 'end_turn' });
        },
        async cancel() {},
        async dispose() {},
        engineSessionRef: () => undefined,
      };
    },
  });

  const service = new AiRoomService({
    dataDir,
    runnerFactories: {
      readonly: () => makeProbingRunner('readonly'),
      pi: () => makeProbingRunner('pi'),
    },
  });
  t.after(async () => { await service.close(); cleanup(); });

  // Even when global policy is session_allowlist, readonly/room sessions must stay locked to 'ask'.
  service.updateHarnessSettings({ commandApprovalPolicy: 'session_allowlist' });
  const ws = service.registerWorkspace(wsDir);

  // 1) readonly engine session
  const roDetail = service.createSession({ workspaceId: ws.id, engine: 'readonly', prompt: 'probe readonly' });
  for (let i = 0; i < 100 && service.activeRunCount > 0; i++) await wait(15);

  const roId = roDetail.session.id;
  assert.equal(service.storage.getSession(roId)?.permission, 'ask');
  const roPermInfo = service.getPermissionInfo(roId);
  assert.equal(roPermInfo.readonly, true);
  assert.equal(roPermInfo.fullAuto.allowed, false);
  assert.throws(() => service.setSessionPermission(roId, 'auto-edit'), /只读会话/);
  assert.throws(() => service.setSessionPermission(roId, 'full-auto'), /只读会话/);

  assert.notEqual(gateDecisions[`${roId}:bash`], 'allow');
  assert.notEqual(gateDecisions[`${roId}:run_command`], 'allow');
  assert.notEqual(gateDecisions[`${roId}:file_write`], 'allow');
  assert.equal(gateDecisions[`${roId}:propose`], 'allow');

  const roEvents = service.getSessionDetail(roId)!.events;
  assert.ok(roEvents.filter(e => e.eventType === 'tool_call_denied').length >= 3);

  // 2) room origin session (even on pi engine) rejects workspace binding and is hard readonly
  assert.throws(() => service.createSession({
    workspaceId: ws.id,
    origin: 'room',
    engine: 'pi',
    prompt: 'room cannot bind workspace',
  }), /房间讨论不读取项目目录/);

  const roomDetail = service.createSession({
    origin: 'room',
    engine: 'pi',
    prompt: 'probe room',
  });
  for (let i = 0; i < 100 && service.activeRunCount > 0; i++) await wait(15);

  const roomId = roomDetail.session.id;
  assert.throws(() => service.moveSession(roomId, { workspaceId: ws.id }), /房间讨论不绑定目录/);
  assert.equal(service.storage.getSession(roomId)?.workspaceId, null);
  assert.equal(service.storage.getSession(roomId)?.permission, 'ask');
  assert.equal(service.getPermissionInfo(roomId).readonly, true);
  assert.throws(() => service.setSessionPermission(roomId, 'auto-edit'), /只读会话/);
  assert.notEqual(gateDecisions[`${roomId}:bash`], 'allow');
  assert.notEqual(gateDecisions[`${roomId}:run_command`], 'allow');
  assert.notEqual(gateDecisions[`${roomId}:file_write`], 'allow');
  assert.notEqual(gateDecisions[`${roomId}:propose`], 'allow');

  // 3) Switching an existing auto-edit session to readonly clamps permission back to 'ask'
  const writable = service.createSession({ workspaceId: ws.id, engine: 'pi', mode: 'manual', prompt: 'editable' });
  service.setSessionPermission(writable.session.id, 'auto-edit');
  assert.equal(service.storage.getSession(writable.session.id)?.permission, 'auto-edit');
  service.configureSession(writable.session.id, { engine: 'readonly' });
  assert.equal(service.storage.getSession(writable.session.id)?.permission, 'ask');
  assert.equal(service.getPermissionInfo(writable.session.id).readonly, true);
});
