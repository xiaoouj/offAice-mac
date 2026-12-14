import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AiRoomStorage } from '@ai-room/storage';

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Build a legacy (pre-rename) database: tasks = conversation, task_id FKs, user_version=0. */
function seedLegacyDb(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY, display_name TEXT NOT NULL, real_path TEXT NOT NULL,
      fs_identity TEXT NOT NULL UNIQUE, platform TEXT NOT NULL,
      default_policy TEXT NOT NULL DEFAULT 'readonly_propose',
      is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
      title TEXT NOT NULL, prompt TEXT NOT NULL, mode TEXT NOT NULL, source TEXT NOT NULL,
      origin TEXT NOT NULL, lead_role_id TEXT NOT NULL, engine TEXT NOT NULL,
      provider TEXT NOT NULL, model_id TEXT NOT NULL, status TEXT NOT NULL,
      budget_calls INTEGER NOT NULL DEFAULT 2, spent_calls INTEGER NOT NULL DEFAULT 0,
      output_text TEXT NOT NULL DEFAULT '', notes_json TEXT NOT NULL DEFAULT '[]',
      evidence_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE subtasks (
      id TEXT PRIMARY KEY, parent_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      title TEXT NOT NULL, role_id TEXT NOT NULL, engine TEXT NOT NULL, provider TEXT NOT NULL,
      model_id TEXT NOT NULL, read_scope_json TEXT NOT NULL DEFAULT '[]',
      depends_on_subtask_id TEXT, retry_count INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
      output_text TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE runs (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      subtask_id TEXT, idempotency_key TEXT NOT NULL UNIQUE, role_id TEXT NOT NULL,
      engine TEXT NOT NULL, provider TEXT NOT NULL, model_id TEXT NOT NULL,
      granted_tools_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL, ended_at TEXT
    );
    CREATE TABLE handoffs (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      from_subtask_id TEXT NOT NULL, to_subtask_id TEXT NOT NULL, from_role_id TEXT NOT NULL,
      to_role_id TEXT NOT NULL, goal TEXT NOT NULL, artifact_summary TEXT NOT NULL,
      evidence_versions_json TEXT NOT NULL DEFAULT '{}', open_questions_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE changesets (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      role_id TEXT NOT NULL, relative_path TEXT NOT NULL, base_hash TEXT NOT NULL,
      before_content TEXT NOT NULL, proposed_content TEXT NOT NULL, unified_diff TEXT NOT NULL,
      status TEXT NOT NULL, applied_hash TEXT, receipt_json TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      run_id TEXT, subtask_id TEXT, actor TEXT NOT NULL, event_type TEXT NOT NULL,
      message TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      run_id TEXT, role TEXT NOT NULL, actor TEXT NOT NULL, content TEXT NOT NULL,
      engine TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE command_approvals (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      role_id TEXT NOT NULL, command TEXT NOT NULL, cwd_relative TEXT NOT NULL DEFAULT '.',
      reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, exit_code INTEGER,
      output_preview TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  const now = new Date().toISOString();
  db.prepare('INSERT INTO workspaces (id,display_name,real_path,fs_identity,platform,default_policy,is_sample,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('ws1', 'WS', '/tmp/ws', 'fsid1', 'darwin', 'readonly_propose', 0, now);
  db.prepare(`INSERT INTO tasks (id,workspace_id,title,prompt,mode,source,origin,lead_role_id,engine,provider,model_id,status,budget_calls,spent_calls,output_text,notes_json,evidence_json,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('t1', 'ws1', 'legacy task', 'hi', 'solo', 'desktop', 'personal', 'luma', 'builtin-demo', 'demo', 'demo', 'done', 2, 1, 'ok', '[]', '{}', now, now);
  db.prepare(`INSERT INTO subtasks (id,parent_task_id,title,role_id,engine,provider,model_id,read_scope_json,depends_on_subtask_id,retry_count,status,output_text,created_at,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('st1', 't1', 'sub', 'iris', 'builtin-demo', 'demo', 'demo', '[]', null, 0, 'done', 'sub ok', now, now);
  db.prepare(`INSERT INTO runs (id,task_id,subtask_id,idempotency_key,role_id,engine,provider,model_id,granted_tools_json,status,input_tokens,output_tokens,started_at,ended_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('r1', 't1', 'st1', 'idem1', 'luma', 'builtin-demo', 'demo', 'demo', '[]', 'done', 1, 2, now, now);
  db.prepare(`INSERT INTO events (task_id,run_id,subtask_id,actor,event_type,message,payload_json,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run('t1', 'r1', null, 'luma', 'x', 'msg', '{}', now);
  db.prepare(`INSERT INTO messages (id,task_id,run_id,role,actor,content,engine,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run('m1', 't1', 'r1', 'user', 'luma', 'hello', 'builtin-demo', now);
  db.exec('PRAGMA user_version = 0');
  db.close();
}

function tableNames(dbPath: string): Set<string> {
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>;
  db.close();
  return new Set(rows.map(r => r.name));
}

function columnsOf(dbPath: string, table: string): Set<string> {
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  db.close();
  return new Set(rows.map(r => r.name));
}

function userVersion(dbPath: string): number {
  const db = new DatabaseSync(dbPath);
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.close();
  return Number(row.user_version);
}

test('task->session migration: legacy DB upgraded, data preserved, FK intact, idempotent', () => {
  const dir = mkTempDir('airoom-migrate-');
  const dbPath = path.join(dir, 'ai-room.sqlite');
  seedLegacyDb(dbPath);

  // Sanity: legacy DB has tasks, no sessions.
  assert.ok(tableNames(dbPath).has('tasks'), 'legacy DB should have tasks');
  assert.ok(!tableNames(dbPath).has('sessions'), 'legacy DB should not have sessions');

  // Open through AiRoomStorage -> triggers migration.
  const storage = new AiRoomStorage(dir);
  storage.close();

  const tables = tableNames(dbPath);
  assert.ok(tables.has('sessions'), 'sessions table should exist after migration');
  assert.ok(tables.has('checkpoint_writes'), 'legacy database gains the checkpoint journal');
  assert.ok(!tables.has('tasks'), 'tasks table should be gone after rename');

  // 7 foreign-key tables now carry session_id (subtasks: parent_session_id).
  for (const t of ['runs', 'handoffs', 'changesets', 'events', 'messages', 'command_approvals']) {
    const cols = columnsOf(dbPath, t);
    assert.ok(cols.has('session_id'), `${t} should have session_id`);
    assert.ok(!cols.has('task_id'), `${t} should no longer have task_id`);
  }
  const subCols = columnsOf(dbPath, 'subtasks');
  assert.ok(subCols.has('parent_session_id'), 'subtasks should have parent_session_id');
  assert.ok(!subCols.has('parent_task_id'), 'subtasks should no longer have parent_task_id');

  // sessions gained the new Session columns.
  const sesCols = columnsOf(dbPath, 'sessions');
  for (const c of ['kind', 'engine_session_ref', 'cwd', 'permission', 'session_allowlist_json', 'room_id', 'task_id', 'usage_json']) {
    assert.ok(sesCols.has(c), `sessions should have column ${c}`);
  }

  // user_version bumped to 1, and no FK violations.
  assert.equal(userVersion(dbPath), 1);
  {
    const db = new DatabaseSync(dbPath);
    const violations = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
    assert.equal(violations.length, 0, 'no foreign_key_check violations');
    // Data preserved.
    const cnt = (db.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c;
    assert.equal(Number(cnt), 1, 'one session row preserved');
    const run = db.prepare('SELECT session_id FROM runs WHERE id = ?').get('r1') as { session_id: string };
    assert.equal(run.session_id, 't1', 'run.session_id should reference migrated session');
    const sub = db.prepare('SELECT parent_session_id FROM subtasks WHERE id = ?').get('st1') as { parent_session_id: string };
    assert.equal(sub.parent_session_id, 't1');
    db.close();
  }

  // Idempotent: reopening must not throw and must leave schema/version unchanged.
  const storage2 = new AiRoomStorage(dir);
  const list = storage2.listSessions();
  assert.equal(list.length, 1, 'listSessions returns the migrated row');
  assert.equal(list[0]!.id, 't1');
  storage2.close();
  assert.equal(userVersion(dbPath), 1, 'user_version stays 1 after re-open');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('fresh database creates the session schema directly (no legacy tables)', () => {
  const dir = mkTempDir('airoom-fresh-');
  const dbPath = path.join(dir, 'ai-room.sqlite');
  const storage = new AiRoomStorage(dir);
  storage.close();

  const tables = tableNames(dbPath);
  assert.ok(tables.has('sessions'), 'fresh DB has sessions');
  assert.ok(tables.has('checkpoint_writes'), 'fresh database has the checkpoint journal');
  assert.ok(!tables.has('tasks'), 'fresh DB has no legacy tasks table');
  assert.equal(userVersion(dbPath), 1);
  const sesCols = columnsOf(dbPath, 'sessions');
  for (const c of ['kind', 'engine_session_ref', 'cwd', 'permission', 'session_allowlist_json']) {
    assert.ok(sesCols.has(c), `fresh sessions should have column ${c}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
