import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import type { AgentRunner, RunHandle, StartOptions } from '@ai-room/contracts';
import { AiRoomService } from '@ai-room/runtime';
import { providerFixture, testModels } from './provider-fixture.ts';

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitForStatus(service: AiRoomService, sessionId: string, targets: string[], timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const det = service.getSessionDetail(sessionId);
    if (det && targets.includes(det.session.status)) return det;
    await wait(25);
  }
  const latest = service.getSessionDetail(sessionId);
  throw new Error(`Timed out waiting for [${targets.join(',')}], got ${latest?.session.status}`);
}

test('P0-2: active context occupancy is persisted separately from cumulative multi-step token spend', async t => {
  const dataDir = mkTempDir('airoom-p02-ctx-data-');
  const wsDir = mkTempDir('airoom-p02-ctx-ws-');
  fs.writeFileSync(path.join(wsDir, 'spec.md'), '# Spec\nLoad limit: 40T\n', 'utf8');
  const provider = await providerFixture('openai', [
    { tool: 'list_workspace_files', input: {} },
    { tool: 'read_workspace_file', input: { path: 'spec.md' } },
    { text: '已确认 spec.md 中载荷上限为 40T。' },
  ]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai',
    modelId: testModels.openai,
    baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key',
    engine: 'builtin-vercel',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({
    prompt: '核查 spec.md 的载荷参数',
    workspaceId: ws.id,
    mode: 'solo',
    origin: 'personal',
    authority: 'personal',
    engine: 'builtin-vercel',
  });

  const done = await waitForStatus(service, created.session.id, ['done']);
  const run = done.runs[0]!;
  const cumulative = run.inputTokens + run.outputTokens;
  // 3 model steps × 20 tokens each = 60 cumulative tokens, while latest single-step context occupancy is 20!
  assert.ok(cumulative >= 40, `expected multi-step cumulative tokens >= 40, got ${cumulative}`);
  assert.equal(done.session.contextUsedTokens, 20, 'contextUsedTokens must reflect latest step occupancy, not cumulative sum');
  assert.ok((done.session.contextUsedTokens ?? 0) < cumulative);
});

test('P0-2: budget stop auto-saves phaseSummary (with readFiles & facts) and continueSession resumes from checkpoint', async t => {
  const dataDir = mkTempDir('airoom-p02-resume-data-');
  const wsDir = mkTempDir('airoom-p02-resume-ws-');
  fs.writeFileSync(path.join(wsDir, 'crm-main.ts'), 'export const VERSION = "2.1";\n', 'utf8');
  const provider = await providerFixture('openai', [
    // Turn 1: reads file (20 tokens), then writes partial summary (total 40 tokens >= maxTokensPerRun 30 -> budget_exceeded + needs_check)
    { tool: 'read_workspace_file', input: { path: 'crm-main.ts' } },
    { text: '已读取 crm-main.ts，确认版本号为 2.1，后续还需整理模块清单。' },
    // Turn 2 (via continueSession): finishes cleanly
    { text: '已从阶段断点续接并完成全部检查。' },
  ]);
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => {
    service.close();
    await provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.updateHarnessSettings({ maxStepsPerRun: 6, maxTokensPerRun: 30 });
  service.configureProvider({
    provider: 'openai',
    modelId: testModels.openai,
    baseUrl: provider.baseUrl,
    apiKey: 'synthetic-r01-key',
    engine: 'builtin-vercel',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({
    prompt: '分析 CRM 主模块并总结结构',
    workspaceId: ws.id,
    mode: 'solo',
    origin: 'personal',
    authority: 'personal',
    engine: 'builtin-vercel',
  });

  const stopped = await waitForStatus(service, created.session.id, ['needs_check']);
  assert.ok(stopped.session.phaseSummary, 'phaseSummary should be saved automatically on budget stop');
  assert.ok(stopped.session.phaseSummary.readFiles.includes('crm-main.ts'), 'phaseSummary preserves readFiles');
  assert.ok(stopped.session.phaseSummary.confirmedFacts.some(f => f.includes('crm-main.ts')));
  assert.ok(stopped.session.phaseSummary.modelNotes?.some(f => f.includes('2.1')));
  assert.ok(!stopped.session.phaseSummary.confirmedFacts.some(f => f.includes('2.1')));
  assert.ok(stopped.session.phaseSummary.pendingItems.length > 0, 'phaseSummary captures pending items');

  // 1-click resume carries readFiles into continuation prompt
  service.updateHarnessSettings({ maxStepsPerRun: 6, maxTokensPerRun: 0 });
  service.continueSession(created.session.id, '重点输出模块清单');
  const resumed = await waitForStatus(service, created.session.id, ['done']);
  assert.match(resumed.session.outputText, /完成全部检查/);
  const lastUserMsg = [...resumed.messages].reverse().find(m => m.role === 'user')!;
  assert.match(lastUserMsg.content, /crm-main\.ts/);
  assert.match(lastUserMsg.content, /重点输出模块清单/);
});

test('P0-2: compactSession invokes native handle.compact() and updates contextUsedTokens; non-native falls back to phaseSummary', async t => {
  const dataDir = mkTempDir('airoom-p02-compact-data-');
  const wsDir = mkTempDir('airoom-p02-compact-ws-');
  let compactCalls = 0;

  const compactingRunner: AgentRunner = {
    kind: 'pi',
    capabilities: () => ({ resume: true, cancel: true, streamingToolOutput: false, nativeHarnessTools: true, reportsContext: true }),
    async start(opts: StartOptions): Promise<RunHandle> {
      return {
        engineSessionRef: () => 'fake-pi-ref',
        async prompt() {
          opts.emit({ type: 'text.delta', text: '阶段一分析已完成。' });
          opts.emit({ type: 'usage', inputTokens: 90_000, outputTokens: 2_000, contextUsed: 88_000, contextMax: 128_000 });
          opts.emit({ type: 'text.done', text: '阶段一分析已完成。' });
          opts.emit({ type: 'done', stopReason: 'end_turn' });
        },
        async compact() {
          compactCalls += 1;
          return { summary: '压缩摘要：已确认核心架构与 3 个待办。', tokensBefore: 88_000, tokensAfter: 12_500 };
        },
        async cancel() {},
        async dispose() {},
      };
    },
  };

  const service = new AiRoomService({
    dataDir,
    useKeychain: false,
    runnerFactories: { pi: () => compactingRunner },
  });
  t.after(() => {
    service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  });
  service.configureProvider({
    provider: 'openai',
    modelId: 'gpt-5-mini',
    apiKey: 'synthetic-key',
    defaultEngine: 'builtin-pi',
  });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({
    prompt: '长任务分析',
    workspaceId: ws.id,
    mode: 'solo',
    origin: 'personal',
    authority: 'personal',
  });
  const done = await waitForStatus(service, created.session.id, ['done']);
  assert.equal(done.session.contextUsedTokens, 88_000);
  assert.equal(done.session.contextMaxTokens, 128_000);

  const pending = service.compactSession(created.session.id, '保留核心结论');
  assert.throws(() => service.continueSession(created.session.id), /正在运行/);
  await assert.rejects(service.compactSession(created.session.id), /正在运行/);
  const compacted = await pending;
  assert.equal(compactCalls, 1);
  assert.equal(compacted.nativeCompacted, true);
  assert.equal(compacted.detail.session.contextUsedTokens, 12_500);
  assert.equal(compacted.detail.session.lastCompaction?.tokensBefore, 88_000);
  assert.equal(compacted.detail.session.lastCompaction?.tokensAfter, 12_500);
  assert.ok(compacted.detail.session.phaseSummary?.modelNotes?.some(f => f.includes('核心架构')));
  assert.deepEqual(compacted.detail.session.phaseSummary?.confirmedFacts, []);

  // Non-native fallback (demo engine) saves phaseSummary without failing
  const demoSession = service.createSession({
    prompt: '演示会话',
    workspaceId: ws.id,
    mode: 'solo',
    origin: 'personal',
    authority: 'personal',
    provider: 'demo',
    modelId: 'local-demo-v1',
    engine: 'builtin-demo',
  });
  await waitForStatus(service, demoSession.session.id, ['done', 'pending_approval']);
  const fallback = await service.compactSession(demoSession.session.id);
  assert.equal(fallback.nativeCompacted, false);
  assert.ok(fallback.detail.session.phaseSummary);
});

test('Pi native reads require successful completion and continuation refreshes unverified notes', async t => {
  const data = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'airoom-notes-'));
  const project = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'airoom-pi-'));
  const gateway = await providerFixture('openai', [
    { tool: 'read', input: { path: 'missing.md' } },
    { tool: 'read', input: { path: 'note.md' } },
    { text: '推测版本为 A。' }, { text: '修正为版本 B。' }, { text: '完成' },
  ]);
  const service = new AiRoomService({ dataDir: data.path, useKeychain: false });
  t.after(async () => { await service.close(); await gateway.close(); data.remove(); project.remove(); });
  fs.writeFileSync(path.join(project.path, 'note.md'), 'test');
  service.configureProvider({ provider: 'openai', engine: 'pi', baseUrl: gateway.baseUrl,
    apiKey: 'synthetic-r01-key', modelId: testModels.openai });
  const workspaceId = service.registerWorkspace(project.path).id;
  const { id } = service.createSession({ workspaceId, prompt: '核对版本', engine: 'pi' }).session;
  await waitForStatus(service, id, ['done']);
  const snapshot = service.savePhaseSummary(id).session.phaseSummary!;
  assert.deepEqual(snapshot.readFiles, ['note.md']);
  assert.deepEqual(snapshot.confirmedFacts, []);
  assert.deepEqual(snapshot.modelNotes, ['推测版本为 A。']);
  service.sendChatMessage({ sessionId: id, content: '更新结论' });
  await waitForStatus(service, id, ['done']);
  service.continueSession(id);
  const result = await waitForStatus(service, id, ['done']);
  const prompt = result.messages.filter(m => m.role === 'user').at(-1)!.content;
  assert.match(prompt, /未经核实[\s\S]*版本 B/);
  assert.doesNotMatch(prompt, /版本为 A/);
  service.moveSession(id, { workspaceId: null });
  assert.deepEqual(service.savePhaseSummary(id).session.phaseSummary?.readFiles, []);
});

