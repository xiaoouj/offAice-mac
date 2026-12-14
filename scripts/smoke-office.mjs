// Run a real Electron window against an isolated Runtime, local test model and disposable projects.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { startDaemon } from '@ai-room/runtime';
import { providerFixture } from '../tests/contract/provider-fixture.ts';
const electron = createRequire(new URL('../apps/desktop/main.mjs', import.meta.url))('electron');
const root = mkdtempDisposableSync(join(tmpdir(), 'airoom-office-test-'));
const dataDir = join(root.path, 'data');
const done = (summary, openIssues = []) => ({ text: JSON.stringify({ status: 'done', summary, openIssues, checks: [], artifacts: [] }) });
const first = 'auto/deepseek-v4.1-flash', second = 'auto/claude-sonnet-5-5';
const gateway = await providerFixture('openai', [
  done('已交付文字分析', ['待实机验证']), { text: '主控已答复' },
  { tool: 'propose_file_change', input: { path: 'hello.txt', content: 'HELLO_WORK' } }, { text: '已提交文件' },
  done('已接手'), done('已整理材料'), done('简报已完成')
], [first, second]);
const daemon = await startDaemon({
  dataDir, studioDir: join(process.cwd(), 'apps/studio'), assetsDir: join(process.cwd(), 'apps/studio/assets'),
  httpPort: 0, useKeychain: false
});
const s = daemon.service;
async function idle() {
  for (let i = 0; i < 300; i++) {
    await wait(20);
    if (!s.activeRunCount)
      return;
  }
  throw new Error('Timed out waiting for fixture');
}
try {
  for (const [serviceId, modelId] of [['first', first], ['second', second]]) {
    s.configureProvider({ provider: 'openai', serviceId, serviceName: serviceId, modelId,
      baseUrl: gateway.baseUrl, engine: 'builtin-vercel', activate: serviceId === 'first', apiKey: 'synthetic-r01-key' });
  }
  const { session, subtasks } = s.createSession({ prompt: '检查交接', mode: 'auto', origin: 'office', usePersonalWorkspace: true });
  s.approveAutoPlan({ sessionId: session.id, budgetCalls: 2, subtasks: subtasks.map((t, i) => ({
      id: t.id, roleId: i ? 'deepseek' : 'opus', modelId: i ? first : second, serviceId: i ? 'first' : 'second'
    })) });
  await idle();
  s.sendChatMessage({ sessionId: session.id, content: '主控有什么建议？' });
  await idle();
  const child = spawn(electron, [join(process.cwd(), 'scripts/smoke-office.cjs'), daemon.httpUrl, session.id,
    '--user-data-dir=' + join(root.path, 'profile')], { stdio: 'inherit', timeout: 80000 });
  const exit = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  assert.equal(exit, 0);
  const detail = s.getSessionDetail(session.id);
  assert.equal(detail.session.status, 'done');
  assert.deepEqual(detail.handoffs[0].openQuestions, ['待实机验证']);
  assert.equal(detail.handoffs[0].status, 'accepted');
  assert.equal(readFileSync(join(dataDir, 'Personal', 'hello.txt'), 'utf8'), 'HELLO_WORK');
  assert.deepEqual(gateway.errors, []);
  assert.equal(gateway.bodies.length, 7);
  assert.deepEqual(gateway.bodies.map(b => JSON.stringify(b).includes('REVIEW_ONLY')), [false, false, false, false, true, false, false]);
  assert.match(JSON.stringify(gateway.bodies[5]), /研究顾问/);
  assert.match(JSON.stringify(gateway.bodies[6]), /策展编辑/);
  assert.equal(gateway.bodies[6].model, second);
  console.log('Verified workspace write, independent jobs, targeted message, handoff and selected model.');
}
finally {
  await daemon.close();
  await gateway.close();
  root.remove();
}
