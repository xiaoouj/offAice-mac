import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiRoomService } from '@ai-room/runtime';
import { providerFixture, testModels } from './provider-fixture.ts';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function tempRoot(prefix = 'ai-room-p3-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function waitRoomIdle(service: AiRoomService, room: 'lounge' | 'meeting' | 'roundtable') {
  for (let i = 0; i < 150; i++) {
    const st = service.getRoomState(room);
    const busy = st.sessions.some(s => s.status === 'running') || st.brief?.status === 'running';
    if (!busy && service.activeRunCount === 0) return st;
    await wait(20);
  }
  return service.getRoomState(room);
}

test('P3: Lounge multi-bot group chat deduplicates user broadcasts and routes @mentions to targeted bot only', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p3-lounge-');
  const provider = await providerFixture('openai', [
    { text: 'Opus 群聊回复' },
    { text: 'Gemini 群聊回复' },
    { text: 'Gemini 单独点名回复' },
  ]);
  const service = new AiRoomService({ dataDir: join(root, 'data'), useKeychain: false });
  t.after(async () => { await service.close(); await provider.close(); cleanup(); });

  service.configureProvider({
    provider: 'openai',
    modelId: testModels.openai,
    baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key',
    defaultEngine: 'builtin-vercel',
  });

  // Turn 1: Broadcast to both opus & gemini
  service.startRoom('lounge', '大家好，聊聊架构', 'opus', ['opus', 'gemini']);
  const afterTurn1 = await waitRoomIdle(service, 'lounge');
  assert.equal(afterTurn1.sessions.length, 2);
  assert.deepEqual(afterTurn1.participants, ['opus', 'gemini']);
  assert.equal(afterTurn1.messages.filter(m => m.role === 'user').length, 1, 'broadcast user prompt is deduplicated');
  assert.equal(afterTurn1.messages.filter(m => m.role === 'assistant').length, 2);

  assert.match(JSON.stringify(provider.bodies[1]), /Opus 群聊回复/);
  assert.equal(afterTurn1.messages[0]?.content, '大家好，聊聊架构');
  // Turn 2: @gemini only triggers gemini's existing lounge session (3rd total model call, not 4th!)
  service.startRoom('lounge', '@gemini 你单独补充两点', 'opus', ['opus', 'gemini'], ['gemini']);
  const afterTurn2 = await waitRoomIdle(service, 'lounge');
  assert.equal(provider.bodies.length, 3);
  assert.equal(afterTurn2.sessions.length, 2, 'reuses existing per-role lounge sessions');
  assert.equal(afterTurn2.messages.filter(m => m.role === 'assistant').length, 3);
  assert.equal(afterTurn2.messages.filter(m => m.role === 'assistant' && m.actor === 'gemini').length, 2);
  assert.equal(afterTurn2.messages.filter(m => m.role === 'assistant' && m.actor === 'opus').length, 1);
  assert.deepEqual(provider.errors, []);
});

test('P3: Meeting room runs multi-bot agenda discussion, summarizes into brief, and transfers to project auto-plan', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p3-meeting-');
  const wsDir = join(root, 'repo');
  mkdirSync(wsDir, { recursive: true });
  const provider = await providerFixture('openai', [
    { text: 'Opus 会议观点：先稳定接口契约' },
    { text: 'DeepSeek 会议观点：补充回归测试' },
    { text: '会议纪要决议：1. 稳定契约 2. 补充回归测试' },
  ]);
  const service = new AiRoomService({ dataDir: join(root, 'data'), useKeychain: false });
  t.after(async () => { await service.close(); await provider.close(); cleanup(); });

  service.configureProvider({
    provider: 'openai',
    modelId: testModels.openai,
    baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key',
    defaultEngine: 'builtin-vercel',
  });

  service.startRoom('meeting', '确定 Q2 发布验收标准', 'opus', ['opus', 'deepseek']);
  const discussed = await waitRoomIdle(service, 'meeting');
  assert.equal(discussed.sessions.length, 2);
  assert.ok(discussed.sessions.every(s => s.status === 'done' && s.output.length > 0));
  assert.equal(discussed.brief, null);

  // Summarize meeting into structured brief
  service.summarizeRound('opus', 'meeting');
  const summarized = await waitRoomIdle(service, 'meeting');
  assert.ok(summarized.brief);
  assert.equal(summarized.brief!.status, 'done');
  assert.match(summarized.brief!.output, /会议纪要决议/);

  // One-click transfer into a real project auto-plan session with full room provenance!
  const ws = service.registerWorkspace(wsDir, { displayName: 'Q2 Repo' });
  const roomSessionIds = [...summarized.sessions.map(s => s.id), summarized.brief!.id];
  const autoPlan = service.createSession({
    workspaceId: ws.id,
    mode: 'auto',
    source: 'meeting',
    prompt: summarized.brief!.output,
    roomSessionIds,
  });
  assert.equal(autoPlan.session.mode, 'auto');
  assert.equal(autoPlan.session.status, 'planned');
  assert.equal(autoPlan.subtasks.length, 2);
  assert.deepEqual(
    autoPlan.events.find(e => e.eventType === 'session_created')?.payload.roomSessionIds,
    roomSessionIds,
  );
  assert.deepEqual(provider.errors, []);
});

test('P3: Roundtable accepts custom participants while preserving blind seal and exposing roomActiveRoles on projectBoard', { timeout: 15_000 }, async t => {
  const { root, cleanup } = tempRoot('ai-room-p3-round-');
  const provider = await providerFixture('openai', [
    { text: 'Fable 盲答方案 A' },
    { text: 'Ernie 盲答方案 B' },
  ]);
  const service = new AiRoomService({ dataDir: join(root, 'data'), useKeychain: false });
  t.after(async () => { await service.close(); await provider.close(); cleanup(); });

  service.configureProvider({
    provider: 'openai',
    modelId: testModels.openai,
    baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key',
    defaultEngine: 'builtin-vercel',
  });

  service.startRoom('roundtable', '前后端状态管理选型', 'opus', ['fable', 'ernie']);
  const board = service.getProjectBoard();
  assert.ok(Array.isArray(board.roomActiveRoles));

  const sealed = await waitRoomIdle(service, 'roundtable');
  assert.deepEqual(sealed.participants, ['fable', 'ernie']);
  assert.equal(sealed.revealed, false);
  assert.equal(sealed.sessions[0].output, '');
  assert.equal(sealed.sessions[1].output, '');

  const revealed = service.revealRound();
  assert.equal(revealed.revealed, true);
  assert.ok(revealed.sessions.some(s => s.roleId === 'fable' && s.output.includes('方案')));
  assert.ok(revealed.sessions.some(s => s.roleId === 'ernie' && s.output.includes('方案')));
  assert.deepEqual(provider.errors, []);
});
