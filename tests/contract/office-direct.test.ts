import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempDisposableSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import type { AgentRunner } from '@ai-room/contracts';
import { AiRoomService } from '@ai-room/runtime';
const report = (summary: string, openIssues: string[] = []) => JSON.stringify({ status: 'done', summary, openIssues, artifacts: [], checks: [] });
async function eventually(check: () => boolean) {
  for (let n = 0; n < 300; n++) {
    await wait(10);
    if (check())
      return;
  }
  assert.fail('Timed out waiting for a runtime transition');
}
function setup(t: TestContext, outputs: string[], options: {
  native?: boolean;
  hold?: boolean;
} = {}) {
  const root = mkdtempDisposableSync(join(tmpdir(), 'air-desk-direct-'));
  const dataDir = join(root.path, 'db');
  const requests: string[] = [], steers: string[] = [];
  const gate = Promise.withResolvers<void>();
  const runner: AgentRunner = {
    kind: 'acp:codex',
    capabilities: () => ({ resume: false, cancel: true, streamingToolOutput: false, nativeHarnessTools: false, reportsContext: false }),
    async start(opts) {
      return {
        async prompt({ text }) {
          const n = requests.push(text) - 1;
          if (options.hold && n === 0)
            await gate.promise;
          opts.emit({ type: 'text.delta', text: outputs[n] || 'ok' });
          opts.emit({ type: 'done', stopReason: 'end_turn' });
        },
        ...(options.native ? { async steer(text: string) { steers.push(text); } } : {}),
        async cancel() { gate.resolve(); }, async dispose() { }, engineSessionRef: () => undefined
      };
    }
  };
  const s = new AiRoomService({ dataDir, useKeychain: false, runnerFactories: { 'acp:codex': () => runner } });
  t.after(async () => { gate.resolve(); await s.close(); root.remove(); });
  s.setDefaultEngine('acp:codex');
  const idle = () => eventually(() => s.activeRunCount === 0);
  const makeTeam = () => {
    const d = s.createSession({ prompt: '完成分工', origin: 'office', mode: 'auto', usePersonalWorkspace: true });
    s.approveAutoPlan({ sessionId: d.session.id, budgetCalls: 2, subtasks: d.subtasks.map((step, i) => ({
        id: step.id, jobTitle: i ? '编剧' : '资料员', title: i ? '改写为剧本' : '准备事实表', roleId: i ? 'deepseek' : 'codex'
      })) });
    return d;
  };
  return { s, dataDir, requests, steers, gate, idle, makeTeam };
}
test('personal workspace is opt-in, reusable and refuses a symlink target', async (t) => {
  const { s, dataDir, idle } = setup(t, ['ok', 'ok']);
  const solo = s.createSession({ origin: 'personal', prompt: 'start', initialPermission: 'ask', usePersonalWorkspace: true });
  assert.equal(solo.workspace?.realPath, realpathSync(join(dataDir, 'Personal')));
  assert.equal(solo.session.permission, 'ask');
  assert.equal(solo.session.authority, 'personal');
  assert.equal(s.personalWorkspace().id, solo.session.workspaceId);
  await idle();
  const original = s.createSession({ origin: 'personal', prompt: 'unbound' });
  assert.equal(original.session.workspaceId, null);
  await idle();
  const other = setup(t, []);
  symlinkSync(dataDir, join(other.dataDir, 'Personal'));
  assert.throws(() => other.s.personalWorkspace(), /路径异常/);
});
test('the Harness forwards live instructions once to the intended worker and holds a different job until handoff', async (t) => {
  const { s, makeTeam, requests, steers, gate, idle } = setup(t, [report('资料'), report('剧本')], { hold: true, native: true });
  const { session, subtasks: [a, b] } = makeTeam();
  await eventually(() => requests.length === 1);
  const run = s.getSessionDetail(session.id)!.runs[0];
  await assert.rejects(s.directMessage(session.id, a.id, '错轮', 'stale'), /轮次/);
  await assert.rejects(s.directMessage(session.id, b.id, '错人', run.id), /工位/);
  assert.equal((await s.directMessage(session.id, b.id, 'NEXT_ONLY')).delivery, 'pending');
  assert.equal((await s.directMessage(session.id, a.id, 'NOW_ONLY', run.id)).delivery, 'steered');
  assert.deepEqual(steers, ['NOW_ONLY']);
  gate.resolve();
  await idle();
  const d = s.getSessionDetail(session.id)!;
  assert.equal(d.session.status, 'waiting');
  assert.equal(d.subtasks[0].jobTitle, '资料员');
  assert.match(requests[0], /资料员/);
  assert.doesNotMatch(requests[0], /NEXT_ONLY/);
  s.acceptHandoff(d.handoffs[0].id);
  await idle();
  assert.equal(requests.length, 2);
  assert.match(requests[1], /编剧/);
  assert.match(requests[1], /NEXT_ONLY/);
  assert.equal(s.getSessionDetail(session.id)!.session.status, 'done');
});
test('a non-steerable engine uses one follow-up run on the same desk and retains the downstream slot', async (t) => {
  const { s, makeTeam, requests, gate, idle } = setup(t, [report('初版'), report('修订'), report('交付')], { hold: true });
  const { session, subtasks: [a] } = makeTeam();
  await eventually(() => requests.length === 1);
  assert.equal((await s.directMessage(session.id, a.id, 'EXTRA')).delivery, 'queued');
  gate.resolve();
  await idle();
  const d = s.getSessionDetail(session.id)!;
  assert.equal(d.session.status, 'waiting');
  assert.deepEqual(d.runs.map(r => r.subtaskId), [a.id, a.id]);
  assert.match(requests[1], /EXTRA/);
  s.acceptHandoff(d.handoffs[0].id);
  await idle();
  assert.equal(s.getSessionDetail(session.id)!.session.status, 'done');
});
test('a completed lead reply cannot hide an unresolved text delivery or approve it automatically', async (t) => {
  const { s, makeTeam, requests, idle } = setup(t, [report('文字分析', ['实机验证']), '主控答复', report('完成')]);
  const { session } = makeTeam();
  await idle();
  const d = s.getSessionDetail(session.id)!;
  assert.equal(d.session.status, 'needs_check');
  s.sendChatMessage({ sessionId: session.id, content: '追问主控' });
  await idle();
  const seen = s.getSessionDetail(session.id)!;
  assert.equal(seen.session.status, 'needs_check');
  assert.equal(s.getProjectBoard().sessions[0].status, 'needs_check');
  assert.equal(s.syncSession(session.id, s.storage.cursor(session.id))?.session.status, 'needs_check');
  assert.throws(() => s.acceptDeskResult(session.id, seen.runs[0].id));
  s.acceptDeskResult(session.id, d.runs[0].id);
  const pending = s.getSessionDetail(session.id)!;
  assert.deepEqual(pending.handoffs[0].openQuestions, ['实机验证']);
  assert.equal(requests.length, 2);
  assert.throws(() => s.acceptDeskResult(session.id, d.runs[0].id));
  s.acceptHandoff(pending.handoffs[0].id);
  await idle();
  assert.equal(s.getSessionDetail(session.id)!.session.status, 'done');
});
test('a blocked outcome does not qualify for follow-up acknowledgment', async (t) => {
  const { s, makeTeam, idle } = setup(t, [JSON.stringify({ status: 'blocked', summary: '无权限', openIssues: ['实机验证'], artifacts: [] })]);
  const { session } = makeTeam();
  await idle();
  const d = s.getSessionDetail(session.id)!;
  assert.throws(() => s.acceptDeskResult(session.id, d.runs[0].id));
  assert.equal(d.handoffs.length, 0);
});
test('solo follow-ups queue once on engines without live steering and reject an expired turn', async (t) => {
  const { s, requests, gate, idle } = setup(t, ['one', 'two'], { hold: true });
  const { session } = s.createSession({ origin: 'personal', prompt: 'FIRST', usePersonalWorkspace: true });
  await eventually(() => requests.length === 1);
  const runId = s.getSessionDetail(session.id)!.runs[0].id;
  assert.equal((await s.directMessage(session.id, undefined, 'AFTER', runId)).delivery, 'queued');
  gate.resolve();
  await eventually(() => requests.length === 2);
  await idle();
  assert.match(requests[1], /AFTER/);
  await assert.rejects(s.directMessage(session.id, undefined, 'STALE', runId), /轮次/);
  assert.equal(s.getSessionDetail(session.id)!.session.status, 'done');
});
test('a returned first desk keeps enough calls for the second desk', async (t) => {
  const { s, makeTeam, requests, idle } = setup(t, [report('分析', ['待复查']), report('已修订'), report('完成')]);
  const { session, subtasks: [a] } = makeTeam();
  await idle();
  assert.equal((await s.directMessage(session.id, a.id, 'NEED_FIX')).delivery, 'sent');
  await idle();
  assert.match(requests[1], /NEED_FIX/);
  const d = s.getSessionDetail(session.id)!;
  assert.equal(d.session.status, 'waiting');
  s.acceptHandoff(d.handoffs.find(h => h.status === 'pending')!.id);
  await idle();
  assert.equal(s.getSessionDetail(session.id)!.session.status, 'done');
  assert.equal(requests.length, 3);
});

test('the next worker sees only the reviewed queue and edits cannot race a handoff', async t => {
  const { s, makeTeam, requests, idle } = setup(t, [report('一'), report('二')]);
  const { session, subtasks: [, worker] } = makeTeam();
  await idle();
  await s.directMessage(session.id, worker.id, 'A pending note');
  const first = s.pendingDirectives(session.id, worker.id);
  await s.directMessage(session.id, worker.id, 'Another draft');
  assert.throws(() => s.replacePendingDirectives(session.id, worker.id, first.revision, 'stale'), /变化/);
  assert.throws(() => s.pendingDirectives('not-the-owner', worker.id), /不可编辑/);
  const second = s.pendingDirectives(session.id, worker.id);
  s.replacePendingDirectives(session.id, worker.id, second.revision, 'Only reviewed instructions');
  s.acceptHandoff(s.getSessionDetail(session.id)!.handoffs[0].id);
  await idle();
  assert.match(requests[1], /Only reviewed instructions/);
  assert.doesNotMatch(requests[1], /A pending note|Another draft/);
  assert.throws(() => s.replacePendingDirectives(session.id, worker.id, second.revision, ''), /不可编辑/);
});
