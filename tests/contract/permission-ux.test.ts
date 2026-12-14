import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { AiRoomService, inspectFullAuto } from '@ai-room/runtime';
import type { WorkspaceRecord } from '@ai-room/contracts';

function mkTempDir(p: string): string { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); }
const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
function fakeWorkspace(realPath: string): WorkspaceRecord {
  return { id: 'ws', displayName: 'ws', realPath, fsIdentity: 'x', platform: 'darwin', defaultPolicy: 'readonly_propose', isSample: false, createdAt: 'x' };
}

test('inspectFullAuto: none / plain-dir / git-repo(main) / git-worktree', () => {
  // none (no workspace)
  assert.equal(inspectFullAuto(null).allowed, false);
  assert.equal(inspectFullAuto(null).kind, 'none');
  // plain dir
  const plain = mkTempDir('fu-plain-');
  const p = inspectFullAuto(fakeWorkspace(plain));
  assert.equal(p.allowed, false); assert.equal(p.kind, 'plain-dir'); assert.ok(p.reason.length > 0);
  // normal git repo (main working copy, git-dir == common-dir)
  const repo = mkTempDir('fu-repo-');
  git(repo, ['init', '-q']); git(repo, ['config', 'user.email', 'a@b.c']); git(repo, ['config', 'user.name', 'a']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'init']);
  const r = inspectFullAuto(fakeWorkspace(repo));
  assert.equal(r.allowed, false); assert.equal(r.kind, 'git-repo'); assert.match(r.reason, /worktree/);
  // real linked worktree -> allowed
  const wt = path.join(mkTempDir('fu-wt-'), 'wt');
  git(repo, ['worktree', 'add', '-q', wt]);
  const w = inspectFullAuto(fakeWorkspace(wt));
  assert.equal(w.allowed, true); assert.equal(w.kind, 'git-worktree');
  fs.rmSync(plain, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
});

test('getPermissionInfo flags full-auto ineligible for a plain-dir workspace; setSessionPermission refuses with friendly text', async t => {
  const dataDir = mkTempDir('pu-data-'); const wsDir = mkTempDir('pu-ws-');
  const service = new AiRoomService({ dataDir, useKeychain: false, demoStepDelayMs: 1 });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(wsDir, { recursive: true, force: true }); });
  const ws = service.registerWorkspace(wsDir);
  const created = service.createSession({ prompt: 'p', workspaceId: ws.id, mode: 'solo', leadRoleId: 'luma', provider: 'demo', modelId: 'demo', engine: 'builtin-demo' });
  const sid = created.session.id;
  const info = service.getPermissionInfo(sid);
  assert.equal(info.fullAuto.allowed, false);
  assert.equal(info.fullAuto.kind, 'plain-dir');
  // RPC-direct attempt still refuses, with a user-readable message (no raw worktree jargon-only error).
  assert.throws(() => service.setSessionPermission(sid, 'full-auto'), (e: any) => /Git worktree|worktree|独立/.test(String(e.message)));
});

test('a fresh default session uses builtin-pi (engine resolution)', async t => {
  const dataDir = mkTempDir('eng-data-');
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  assert.equal(service.getDefaultEngine(), 'builtin-pi');
  // configure a provider WITHOUT defaultEngine -> still pi
  service.configureProvider({ provider: 'openai', modelId: 'x', apiKey: 'k', baseUrl: 'http://127.0.0.1:3425/v1' });
  assert.equal(service.getDefaultEngine(), 'builtin-pi');
  const created = service.createSession({ prompt: 'hi', mode: 'solo', provider: 'openai', modelId: 'x' } as any);
  assert.equal(created.session.engine, 'builtin-pi');
});
