import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { AiRoomService } from '@ai-room/runtime';
import type { AgentEvent, AgentRunner, RunHandle, StartOptions } from '@ai-room/contracts';

function mkTempDir(p: string): string { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }

// A fake runner that records the StartOptions + prompt attachments, then answers with a done turn.
class CapturingRunner implements AgentRunner {
  readonly kind = 'acp:custom' as const;
  readonly prompts: Array<{ text: string; attachments?: readonly any[] }> = [];
  capabilities() { return { resume: false, cancel: true, streamingToolOutput: false, nativeHarnessTools: true, reportsContext: false }; }
  async start(_opts: StartOptions): Promise<RunHandle> {
    return {
      engineSessionRef: () => undefined,
      cancel: async () => {},
      dispose: async () => {},
      prompt: async (input) => {
        this.prompts.push({ text: input.text, attachments: input.attachments });
        _opts.emit({ type: 'text.delta', text: 'ok' });
        _opts.emit({ type: 'text.done', text: 'ok' });
        _opts.emit({ type: 'done', stopReason: 'end_turn' });
      },
    };
  }
}

test('sendChatMessage attachments reach the runner prompt (and are persisted on the user_message event)', async t => {
  const dataDir = mkTempDir('airoom-att-data-');
  const wsDir = mkTempDir('airoom-att-ws-');
  const fake = new CapturingRunner();
  const service = new AiRoomService({ dataDir, useKeychain: false, runnerFactories: { 'acp:custom': () => fake as any } });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: 'hi', workspaceId: ws.id, mode: 'solo', leadRoleId: 'luma', provider: 'openai', modelId: 'fake-model', engine: 'acp:custom' } as any);
  const sid = created.session.id;
  // wait first run idle
  for (let i=0;i<100 && fake.prompts.length<1;i++) await wait(15);
  const attachment = { name: 'shot.png', mimeType: 'image/png', dataBase64: 'AAAA' };
  service.sendChatMessage({ sessionId: sid, content: 'look at this', attachments: [attachment] });
  for (let i=0;i<200 && fake.prompts.length<2;i++) await wait(15);
  const last = fake.prompts.at(-1)!;
  assert.equal(last.text.includes('look at this'), true);
  assert.ok(Array.isArray(last.attachments) && last.attachments!.some(a => a?.name === 'shot.png'), 'runner received the attachment');
  // persisted on the user_message event
  const ev = service.storage.listEvents(sid).find(e => e.eventType === 'user_message' && (e.payload as any)?.attachments);
  assert.ok(ev, 'user_message event stores attachments');
});

test('session.configure switches only this session\'s model for subsequent turns', async t => {
  const dataDir = mkTempDir('airoom-cfg-data-');
  const wsDir = mkTempDir('airoom-cfg-ws-');
  const service = new AiRoomService({ dataDir, useKeychain: false, demoStepDelayMs: 1 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: 'p', workspaceId: ws.id, mode: 'solo', leadRoleId: 'luma', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  const sid = created.session.id;
  // wait for the initial auto-run to finish before reconfiguring
  for (let i=0;i<200;i++){ const st=service.getSessionDetail(sid)!.session.status; if(!['running','cancelling'].includes(st)) break; await wait(15); }
  const detail = service.configureSession(sid, { provider: 'openai', modelId: 'auto/claude-sonnet-5-5', engine: 'builtin-vercel' } as any);
  assert.equal(detail.session.modelId, 'auto/claude-sonnet-5-5');
  assert.equal(detail.session.provider, 'openai');
  assert.equal(detail.session.engine, 'builtin-vercel');
  // independent: another session keeps its own model
  const other = service.createSession({ prompt: 'q', workspaceId: ws.id, mode: 'solo', leadRoleId: 'luma', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  assert.equal(service.getSessionDetail(other.session.id)!.session.modelId, 'demo');
});