test('Pi compaction after restart preserves Chat Completions and cannot fall back to another service', async t => {
  const data = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'airoom-chat-'));
  const urls: string[] = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* consume the test request */ }
    urls.push(req.url!);
    if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const choice of [{ delta: { role: 'assistant', content: 'ok' }, finish_reason: null },
      { delta: {}, finish_reason: 'stop' }]) {
      const chunk = { id: 'chat', object: 'chat.completion.chunk', created: 1700000000, model: 'local-test',
        choices: [{ index: 0, ...choice }], usage: { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20 } };
      res.write('data: ' + JSON.stringify(chunk) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const other = await providerFixture('openai', [{ text: 'must not be called' }]);
  const start = () => new AiRoomService({ dataDir: data.path, useKeychain: false });
  let service = start();
  t.after(async () => {
    await service.close(); server.close(); server.closeAllConnections(); await other.close(); data.remove();
  });
  service.configureProvider({ provider: 'openai', modelId: 'local-test', apiKey: 'synthetic-r01-key',
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1', engine: 'pi', serviceId: 'chat', generation: { apiFormat: 'chat' } });
  const { id } = service.createSession({ engine: 'pi', prompt: 'first turn' }).session;
  await waitForStatus(service, id, ['done']);
  service.sendChatMessage({ sessionId: id, content: 'repeat '.repeat(15500) });
  await waitForStatus(service, id, ['done']);
  service.configureProvider({ provider: 'openai', modelId: testModels.openai, engine: 'pi',
    baseUrl: other.baseUrl, apiKey: 'synthetic-r01-key', serviceId: 'other' });
  await service.close();
  service = start();
  const result = await service.compactSession(id);
  assert.equal(result.nativeCompacted, true);
  assert.deepEqual(urls, Array(3).fill('/v1/chat/completions'));
  assert.equal(result.detail.session.contextUsedTokens, undefined);
  assert.ok(result.detail.session.lastCompaction);
  service.removeModelService('chat');
  await assert.rejects(service.compactSession(id), /连接已移除/);
  assert.equal(other.bodies.length, 0);
});
