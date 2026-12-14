import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempDisposableSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { sha256 } from '@ai-room/broker';
import type { ChangeSetRecord, CheckpointSummary, SessionDetailSnapshot } from '@ai-room/contracts';
import { LocalIpcClient, startDaemon } from '@ai-room/runtime';
import { providerFixture, testModels } from './provider-fixture.ts';
import type { FixtureReply } from './provider-fixture.ts';

async function setup(t: TestContext, replies: readonly FixtureReply[], engine = 'builtin-pi') {
  const data = mkdtempDisposableSync(join(tmpdir(), 'airoom-checkpoint-data-'));
  const files = mkdtempDisposableSync(join(tmpdir(), 'airoom-checkpoint-work-'));
  const provider = await providerFixture('openai', replies);
  const start = () => startDaemon({ dataDir: data.path, useKeychain: false, enableHttp: false });
  let daemon = await start();
  t.after(async () => { await daemon.close(); await provider.close(); files.remove(); data.remove(); });
  const client = new LocalIpcClient(daemon.socketPath);
  await client.call('provider.configure', { provider: 'openai', defaultEngine: engine, modelId: testModels.openai,
    baseUrl: provider.baseUrl, apiKey: 'synthetic-r01-key' });
  const workspace = await client.call<{ id: string }>('workspace.register', { path: files.path });
  const read = (file: string) => readFileSync(join(files.path, file), 'utf8');
  const write = (file: string, text: string) => writeFileSync(join(files.path, file), text);
  const exists = (file: string) => existsSync(join(files.path, file));
  const snapshot = (sessionId: string) => client.call<SessionDetailSnapshot>('session.get', { sessionId });
  return { client, workspace, read, write, exists, snapshot, root: files.path, storage: () => daemon.service.storage,
    async create(prompt: string) {
      const detail = await client.call<SessionDetailSnapshot>('session.create', { prompt, workspaceId: workspace.id });
      return detail.session.id;
    },
    list: (sessionId: string) => client.call<CheckpointSummary[]>('checkpoint.list', { sessionId }),
    undo: (sessionId: string, checkpointId: string) => client.call<CheckpointSummary>('checkpoint.undo', { sessionId, checkpointId }),
    async restart() { await daemon.close(); daemon = await start(); },
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

async function until<T>(probe: () => Promise<T | undefined>): Promise<T> {
  for (let count = 0; count < 200; count++) {
    const result = await probe();
    if (result !== undefined) return result;
    await wait(15);
  }
  assert.fail('Timed out waiting for checkpoint fixture');
}

async function approve(fixture: Fixture, id: string, relativePath: string) {
  const change = await until(async () => (await fixture.snapshot(id)).changesets.find(item => item.status === 'pending' && item.relativePath === relativePath));
  const result = await fixture.client.call<ChangeSetRecord>('changeset.approve', { changeId: change.id });
  assert.equal(result.status, 'applied');
}

async function finish(fixture: Fixture, id: string) {
  return until(async () => {
    const detail = await fixture.snapshot(id);
    return ['done', 'pending_approval'].includes(detail.session.status) && detail.runs.every(run => run.status !== 'running') ? detail : undefined;
  });
}

const nativeWrite = (path: string, content: string): FixtureReply => ({ tool: 'write', input: { path, content } });

test('Pi writes and edits form per-run checkpoints, survive restart and undo in reverse order', { timeout: 12_000 }, async t => {
  const fx = await setup(t, [
    nativeWrite('existing.txt', 'one\n'), { text: 'first run' },
    { tool: 'edit', input: { path: 'existing.txt', edits: [{ oldText: 'one', newText: 'two' }] } },
    nativeWrite('new.txt', 'new file'), { text: 'second run' },
  ]);
  fx.write('existing.txt', 'original\n');
  const localPath = join(fx.root, 'existing.txt');
  if (process.platform !== 'win32') chmodSync(localPath, 0o640);
  const id = await fx.create('First run');
  assert.deepEqual(await fx.list(id), []);
  await approve(fx, id, 'existing.txt');
  await finish(fx, id);
  const first = (await fx.list(id))[0];
  assert.ok(first);
  assert.deepEqual(first.paths, ['existing.txt']);
  assert.equal(fx.read('existing.txt'), 'one\n');
  await fx.client.call('session.sendMessage', { sessionId: id, content: 'Second run' });
  await approve(fx, id, 'existing.txt');
  await approve(fx, id, 'new.txt');
  await finish(fx, id);
  assert.equal(fx.read('existing.txt'), 'two\n');
  assert.equal(fx.read('new.txt'), 'new file');
  await fx.restart();
  const checkpoints = await fx.list(id);
  assert.equal(checkpoints.length, 2);
  assert.equal(checkpoints[1].id, first.id);
  assert.deepEqual(checkpoints[0].paths, ['existing.txt', 'new.txt']);
  const remembered = await fx.snapshot(id);
  await assert.rejects(fx.undo(id, first.id), /最新检查点/);
  assert.equal((await fx.undo(id, checkpoints[0].id)).status, 'undone');
  assert.equal(fx.read('existing.txt'), 'one\n');
  assert.equal(fx.exists('new.txt'), false);
  await assert.rejects(fx.undo(id, checkpoints[0].id), /最新检查点/);
  await fx.undo(id, first.id);
  assert.equal(fx.read('existing.txt'), 'original\n');
  if (process.platform !== 'win32') assert.equal(statSync(localPath).mode & 0o777, 0o640);
  assert.deepEqual(await fx.list(id), []);
  const after = await fx.snapshot(id);
  assert.deepEqual(after.session, remembered.session);
  assert.deepEqual(after.runs, remembered.runs);
  assert.deepEqual(after.messages, remembered.messages);
});

test('late-applied ChangeSets share a checkpoint and conflict preflight leaves all files untouched', { timeout: 8_000 }, async t => {
  const tool = (path: string): FixtureReply => ({ tool: 'propose_file_change', input: { path, content: `changed ${path}` } });
  const fx = await setup(t, [tool('empty.txt'), tool('second.txt'), { text: 'proposed' }], 'builtin-vercel');
  fx.write('empty.txt', '');
  fx.write('second.txt', 'before');
  const id = await fx.create('Propose two files');
  await finish(fx, id);
  assert.deepEqual(await fx.list(id), []);
  await approve(fx, id, 'empty.txt');
  await approve(fx, id, 'second.txt');
  const [checkpoint] = await fx.list(id);
  assert.deepEqual(checkpoint.paths, ['empty.txt', 'second.txt']);
  fx.write('second.txt', 'external change');
  await assert.rejects(fx.undo(id, checkpoint.id), /second\.txt/);
  assert.equal(fx.read('empty.txt'), 'changed empty.txt');
  assert.equal(fx.read('second.txt'), 'external change');
  fx.write('second.txt', 'changed second.txt');
  await fx.undo(id, checkpoint.id);
  assert.equal(fx.exists('empty.txt'), true);
  assert.equal(fx.read('empty.txt'), '');
  assert.equal(fx.read('second.txt'), 'before');
});

test('auto-edit snapshots native writes and restart reconciles a pending journal entry', { timeout: 8_000 }, async t => {
  const fx = await setup(t, [{ text: 'ready' }, nativeWrite('a.txt', 'auto-edited'), { text: 'done' }]);
  fx.write('a.txt', 'before');
  const id = await fx.create('Start');
  await finish(fx, id);
  await fx.client.call('session.setPermission', { sessionId: id, permission: 'auto-edit' });
  await fx.client.call('session.sendMessage', { sessionId: id, content: 'Write' });
  const after = await finish(fx, id);
  assert.equal(fx.read('a.txt'), 'auto-edited');
  const [actual] = await fx.list(id);
  assert.ok(actual && actual.runId === after.runs[0].id);
  const mode = statSync(join(fx.root, 'a.txt')).mode & 0o777;
  fx.storage().checkpoints.begin({ session_id: id, run_id: 'interrupted-write', workspace_id: fx.workspace.id, relative_path: 'a.txt',
    before_content: Buffer.from('auto-edited'), before_mode: mode, after_hash: sha256('interrupted'), after_mode: mode });
  fx.write('a.txt', 'interrupted');
  await fx.restart();
  const [recovered] = await fx.list(id);
  assert.equal(recovered.status, 'ready');
  await fx.undo(id, recovered.id);
  assert.equal(fx.read('a.txt'), 'auto-edited');
  await fx.undo(id, actual.id);
  assert.equal(fx.read('a.txt'), 'before');
});


test('retention keeps 20 complete checkpoints and an interrupted undo resumes with the same ID', { timeout: 8_000 }, async t => {
  const fx = await setup(t, [{ text: 'no writes' }]);
  fx.write('file.txt', '0');
  const id = await fx.create('Initial conversation');
  await finish(fx, id);
  const mode = statSync(join(fx.root, 'file.txt')).mode & 0o777;
  const journal = fx.storage().checkpoints;
  for (let run = 1; run <= 21; run++) {
    const seq = journal.begin({ session_id: id, run_id: `run-${run}`, workspace_id: fx.workspace.id,
      relative_path: 'file.txt', before_content: Buffer.from(String(run - 1)), before_mode: mode,
      after_hash: sha256(String(run)), after_mode: mode });
    fx.write('file.txt', String(run));
    journal.finish(seq);
  }
  const secondSeq = journal.begin({ session_id: id, run_id: 'run-21', workspace_id: fx.workspace.id, relative_path: 'new.txt',
    before_content: null, before_mode: null, after_hash: sha256('new'), after_mode: mode });
  fx.write('new.txt', 'new');
  journal.finish(secondSeq);
  const checkpoints = await fx.list(id);
  assert.equal(checkpoints.length, 20);
  assert.equal(checkpoints.at(-1)?.runId, 'run-2');
  const latest = checkpoints[0];
  journal.beginUndo(id, latest.runId);
  fx.write('file.txt', '20');
  await fx.restart();
  assert.equal((await fx.list(id))[0].status, 'undoing');
  await fx.undo(id, latest.id);
  assert.equal(fx.read('file.txt'), '20');
  assert.equal(fx.exists('new.txt'), false);
  assert.equal((await fx.list(id))[0].runId, 'run-20');
});
