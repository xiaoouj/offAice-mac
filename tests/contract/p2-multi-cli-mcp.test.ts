import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpRunner, resolveMcpBridgeEntry } from '@ai-room/runners';
import { LocalIpcServer, AiRoomService } from '@ai-room/runtime';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function tempRoot(prefix = 'ai-room-p2-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function writeMcpSpyAcpAgent(scriptPath: string) {
  const sdkEntry = new URL('../../packages/runners/node_modules/@agentclientprotocol/sdk/dist/acp.js', import.meta.url).href;
  writeFileSync(scriptPath, `
import { Readable, Writable } from 'node:stream';
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(sdkEntry)};

let capturedMcpServers = [];
const agent = {
  async initialize() {
    return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: true }, authMethods: [] };
  },
  async authenticate() { return {}; },
  async newSession(params) {
    capturedMcpServers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
    return { sessionId: 'p2-spy-sess', modes: { currentModeId: 'default' } };
  },
  async prompt(params) {
    const aiRoomMcp = capturedMcpServers.find(s => s?.name === 'ai-room') || null;
    const payload = {
      customAllowedEnv: process.env.P2_CUSTOM_CLI_FLAG ?? null,
      mcpInjected: Boolean(aiRoomMcp),
      mcpEnv: aiRoomMcp ? Object.fromEntries((aiRoomMcp.env || []).map(e => [e.name, e.value])) : null,
      promptTail: (params.prompt || []).filter(p => p.type === 'text').map(p => p.text).join(' ').slice(-60),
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
}

test('P2: registers all 5 external CLI engines and persists custom ACP CLI config across restart', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p2-custom-');
  const dataDir = join(root, 'data');
  const spyPath = join(root, 'spy-acp.mjs');
  writeMcpSpyAcpAgent(spyPath);

  const prevFlag = process.env.P2_CUSTOM_CLI_FLAG;
  process.env.P2_CUSTOM_CLI_FLAG = 'custom-acp-ok';
  t.after(() => {
    if (prevFlag === undefined) delete process.env.P2_CUSTOM_CLI_FLAG;
    else process.env.P2_CUSTOM_CLI_FLAG = prevFlag;
    cleanup();
  });

  let service = new AiRoomService({ dataDir, useKeychain: false });
  const catalog = service.listProviderProfiles();
  for (const eng of ['acp:claude', 'acp:codex', 'acp:gemini', 'acp:opencode', 'acp:custom']) {
    assert.ok(catalog.availableEngines.includes(eng as never), `expected ${eng} in availableEngines`);
  }

  service.updateCustomAcpConfig({
    label: 'DSH ACP',
    command: process.execPath,
    args: [spyPath],
    envAllow: ['P2_CUSTOM_CLI_FLAG'],
  });
  await service.close();

  // Reopen service and verify custom ACP config persists and actually launches!
  service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => { await service.close(); });
  const saved = service.getCustomAcpConfig();
  assert.equal(saved.label, 'DSH ACP');
  assert.equal(saved.command, process.execPath);
  assert.deepEqual(saved.args, [spyPath]);
  assert.deepEqual(saved.envAllow, ['P2_CUSTOM_CLI_FLAG']);

  const { session } = service.createSession({ engine: 'acp:custom', provider: 'openai', prompt: 'PING_CUSTOM_ACP' });
  for (let i = 0; i < 120 && service.activeRunCount > 0; i++) await wait(20);
  const detail = service.getSessionDetail(session.id)!;
  assert.equal(detail.session.status, 'done');
  const report = JSON.parse(detail.session.outputText) as { customAllowedEnv: string | null };
  assert.equal(report.customAllowedEnv, 'custom-acp-ok');
});

test('P2: stdio MCP progress bridge exposes session-scoped report_progress and complete_task over live IPC socket', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p2-mcp-');
  const dataDir = join(root, 'data');
  const socketPath = join(root, 'runtime.sock');
  const service = new AiRoomService({ dataDir, useKeychain: false });
  const ipc = new LocalIpcServer(service, { socketPath });
  await ipc.start();
  t.after(async () => { await ipc.close(); await service.close(); cleanup(); });

  const wsDir = join(root, 'ws');
  mkdirSync(wsDir, { recursive: true });
  const ws = service.registerWorkspace(wsDir);
  const { session } = service.createSession({ workspaceId: ws.id, mode: 'manual', prompt: 'MCP bridged task' });

  const child = spawn(process.execPath, [resolveMcpBridgeEntry()], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, AI_ROOM_SOCKET: socketPath, AI_ROOM_SESSION_ID: session.id },
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch { /* ignore */ } });

  const responses = new Map<number, Record<string, unknown>>();
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as { id?: number } & Record<string, unknown>;
        if (typeof msg.id === 'number') responses.set(msg.id, msg);
      }
      nl = buf.indexOf('\n');
    }
  });

  const rpc = async (id: number, method: string, params: Record<string, unknown> = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    for (let i = 0; i < 100 && !responses.has(id); i++) await wait(20);
    assert.ok(responses.has(id), `expected MCP response for ${method}`);
    return responses.get(id)!;
  };

  const init = await rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal((init.result as { serverInfo?: { name?: string } })?.serverInfo?.name, 'ai-room-mcp-bridge');

  const listed = await rpc(2, 'tools/list');
  const toolNames = ((listed.result as { tools: Array<{ name: string }> }).tools).map(x => x.name).sort();
  assert.deepEqual(toolNames, ['complete_task', 'report_progress']);

  const prog = await rpc(3, 'tools/call', { name: 'report_progress', arguments: { text: '正在跑集成测试', percent: 70 } });
  assert.equal((prog.result as { isError?: boolean })?.isError, undefined);

  const comp = await rpc(4, 'tools/call', {
    name: 'complete_task',
    arguments: { summary: '外部 CLI 已完成全部改动', artifacts: ['src/feature.ts'], status: 'done' },
  });
  assert.equal((comp.result as { isError?: boolean })?.isError, undefined);

  const detail = service.getSessionDetail(session.id)!;
  assert.equal(detail.session.status, 'done');
  assert.equal(detail.session.outputText, '外部 CLI 已完成全部改动');
  assert.ok(detail.events.some(e => e.eventType === 'progress_report' && e.message.includes('70%')));
  assert.ok(detail.events.some(e => e.eventType === 'task_completed'));
});

test('P2: parallel multi-CLI dispatch (acp:gemini + acp:custom) injects per-session MCP bridge cleanly', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p2-parallel-');
  const dataDir = join(root, 'data');
  const socketPath = join(root, 'runtime.sock');
  const spyPath = join(root, 'spy-acp.mjs');
  writeMcpSpyAcpAgent(spyPath);

  const service = new AiRoomService({
    dataDir,
    useKeychain: false,
    runnerFactories: {
      'acp:gemini': connections => new AcpRunner(connections, {
        engineKind: 'acp:gemini',
        command: process.execPath,
        args: [spyPath],
        mcpServers: opts => [{
          name: 'ai-room',
          command: process.execPath,
          args: [resolveMcpBridgeEntry()],
          env: { AI_ROOM_SOCKET: socketPath, AI_ROOM_SESSION_ID: opts.session.id },
        }],
      }),
    },
  });
  service.updateCustomAcpConfig({ command: process.execPath, args: [spyPath], envAllow: [] });

  const ipc = new LocalIpcServer(service, { socketPath });
  await ipc.start();
  t.after(async () => { await ipc.close(); await service.close(); cleanup(); });

  const wsDir = join(root, 'ws');
  mkdirSync(wsDir, { recursive: true });
  const ws = service.registerWorkspace(wsDir);
  const parent = service.createSession({ workspaceId: ws.id, origin: 'personal', mode: 'manual', prompt: 'Parallel dispatch parent' }).session;

  const [d1, d2] = await Promise.all([
    service.dispatchTaskFromTool(parent.id, {
      title: 'Gemini 并行任务',
      brief: 'TASK_GEMINI_PARALLEL',
      roleId: 'gemini',
      engine: 'acp:gemini',
    }),
    service.dispatchTaskFromTool(parent.id, {
      title: 'Custom ACP 并行任务',
      brief: 'TASK_CUSTOM_PARALLEL',
      roleId: 'deepseek',
      engine: 'acp:custom',
    }),
  ]);

  for (let i = 0; i < 150; i++) {
    const s1 = service.storage.getSession(d1.taskId)?.status;
    const s2 = service.storage.getSession(d2.taskId)?.status;
    if (s1 === 'done' && s2 === 'done' && service.activeRunCount === 0) break;
    await wait(25);
  }

  const out1 = JSON.parse(service.storage.getSession(d1.taskId)!.outputText) as { mcpInjected: boolean; mcpEnv: Record<string, string> };
  const out2 = JSON.parse(service.storage.getSession(d2.taskId)!.outputText) as { mcpInjected: boolean; mcpEnv: Record<string, string> };

  assert.equal(out1.mcpInjected, true);
  assert.equal(out1.mcpEnv.AI_ROOM_SESSION_ID, d1.taskId);
  assert.equal(out1.mcpEnv.AI_ROOM_SOCKET, socketPath);

  assert.equal(out2.mcpInjected, true);
  assert.equal(out2.mcpEnv.AI_ROOM_SESSION_ID, d2.taskId);
  assert.equal(out2.mcpEnv.AI_ROOM_SOCKET, socketPath);

  const board = service.listDispatchBoard(parent.id);
  assert.equal(board.length, 2);
  assert.ok(board.some(item => item.taskId === d1.taskId && item.engine === 'acp:gemini' && item.status === 'done'));
  assert.ok(board.some(item => item.taskId === d2.taskId && item.engine === 'acp:custom' && item.status === 'done'));
});
