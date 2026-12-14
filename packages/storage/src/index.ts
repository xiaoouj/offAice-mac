import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CheckpointJournal } from './checkpoints.ts';
export type { CheckpointJournal, CheckpointWrite } from './checkpoints.ts';
import type {
  ChangeSetRecord,
  ChangeSetStatus,
  CollaborationMode,
  CommandApprovalRecord,
  CommandApprovalStatus,
  HandoffRecord,
  HandoffStatus,
  RuntimeProvider,
  PersistedEventRecord,
  PersistedMessageRecord,
  PersistedRunRecord,
  RoleId,
  EngineSelection,
  PermissionMode,
  SubtaskRecord,
  SubtaskStatus,
  SessionDetailSnapshot,
  SessionRecord,
  SessionSource,
  SessionStatus,
  ToolGrant,
  WorkspaceRecord,
} from '@ai-room/contracts';
import { redactString, redactUnknown, SecretStore } from './secrets.ts';

export { redactString, redactUnknown, SecretStore };

interface SqlRow {
  [key: string]: unknown;
}

const nowIso = () => new Date().toISOString();

export class AiRoomStorage {
  readonly #db: DatabaseSync;
  readonly #dbPath: string;
  readonly #secrets: SecretStore;
  readonly checkpoints: CheckpointJournal;

  constructor(dataDir: string, options: { useKeychain?: boolean } = {}) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.#dbPath = path.join(dataDir, 'ai-room.sqlite');
    this.#secrets = new SecretStore(dataDir, options);
    this.#db = new DatabaseSync(this.#dbPath);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
    this.#migrate();
    this.checkpoints = new CheckpointJournal(this.#db);
    this.checkpoints.migrate();
    this.#migrateDispatch();
  }

  get dbPath(): string {
    return this.#dbPath;
  }

  get secrets(): SecretStore {
    return this.#secrets;
  }

  close(): void {
    this.#db.close();
  }

  #migrate(): void {
    // Ensure SQLite supports the ALTER TABLE ... RENAME COLUMN / RENAME TO used by the
    // session->session migration (needs >= 3.25 for RENAME COLUMN). Fail loudly otherwise.
    const versionRow = this.#db.prepare('SELECT sqlite_version() AS v').get() as { v: string } | undefined;
    const sqliteVersion = String(versionRow?.v ?? '0.0.0');
    const [maj, min] = sqliteVersion.split('.').map(n => Number(n));
    if (maj < 3 || (maj === 3 && min < 25)) {
      throw new Error(`SQLite ${sqliteVersion} is too old; >= 3.25 required for task->session migration`);
    }

    const userVersion = Number(
      (this.#db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0,
    );

    if (userVersion >= 1) {
      // Already on the session schema. Only idempotent column top-ups remain.
      this.#ensureTrailingColumns();
      return;
    }

    const hasOldTasks = Boolean(
      this.#db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tasks'").get(),
    );

    if (hasOldTasks) {
      // Upgrade path: existing database with the legacy `tasks` (= conversation) schema.
      this.#upgradeToSessionSchema();
    } else {
      // Fresh database: create the session schema directly.
      this.#createSessionSchema();
    }

    this.#ensureTrailingColumns();
    this.#db.exec('PRAGMA user_version = 1');
  }

  #migrateDispatch(): void {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.#db.prepare('PRAGMA table_info(runs)').all().some(r=>r.name==='grant_id'))
        this.#db.exec('ALTER TABLE runs ADD COLUMN grant_id TEXT');
      this.#db.exec(`CREATE TABLE IF NOT EXISTS turn_grants (
        id TEXT PRIMARY KEY,run_id TEXT UNIQUE NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        workspace_id TEXT,unattended INTEGER NOT NULL,expires INTEGER NOT NULL,revoked INTEGER);
        CREATE TRIGGER IF NOT EXISTS revoke_finished AFTER UPDATE OF status ON runs WHEN NEW.status <> 'running'
          BEGIN UPDATE turn_grants SET revoked=unixepoch()*1000 WHERE run_id=NEW.id AND revoked IS NULL; END;
        CREATE TABLE IF NOT EXISTS room_posts (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, id TEXT UNIQUE NOT NULL,
          actor TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL, mentions TEXT NOT NULL, run_id TEXT,
          engine TEXT, created_at TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS posts_by_room ON room_posts(room,seq);
        CREATE TABLE IF NOT EXISTS plan_items (
          id TEXT PRIMARY KEY, brief_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, owner TEXT NOT NULL,
          title TEXT NOT NULL, criteria TEXT NOT NULL, state TEXT NOT NULL, session_id TEXT, task_id TEXT);
        CREATE INDEX IF NOT EXISTS plan_by_brief ON plan_items(brief_id);
        CREATE TABLE IF NOT EXISTS chat_log (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          message_id TEXT UNIQUE REFERENCES messages(id) ON DELETE CASCADE,event_seq INTEGER UNIQUE REFERENCES events(seq) ON DELETE CASCADE);
        CREATE INDEX IF NOT EXISTS chat_cursor ON chat_log(session_id,seq);
        CREATE TRIGGER IF NOT EXISTS chat_projection AFTER INSERT ON messages BEGIN
          INSERT INTO chat_log(session_id,message_id) VALUES(NEW.session_id,NEW.id); END;
        CREATE TRIGGER IF NOT EXISTS event_projection AFTER INSERT ON events WHEN (NEW.event_type NOT GLOB 'agent.*' OR NEW.event_type='agent.error') BEGIN
          INSERT INTO chat_log(session_id,event_seq) VALUES(NEW.session_id,NEW.seq); END;`);
      if (!this.#db.prepare('SELECT 1 FROM chat_log LIMIT 1').get())
        this.#db.exec(`INSERT INTO chat_log(session_id,message_id) SELECT session_id,id FROM messages ORDER BY rowid;
          INSERT INTO chat_log(session_id,event_seq) SELECT session_id,seq FROM events WHERE event_type NOT GLOB 'agent.*' OR event_type='agent.error' ORDER BY seq;`);
      const columns = this.#db.prepare('PRAGMA table_info(sessions)').all();
      if (!columns.some(row => row.name === 'dispatch_depends_on')) {
        this.#db.exec('ALTER TABLE sessions ADD COLUMN dispatch_depends_on TEXT');
      }
      if (!this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'daily_token_usage'").get()) {
        this.#db.exec(`CREATE TABLE daily_token_usage (day TEXT PRIMARY KEY, tokens INTEGER NOT NULL);
          INSERT INTO daily_token_usage(day, tokens)
          SELECT date(COALESCE(ended_at, started_at), 'localtime'), SUM(input_tokens + output_tokens)
          FROM runs WHERE input_tokens + output_tokens > 0 AND date(COALESCE(ended_at, started_at), 'localtime') IS NOT NULL
          GROUP BY date(COALESCE(ended_at, started_at), 'localtime')`);
      }
      this.#db.exec(`CREATE INDEX IF NOT EXISTS events_run_tools ON events(run_id,seq) WHERE event_type IN ('tool_call_start','tool_call_end','tool_call_denied');
      CREATE INDEX IF NOT EXISTS events_budget_stops ON events(session_id, run_id) WHERE event_type = 'budget_exceeded';
        CREATE INDEX IF NOT EXISTS sessions_dispatch_parent ON sessions(task_id) WHERE task_id IS NOT NULL;
        DROP INDEX IF EXISTS events_dispatch_result;
        CREATE UNIQUE INDEX IF NOT EXISTS events_dispatch_attempt ON events(session_id, json_extract(payload_json, '$.taskId'),
          COALESCE(json_extract(payload_json, '$.attempt'), 'initial'))
          WHERE event_type = 'dispatch_result'`);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Bring a legacy database (tasks = conversation) onto the session schema. */
  #upgradeToSessionSchema(): void {
    this.#db.exec('PRAGMA foreign_keys = OFF');
    try {
      const tx = this.#db.prepare('BEGIN');
      tx.run();
      try {
        // 1) tasks -> sessions (SQLite rewrites dependent FKs automatically).
        this.#db.exec('ALTER TABLE tasks RENAME TO sessions');
        // 2) Foreign-key columns on the 7 referencing tables.
        this.#db.exec('ALTER TABLE subtasks RENAME COLUMN parent_task_id TO parent_session_id');
        this.#db.exec('ALTER TABLE runs RENAME COLUMN task_id TO session_id');
        this.#db.exec('ALTER TABLE handoffs RENAME COLUMN task_id TO session_id');
        this.#db.exec('ALTER TABLE changesets RENAME COLUMN task_id TO session_id');
        this.#db.exec('ALTER TABLE events RENAME COLUMN task_id TO session_id');
        this.#db.exec('ALTER TABLE messages RENAME COLUMN task_id TO session_id');
        this.#db.exec('ALTER TABLE command_approvals RENAME COLUMN task_id TO session_id');
        this.#db.prepare('COMMIT').run();
      } catch (err) {
        this.#db.prepare('ROLLBACK').run();
        throw err;
      }
    } finally {
      this.#db.exec('PRAGMA foreign_keys = ON');
    }
    const violations = this.#db.prepare('PRAGMA foreign_key_check').all() as unknown[];
    if (violations.length > 0) {
      throw new Error(`task->session migration left ${violations.length} foreign-key violation(s)`);
    }
  }

  /** Create the session schema from scratch (fresh databases). */
  #createSessionSchema(): void {
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        real_path TEXT NOT NULL,
        fs_identity TEXT NOT NULL UNIQUE,
        platform TEXT NOT NULL,
        default_policy TEXT NOT NULL DEFAULT 'readonly_propose',
        is_sample INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        mode TEXT NOT NULL,
        source TEXT NOT NULL,
        origin TEXT NOT NULL,
        lead_role_id TEXT NOT NULL,
        engine TEXT NOT NULL,
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        status TEXT NOT NULL,
        budget_calls INTEGER NOT NULL DEFAULT 2,
        spent_calls INTEGER NOT NULL DEFAULT 0,
        output_text TEXT NOT NULL DEFAULT '',
        notes_json TEXT NOT NULL DEFAULT '[]',
        evidence_json TEXT NOT NULL DEFAULT '{}',
        pinned INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        deleted_at TEXT,
        kind TEXT NOT NULL DEFAULT 'chat',
        engine_session_ref TEXT,
        cwd TEXT,
        permission TEXT NOT NULL DEFAULT 'ask',
        session_allowlist_json TEXT NOT NULL DEFAULT '[]',
        room_id TEXT,
        task_id TEXT,
        usage_json TEXT NOT NULL DEFAULT '{"inputTokens":0,"outputTokens":0}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS subtasks (
        id TEXT PRIMARY KEY,
        parent_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        role_id TEXT NOT NULL,
        engine TEXT NOT NULL,
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        read_scope_json TEXT NOT NULL DEFAULT '[]',
        depends_on_subtask_id TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        output_text TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        subtask_id TEXT,
        idempotency_key TEXT NOT NULL UNIQUE,
        role_id TEXT NOT NULL,
        engine TEXT NOT NULL,
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        granted_tools_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        tokens_per_sec REAL NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        ended_at TEXT
      );

      CREATE TABLE IF NOT EXISTS handoffs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        from_subtask_id TEXT NOT NULL,
        to_subtask_id TEXT NOT NULL,
        from_role_id TEXT NOT NULL,
        to_role_id TEXT NOT NULL,
        goal TEXT NOT NULL,
        artifact_summary TEXT NOT NULL,
        evidence_versions_json TEXT NOT NULL DEFAULT '{}',
        open_questions_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS changesets (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        role_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        base_hash TEXT NOT NULL,
        before_content TEXT NOT NULL,
        proposed_content TEXT NOT NULL,
        unified_diff TEXT NOT NULL,
        status TEXT NOT NULL,
        applied_hash TEXT,
        receipt_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT,
        subtask_id TEXT,
        actor TEXT NOT NULL,
        event_type TEXT NOT NULL,
        message TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT,
        role TEXT NOT NULL,
        actor TEXT NOT NULL,
        content TEXT NOT NULL,
        engine TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS command_approvals (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        role_id TEXT NOT NULL,
        command TEXT NOT NULL,
        cwd_relative TEXT NOT NULL DEFAULT '.',
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        exit_code INTEGER,
        output_preview TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  /**
   * Idempotent top-ups for leftovers that predate explicit columns. Runs on both
   * fresh and upgraded databases; converges legacy `cache_read_tokens`/`pinned`/etc.
   * and the new Session columns onto an identical final schema.
   */
  #ensureTrailingColumns(): void {
    const messageCols=this.#db.prepare('PRAGMA table_info(messages)').all().map(col=>col.name);
    if(!messageCols.includes('lead_round'))this.#db.exec('ALTER TABLE messages ADD COLUMN lead_round TEXT');
    if(!messageCols.includes('lead_stage'))this.#db.exec('ALTER TABLE messages ADD COLUMN lead_stage TEXT');
    const runCols = (this.#db.prepare('PRAGMA table_info(runs)').all() as unknown as Array<{ name: string }>).map(
      col => col.name,
    );
    if (!runCols.includes('cache_read_tokens')) {
      this.#db.exec('ALTER TABLE runs ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0');
    }
    if (!runCols.includes('tokens_per_sec')) {
      this.#db.exec('ALTER TABLE runs ADD COLUMN tokens_per_sec REAL NOT NULL DEFAULT 0');
    }
    const sessionCols = (this.#db.prepare('PRAGMA table_info(sessions)').all() as unknown as Array<{ name: string }>).map(
      col => col.name,
    );
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('subtasks') WHERE name='job_title'").get())
      this.#db.exec('ALTER TABLE subtasks ADD COLUMN job_title TEXT');
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('subtasks') WHERE name='service_id'").get()) {
      this.#db.exec('ALTER TABLE subtasks ADD COLUMN service_id TEXT');
    }
    if (!sessionCols.includes('service_id')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN service_id TEXT');
      // Legacy runs resolved their endpoint through lastService:<provider>. Preserve that route on upgrade.
      const services = this.getSetting<Record<string, { provider: string }>>('modelServices', {});
      for (const provider of ['openai', 'anthropic']) {
        const id = this.getSetting<string>('lastService:' + provider, '');
        if (services[id]?.provider === provider) {
          this.#db.prepare('UPDATE sessions SET service_id = ? WHERE provider = ?').run(id, provider);
        }
      }
    }
    if (!sessionCols.includes('pinned')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
    }
    if (!sessionCols.includes('archived_at')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN archived_at TEXT');
    }
    if (!sessionCols.includes('deleted_at')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN deleted_at TEXT');
    }
    if (!sessionCols.includes('kind')) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'");
    }
    if (!sessionCols.includes('engine_session_ref')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN engine_session_ref TEXT');
    }
    if (!sessionCols.includes('cwd')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN cwd TEXT');
    }
    if (!sessionCols.includes('permission')) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN permission TEXT NOT NULL DEFAULT 'ask'");
    }
    if (!sessionCols.includes('session_allowlist_json')) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN session_allowlist_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!sessionCols.includes('room_id')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN room_id TEXT');
    }
    if (!sessionCols.includes('task_id')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN task_id TEXT');
    }
    if (!sessionCols.includes('usage_json')) {
      this.#db.exec('ALTER TABLE sessions ADD COLUMN usage_json TEXT NOT NULL DEFAULT \'{"inputTokens":0,"outputTokens":0}\'');
    }
    if (!sessionCols.includes('authority')) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN authority TEXT NOT NULL DEFAULT 'worker'");
      this.#db.exec(`
        UPDATE sessions
        SET authority = CASE
          WHEN task_id IS NULL AND origin IN ('personal', 'alma', 'cli') THEN 'personal'
          ELSE 'worker'
        END
      `);
    }
  }

  /**
   * Honest crash/restart recovery: never silently retry side effects.
   * Any session/subtask/run left in `running` is moved to `paused` and logged.
   */
  recoverInterruptedRuns(): number {
    const runningSessions = this.#db
      .prepare("SELECT id FROM sessions WHERE status IN ('running', 'cancelling')")
      .all() as unknown as Array<{ id: string }>;
    const now = nowIso();
    for (const row of runningSessions) {
      this.#db.prepare("UPDATE sessions SET status = 'paused', updated_at = ? WHERE id = ?").run(now, row.id);
      this.#db
        .prepare("UPDATE subtasks SET status = 'ready', updated_at = ? WHERE parent_session_id = ? AND status = 'running'")
        .run(now, row.id);
      this.#db
        .prepare("UPDATE runs SET status = 'paused', ended_at = ? WHERE session_id = ? AND status = 'running'")
        .run(now, row.id);
      this.#db
        .prepare("UPDATE command_approvals SET status = 'cancelled', updated_at = ? WHERE session_id = ? AND status IN ('pending', 'approved', 'running')")
        .run(now, row.id);
      this.appendEvent({
        sessionId: row.id,
        runId: null,
        subtaskId: null,
        actor: 'runtime',
        eventType: 'recovered_after_restart',
        message: '守护进程重启恢复：中断中的运行已置为暂停，未自动重跑。',
        payload: { recoveredAt: now },
      });
    }
    return runningSessions.length;
  }

  // ---- Settings ----
  activeLeadSessions():string[]{
    const rows=this.#db.prepare(`SELECT substr(key,10) AS id FROM settings
      WHERE key GLOB 'leadTeam:*' AND json_valid(value_json)
      AND (json_extract(value_json,'$.phase') IN ('planning','executing','summarizing','checking') OR json_type(value_json,'$.replyState')='object')`).all();
    return rows.map(row=>String(row.id));
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = this.#db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key) as
      | { value_json: string }
      | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  setSetting(key: string, value: unknown): void {
    this.#db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), nowIso());
  }

  // ---- Workspaces ----
  upsertWorkspace(input: Omit<WorkspaceRecord, 'createdAt'>): WorkspaceRecord {
    const existing = this.#db
      .prepare('SELECT * FROM workspaces WHERE fs_identity = ?')
      .get(input.fsIdentity) as unknown as SqlRow | undefined;
    if (existing) {
      this.#db
        .prepare('UPDATE workspaces SET display_name = ?, real_path = ?, is_sample = ? WHERE id = ?')
        .run(input.displayName, input.realPath, input.isSample ? 1 : 0, String(existing.id));
      return this.getWorkspace(String(existing.id))!;
    }
    const createdAt = nowIso();
    this.#db
      .prepare(
        `INSERT INTO workspaces (id, display_name, real_path, fs_identity, platform, default_policy, is_sample, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.displayName,
        input.realPath,
        input.fsIdentity,
        input.platform,
        input.defaultPolicy,
        input.isSample ? 1 : 0,
        createdAt,
      );
    return { ...input, createdAt };
  }

  getWorkspace(id: string): WorkspaceRecord | null {
    const row = this.#db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as unknown as SqlRow | undefined;
    return row ? this.#mapWorkspace(row) : null;
  }

  listWorkspaces(): WorkspaceRecord[] {
    const rows = this.#db.prepare('SELECT * FROM workspaces ORDER BY created_at DESC').all() as unknown as SqlRow[];
    return rows.map(row => this.#mapWorkspace(row));
  }

  deleteWorkspace(id: string): boolean {
    const existing = this.getWorkspace(id);
    if (!existing) return false;
    this.#db.prepare('UPDATE sessions SET workspace_id = NULL WHERE workspace_id = ?').run(id);
    this.#db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);
    return true;
  }

  #mapWorkspace(row: SqlRow): WorkspaceRecord {
    return {
      id: String(row.id),
      displayName: String(row.display_name),
      realPath: String(row.real_path),
      fsIdentity: String(row.fs_identity),
      platform: String(row.platform),
      defaultPolicy: 'readonly_propose',
      isSample: Boolean(row.is_sample),
      createdAt: String(row.created_at),
    };
  }

  // ---- Sessions ----
  createSession(input: Omit<SessionRecord, 'createdAt' | 'updatedAt'>): SessionRecord {
    const now = nowIso();
    const authority = input.authority ?? (input.parentSessionId ? 'worker' : input.origin === 'personal' || input.origin === 'alma' || input.origin === 'cli' ? 'personal' : 'worker');
    this.#db
      .prepare(
        `INSERT INTO sessions (
          id, workspace_id, title, prompt, mode, source, origin, authority, lead_role_id,
          engine, provider, model_id, permission, status, budget_calls, spent_calls,
          output_text, notes_json, evidence_json, task_id, dispatch_depends_on, service_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.workspaceId,
        input.title,
        input.prompt,
        input.mode,
        input.source,
        input.origin,
        authority,
        input.leadRoleId,
        input.engine,
        input.provider,
        input.modelId,
        input.permission ?? 'ask',
        input.status,
        input.budgetCalls,
        input.spentCalls,
        input.outputText,
        JSON.stringify(input.notes),
        JSON.stringify(input.evidence),
        input.parentSessionId ?? null,
        input.dispatchDependsOn ?? null,
        input.serviceId ?? null,
        now,
        now,
      );
    return { ...input, authority, permission: input.permission ?? 'ask', parentSessionId: input.parentSessionId ?? null, pinned: Boolean(input.pinned), archivedAt: input.archivedAt ?? null, deletedAt: input.deletedAt ?? null, createdAt: now, updatedAt: now };
  }

  updateSession(
    id: string,
    patch: Partial<
      Pick<
        SessionRecord,
        | 'workspaceId'
        | 'title'
        | 'authority'
        | 'leadRoleId'
        | 'mode'
        | 'status'
        | 'engine'
        | 'provider'
        | 'modelId'
        | 'permission'
        | 'budgetCalls'
        | 'spentCalls'
        | 'outputText'
        | 'notes'
        | 'evidence'
        | 'serviceId'
        | 'engineSessionRef'
        | 'pinned'
        | 'archivedAt'
        | 'deletedAt'
      >
    >,
  ): SessionRecord | null {
    const current = this.getSession(id);
    if (!current) return null;
    const next: SessionRecord = {
      ...current,
      ...patch,
      updatedAt: nowIso(),
    };
    this.#db
      .prepare(
        `UPDATE sessions SET
          workspace_id = ?, title = ?, authority = ?, lead_role_id = ?, mode = ?, status = ?, engine = ?, provider = ?, model_id = ?, permission = ?,
          budget_calls = ?, spent_calls = ?, output_text = ?, notes_json = ?, evidence_json = ?, engine_session_ref = ?, service_id = ?,
          pinned = ?, archived_at = ?, deleted_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.workspaceId,
        next.title,
        next.authority ?? 'worker',
        next.leadRoleId,
        next.mode,
        next.status,
        next.engine,
        next.provider,
        next.modelId,
        next.permission ?? 'ask',
        next.budgetCalls,
        next.spentCalls,
        next.outputText,
        JSON.stringify(next.notes),
        JSON.stringify(next.evidence),
        next.engineSessionRef ?? null,
        next.serviceId ?? null,
        next.pinned ? 1 : 0,
        next.archivedAt ?? null,
        next.deletedAt ?? null,
        next.updatedAt,
        id,
      );
    return next;
  }

  updateSessionRuntimeMeta(
    id: string,
    patch: {
      nativeReadFiles?: readonly string[];
      contextUsedTokens?: number | null;
      contextMaxTokens?: number | null;
      lastCompaction?: SessionRecord['lastCompaction'];
      phaseSummary?: SessionRecord['phaseSummary'];
    },
  ): void {
    const row = this.#db.prepare('SELECT usage_json FROM sessions WHERE id = ?').get(id) as
      | { usage_json?: string }
      | undefined;
    if (!row) return;
    let current: Record<string, unknown> = {};
    try {
      if (row.usage_json) current = JSON.parse(row.usage_json) as Record<string, unknown>;
    } catch {
      current = {};
    }
    const next: Record<string, unknown> = { ...current };
    if (patch.nativeReadFiles !== undefined) next.nativeReadFiles = patch.nativeReadFiles;
    if (patch.contextUsedTokens !== undefined) next.contextUsedTokens = patch.contextUsedTokens;
    if (patch.contextMaxTokens !== undefined) next.contextMaxTokens = patch.contextMaxTokens;
    if (patch.lastCompaction !== undefined) next.lastCompaction = patch.lastCompaction;
    if (patch.phaseSummary !== undefined) next.phaseSummary = patch.phaseSummary;
    this.#db
      .prepare('UPDATE sessions SET usage_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(next), nowIso(), id);
  }

  purgeSession(id: string): boolean {
    const existing = this.getSession(id);
    if (!existing) return false;
    this.#db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return true;
  }

  getSession(id: string): SessionRecord | null {
    const row = this.#db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as unknown as SqlRow | undefined;
    return row ? this.#mapSession(row) : null;
  }

  listDispatchesToReconcile(): SessionRecord[] {
    const rows = this.#db.prepare(`SELECT child.* FROM sessions AS child
      WHERE child.task_id IS NOT NULL AND child.deleted_at IS NULL AND child.archived_at IS NULL
        AND child.status IN ('ready', 'waiting', 'done', 'failed', 'cancelled', 'needs_check')
        AND NOT EXISTS (SELECT 1 FROM events WHERE session_id = child.task_id AND event_type = 'dispatch_result'
          AND json_extract(payload_json, '$.taskId') = child.id AND seq > COALESCE(
            (SELECT MAX(seq) FROM events WHERE session_id = child.task_id AND event_type = 'dispatch_rework'
              AND json_extract(payload_json, '$.taskId') = child.id), 0))
      ORDER BY child.rowid`).all() as unknown as SqlRow[];
    return rows.map(row => this.#mapSession(row));
  }

  queuedDispatches():SessionRecord[]{
    const rows=this.#db.prepare(`SELECT c.* FROM sessions c JOIN sessions p ON c.task_id=p.id
      WHERE c.deleted_at IS NULL AND c.archived_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL
      AND c.status IN ('waiting','ready') AND p.status NOT IN ('failed','cancelled','paused','needs_check','pending_approval')
      ORDER BY c.rowid`).all() as unknown as SqlRow[];
    return rows.map(r=>this.#mapSession(r));
  }

  listWaitingDispatchesFor(dependencyId: string): SessionRecord[] {
    const rows = this.#db.prepare(`SELECT * FROM sessions WHERE dispatch_depends_on = ? AND status = 'waiting'
      AND deleted_at IS NULL AND archived_at IS NULL`).all(dependencyId) as unknown as SqlRow[];
    return rows.map(row => this.#mapSession(row));
  }

  /** Read the persisted "本会话总是允许" command allowlist for a session. */
  /** Sessions dispatched by (children of) the given parent session, newest first. */
  listSessionsByParent(parentSessionId: string): SessionRecord[] {
    const rows = this.#db
      .prepare('SELECT * FROM sessions WHERE task_id = ? ORDER BY created_at ASC')
      .all(parentSessionId) as unknown as SqlRow[];
    return rows.map(row => this.#mapSession(row));
  }

  getSessionAllowlist(sessionId: string): string[] {
    const row = this.#db.prepare('SELECT session_allowlist_json FROM sessions WHERE id = ?').get(sessionId) as
      | { session_allowlist_json?: string }
      | undefined;
    if (!row?.session_allowlist_json) return [];
    try {
      const parsed = JSON.parse(row.session_allowlist_json);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  }

  /** Append a command to the persisted session allowlist (idempotent). */
  appendSessionAllowlistCommand(sessionId: string, command: string): string[] {
    const current = this.getSessionAllowlist(sessionId);
    const next = current.includes(command) ? current : [...current, command];
    this.#db.prepare('UPDATE sessions SET session_allowlist_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(next), nowIso(), sessionId);
    return next;
  }

  listSessions(
    limit = 100,
    scope: 'all' | 'project' | 'room' = 'all',
    lifecycle: 'active' | 'archived' | 'deleted' | 'all' = 'active',
  ): SessionRecord[] {
    const clauses: string[] = [];
    if (scope === 'room') clauses.push("origin = 'room'");
    else if (scope === 'project') clauses.push("origin <> 'room'");
    if (lifecycle === 'active') {
      clauses.push('archived_at IS NULL AND deleted_at IS NULL');
    } else if (lifecycle === 'archived') {
      clauses.push('archived_at IS NOT NULL AND deleted_at IS NULL');
    } else if (lifecycle === 'deleted') {
      clauses.push('deleted_at IS NOT NULL');
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const order =
      lifecycle === 'archived'
        ? 'archived_at DESC, id DESC'
        : lifecycle === 'deleted'
          ? 'deleted_at DESC, id DESC'
          : 'pinned DESC, updated_at DESC';
    const rows = this.#db
      .prepare(`SELECT * FROM sessions ${where} ORDER BY ${order} LIMIT ?`)
      .all(limit) as unknown as SqlRow[];
    return rows.map(row => this.#mapSession(row));
  }

  getTrashCounts(): { archived: number; deleted: number } {
    const archivedRow = this.#db
      .prepare("SELECT COUNT(*) AS cnt FROM sessions WHERE origin <> 'room' AND archived_at IS NOT NULL AND deleted_at IS NULL")
      .get() as unknown as { cnt: number };
    const deletedRow = this.#db
      .prepare("SELECT COUNT(*) AS cnt FROM sessions WHERE origin <> 'room' AND deleted_at IS NOT NULL")
      .get() as unknown as { cnt: number };
    return { archived: Number(archivedRow?.cnt || 0), deleted: Number(deletedRow?.cnt || 0) };
  }

  getHandoff(id: string): HandoffRecord | null {
    const row = this.#db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id) as SqlRow | undefined;
    return row ? this.#mapHandoff(row) : null;
  }

  #mapSession(row: SqlRow): SessionRecord {
    let usageMeta: Record<string, unknown> = {};
    try {
      if (row.usage_json) usageMeta = JSON.parse(String(row.usage_json)) as Record<string, unknown>;
    } catch {
      usageMeta = {};
    }
    const saved = (usageMeta.phaseSummary ?? null) as SessionRecord['phaseSummary'];
    // Before modelNotes existed, confirmedFacts contained raw assistant excerpts.
    const phaseSummary = saved && !saved.modelNotes
      ? { ...saved, modelNotes: saved.confirmedFacts, confirmedFacts: [] } : saved;
    return {
      id: String(row.id),
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      title: String(row.title),
      prompt: String(row.prompt),
      mode: String(row.mode) as CollaborationMode,
      source: String(row.source) as SessionSource,
      origin: String(row.origin) as SessionRecord['origin'],
      authority: row.authority === 'personal' ? 'personal' : 'worker',
      leadRoleId: String(row.lead_role_id) as RoleId,
      permission: (row.permission ?? 'ask') as PermissionMode,
      engine: String(row.engine) as EngineSelection,
      provider: String(row.provider) as RuntimeProvider,
      modelId: String(row.model_id),
      status: String(row.status) as SessionStatus,
      budgetCalls: Number(row.budget_calls),
      spentCalls: Number(row.spent_calls),
      outputText: String(row.output_text),
      notes: JSON.parse(String(row.notes_json)) as string[],
      evidence: JSON.parse(String(row.evidence_json)) as Record<string, string>,
      nativeReadFiles: Array.isArray(usageMeta.nativeReadFiles) ? usageMeta.nativeReadFiles : [],
      contextUsedTokens: typeof usageMeta.contextUsedTokens === 'number' ? usageMeta.contextUsedTokens : undefined,
      contextMaxTokens: typeof usageMeta.contextMaxTokens === 'number' ? usageMeta.contextMaxTokens : undefined,
      lastCompaction: (usageMeta.lastCompaction ?? null) as SessionRecord['lastCompaction'],
      phaseSummary,
      serviceId: row.service_id ? String(row.service_id) : undefined,
      engineSessionRef: row.engine_session_ref ? String(row.engine_session_ref) : null,
      parentSessionId: row.task_id ? String(row.task_id) : null,
      dispatchDependsOn: row.dispatch_depends_on ? String(row.dispatch_depends_on) : null,
      pinned: Boolean(row.pinned),
      archivedAt: row.archived_at ? String(row.archived_at) : null,
      deletedAt: row.deleted_at ? String(row.deleted_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- Subtasks ----
  createSubtask(input: Omit<SubtaskRecord, 'createdAt' | 'updatedAt'>): SubtaskRecord {
    const now = nowIso();
    this.#db
      .prepare(
        `INSERT INTO subtasks (
          id, parent_session_id, title, job_title, role_id, engine, provider, model_id, service_id,
          read_scope_json, depends_on_subtask_id, retry_count, status, output_text, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.parentSessionId,
        input.title,
        input.jobTitle ?? null,
        input.roleId,
        input.engine,
        input.provider,
        input.modelId,
        input.serviceId ?? null,
        JSON.stringify(input.readScope),
        input.dependsOnSubtaskId,
        input.retryCount,
        input.status,
        input.outputText,
        now,
        now,
      );
    return { ...input, createdAt: now, updatedAt: now };
  }

  updateSubtask(
    id: string,
    patch: Partial<
      Pick<
        SubtaskRecord,
        'title' | 'jobTitle' | 'roleId' | 'engine' | 'provider' | 'modelId' | 'serviceId' | 'readScope' | 'dependsOnSubtaskId' | 'retryCount' | 'status' | 'outputText'
      >
    >,
  ): SubtaskRecord | null {
    const row = this.#db.prepare('SELECT * FROM subtasks WHERE id = ?').get(id) as unknown as SqlRow | undefined;
    if (!row) return null;
    const current = this.#mapSubtask(row);
    const next: SubtaskRecord = { ...current, ...patch, updatedAt: nowIso() };
    this.#db
      .prepare(
        `UPDATE subtasks SET
          title = ?, job_title = ?, role_id = ?, engine = ?, provider = ?, model_id = ?, service_id = ?,
          read_scope_json = ?, depends_on_subtask_id = ?, retry_count = ?, status = ?, output_text = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.title,
        next.jobTitle ?? null,
        next.roleId,
        next.engine,
        next.provider,
        next.modelId,
        next.serviceId ?? null,
        JSON.stringify(next.readScope),
        next.dependsOnSubtaskId,
        next.retryCount,
        next.status,
        next.outputText,
        next.updatedAt,
        id,
      );
    return next;
  }

  listSubtasks(sessionId: string): SubtaskRecord[] {
    const rows = this.#db
      .prepare('SELECT * FROM subtasks WHERE parent_session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as unknown as SqlRow[];
    return rows.map(row => this.#mapSubtask(row));
  }

  listSubtaskAssignments(sessionIds: readonly string[]) {
    if (sessionIds.length === 0) return [];
    return this.#db.prepare(`SELECT id, parent_session_id, role_id, status, title, job_title, engine, provider, service_id, model_id, depends_on_subtask_id
      FROM subtasks WHERE parent_session_id IN (${sessionIds.map(() => '?').join(', ')}) ORDER BY created_at, rowid`).all(...sessionIds).map(row => ({
      id: String(row.id),
      title: String(row.title),
      jobTitle: row.job_title ? String(row.job_title) : undefined,
      engine: String(row.engine),
      provider: String(row.provider),
      serviceId: row.service_id ? String(row.service_id) : undefined,
      modelId: String(row.model_id),
      dependsOnSubtaskId: row.depends_on_subtask_id ? String(row.depends_on_subtask_id) : null,
      sessionId: String(row.parent_session_id),
      roleId: String(row.role_id),
      status: String(row.status) as SubtaskStatus,
    }));
  }

  #mapSubtask(row: SqlRow): SubtaskRecord {
    return {
      id: String(row.id),
      parentSessionId: String(row.parent_session_id),
      serviceId: row.service_id ? String(row.service_id) : undefined,
      title: String(row.title),
      jobTitle: row.job_title ? String(row.job_title) : undefined,
      roleId: String(row.role_id) as RoleId,
      engine: String(row.engine) as EngineSelection,
      provider: String(row.provider) as RuntimeProvider,
      modelId: String(row.model_id),
      readScope: JSON.parse(String(row.read_scope_json)) as string[],
      dependsOnSubtaskId: row.depends_on_subtask_id ? String(row.depends_on_subtask_id) : null,
      retryCount: Number(row.retry_count),
      status: String(row.status) as SubtaskStatus,
      outputText: String(row.output_text),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- Runs ----
  createRun(input: Omit<PersistedRunRecord, 'startedAt' | 'endedAt'>): PersistedRunRecord {
    const startedAt = nowIso();
    this.#db
      .prepare(
        `INSERT INTO runs (
          id, session_id, subtask_id, idempotency_key, role_id, engine, provider, model_id,
          granted_tools_json, status, input_tokens, output_tokens, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.subtaskId,
        input.idempotencyKey,
        input.roleId,
        input.engine,
        input.provider,
        input.modelId,
        JSON.stringify(input.grantedTools),
        input.status,
        input.inputTokens,
        input.outputTokens,
        startedAt,
      );
    return { ...input, startedAt, endedAt: null };
  }

  findRunByIdempotencyKey(key: string): PersistedRunRecord | null {
    const row = this.#db.prepare('SELECT * FROM runs WHERE idempotency_key = ?').get(key) as
      | unknown
      | undefined;
    return row ? this.#mapRun(row as SqlRow) : null;
  }

  dailyTokenUsage(): number {
    const row = this.#db.prepare("SELECT tokens FROM daily_token_usage WHERE day = date('now', 'localtime')").get();
    return Number(row?.tokens ?? 0);
  }

  recordRunUsage(id: string, inputTokens: number, outputTokens: number): void {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.#db.prepare('SELECT input_tokens, output_tokens FROM runs WHERE id = ?').get(id);
      if (current) {
        const input = Math.max(Number(current.input_tokens), Number.isSafeInteger(inputTokens) ? inputTokens : 0);
        const output = Math.max(Number(current.output_tokens), Number.isSafeInteger(outputTokens) ? outputTokens : 0);
        const delta = input + output - Number(current.input_tokens) - Number(current.output_tokens);
        if (delta > 0) {
          this.#db.prepare('UPDATE runs SET input_tokens = ?, output_tokens = ? WHERE id = ?').run(input, output, id);
          this.#db.prepare(`INSERT INTO daily_token_usage(day, tokens) VALUES (date('now', 'localtime'), ?)
            ON CONFLICT(day) DO UPDATE SET tokens = tokens + excluded.tokens`).run(delta);
        }
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  finishRun(
    id: string,
    status: PersistedRunRecord['status'],
    usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; tokensPerSec?: number },
  ): void {
    if (usage) this.recordRunUsage(id, usage.inputTokens, usage.outputTokens);
    const endedAt = nowIso();
    this.#db
      .prepare(
        `UPDATE runs SET
          status = ?,
          cache_read_tokens = COALESCE(?, cache_read_tokens),
          tokens_per_sec = COALESCE(?, tokens_per_sec),
          ended_at = ?
         WHERE id = ?`,
      )
      .run(
        status,
        usage?.cacheReadTokens ?? null,
        usage?.tokensPerSec ?? null,
        endedAt,
        id,
      );
  }

  listRuns(sessionId: string): PersistedRunRecord[] {
    const rows = this.#db
      .prepare('SELECT * FROM runs WHERE session_id = ? ORDER BY started_at DESC')
      .all(sessionId) as unknown as SqlRow[];
    return rows.map(row => this.#mapRun(row));
  }

  #mapRun(row: SqlRow): PersistedRunRecord {
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      subtaskId: row.subtask_id ? String(row.subtask_id) : null,
      idempotencyKey: String(row.idempotency_key),
      roleId: String(row.role_id) as RoleId,
      engine: String(row.engine) as EngineSelection,
      provider: String(row.provider) as RuntimeProvider,
      modelId: String(row.model_id),
      grantedTools: JSON.parse(String(row.granted_tools_json)) as ToolGrant[],
      status: String(row.status) as PersistedRunRecord['status'],
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cacheReadTokens: Number(row.cache_read_tokens ?? 0),
      tokensPerSec: Number(row.tokens_per_sec ?? 0),
      startedAt: String(row.started_at),
      endedAt: row.ended_at ? String(row.ended_at) : null,
    };
  }

  // ---- Handoffs ----
  createHandoff(input: Omit<HandoffRecord, 'createdAt' | 'updatedAt'>): HandoffRecord {
    const now = nowIso();
    this.#db
      .prepare(
        `INSERT INTO handoffs (
          id, session_id, from_subtask_id, to_subtask_id, from_role_id, to_role_id,
          goal, artifact_summary, evidence_versions_json, open_questions_json, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.fromSubtaskId,
        input.toSubtaskId,
        input.fromRoleId,
        input.toRoleId,
        input.goal,
        input.artifactSummary,
        JSON.stringify(input.evidenceVersions),
        JSON.stringify(input.openQuestions),
        input.status,
        now,
        now,
      );
    return { ...input, createdAt: now, updatedAt: now };
  }

  updateHandoff(
    id: string,
    patch: Partial<Pick<HandoffRecord, 'status' | 'openQuestions'>>,
  ): HandoffRecord | null {
    const row = this.#db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id) as unknown as SqlRow | undefined;
    if (!row) return null;
    const current = this.#mapHandoff(row);
    const next: HandoffRecord = { ...current, ...patch, updatedAt: nowIso() };
    this.#db
      .prepare('UPDATE handoffs SET status = ?, open_questions_json = ?, updated_at = ? WHERE id = ?')
      .run(next.status, JSON.stringify(next.openQuestions), next.updatedAt, id);
    return next;
  }

  listHandoffs(sessionId: string): HandoffRecord[] {
    const rows = this.#db
      .prepare('SELECT * FROM handoffs WHERE session_id = ? ORDER BY created_at DESC')
      .all(sessionId) as unknown as SqlRow[];
    return rows.map(row => this.#mapHandoff(row));
  }

  #mapHandoff(row: SqlRow): HandoffRecord {
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      fromSubtaskId: String(row.from_subtask_id),
      toSubtaskId: String(row.to_subtask_id),
      fromRoleId: String(row.from_role_id) as RoleId,
      toRoleId: String(row.to_role_id) as RoleId,
      goal: String(row.goal),
      artifactSummary: String(row.artifact_summary),
      evidenceVersions: JSON.parse(String(row.evidence_versions_json)) as Record<string, string>,
      openQuestions: JSON.parse(String(row.open_questions_json)) as string[],
      status: String(row.status) as HandoffStatus,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- ChangeSets ----
  createChangeSet(input: Omit<ChangeSetRecord, 'createdAt' | 'updatedAt'>): ChangeSetRecord {
    const now = nowIso();
    this.#db
      .prepare(
        `INSERT INTO changesets (
          id, session_id, run_id, workspace_id, role_id, relative_path, base_hash,
          before_content, proposed_content, unified_diff, status, applied_hash, receipt_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.runId,
        input.workspaceId,
        input.roleId,
        input.relativePath,
        input.baseHash,
        input.beforeContent,
        input.proposedContent,
        input.unifiedDiff,
        input.status,
        input.appliedHash,
        input.receipt ? JSON.stringify(input.receipt) : null,
        now,
        now,
      );
    return { ...input, createdAt: now, updatedAt: now };
  }

  getChangeSet(id: string): ChangeSetRecord | null {
    const row = this.#db.prepare('SELECT * FROM changesets WHERE id = ?').get(id) as unknown as SqlRow | undefined;
    return row ? this.#mapChangeSet(row) : null;
  }

  updateChangeSet(
    id: string,
    patch: Partial<
      Pick<
        ChangeSetRecord,
        'status' | 'baseHash' | 'beforeContent' | 'unifiedDiff' | 'appliedHash' | 'receipt'
      >
    >,
  ): ChangeSetRecord | null {
    const current = this.getChangeSet(id);
    if (!current) return null;
    const next: ChangeSetRecord = { ...current, ...patch, updatedAt: nowIso() };
    this.#db
      .prepare(
        `UPDATE changesets SET
          status = ?, base_hash = ?, before_content = ?, unified_diff = ?, applied_hash = ?, receipt_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.status,
        next.baseHash,
        next.beforeContent,
        next.unifiedDiff,
        next.appliedHash,
        next.receipt ? JSON.stringify(next.receipt) : null,
        next.updatedAt,
        id,
      );
    return next;
  }

  cancelPendingChangeSetsForSession(sessionId: string): number {
    const res = this.#db
      .prepare(
        "UPDATE changesets SET status = 'cancelled', updated_at = ? WHERE session_id = ? AND status IN ('pending', 'conflict')",
      )
      .run(nowIso(), sessionId);
    return Number(res.changes);
  }

  // Board and live chat projections never need to load the full before/after buffers.
  listChangeHeaders(sessionId:string) {
    return this.#db.prepare(`SELECT id,session_id as sessionId,workspace_id as workspaceId,run_id as runId,relative_path as relativePath,status,applied_hash as appliedHash
      FROM changesets WHERE session_id=? ORDER BY created_at ASC,rowid ASC`).all(sessionId) as unknown as
      Pick<ChangeSetRecord,'id'|'sessionId'|'workspaceId'|'runId'|'relativePath'|'status'|'appliedHash'>[];
  }

  listChangeSets(sessionId?: string): ChangeSetRecord[] {
    const rows = sessionId
      ? (this.#db
          .prepare('SELECT * FROM changesets WHERE session_id = ? ORDER BY created_at DESC')
          .all(sessionId) as unknown as SqlRow[])
      : (this.#db.prepare('SELECT * FROM changesets ORDER BY created_at DESC').all() as unknown as SqlRow[]);
    return rows.map(row => this.#mapChangeSet(row));
  }

  #mapChangeSet(row: SqlRow): ChangeSetRecord {
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      runId: String(row.run_id),
      workspaceId: String(row.workspace_id),
      roleId: String(row.role_id) as RoleId,
      relativePath: String(row.relative_path),
      baseHash: String(row.base_hash),
      beforeContent: String(row.before_content),
      proposedContent: String(row.proposed_content),
      unifiedDiff: String(row.unified_diff),
      status: String(row.status) as ChangeSetStatus,
      appliedHash: row.applied_hash ? String(row.applied_hash) : null,
      receipt: row.receipt_json ? (JSON.parse(String(row.receipt_json)) as ChangeSetRecord['receipt']) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- Events ----
  issueGrant(runId:string, workspace:string|null, unattended:boolean) {
    const id=crypto.randomUUID();
    this.atomic(()=>{
      this.#db.prepare('INSERT INTO turn_grants VALUES(?,?,?,?,?,NULL)').run(id,runId,workspace,Number(unattended),Date.now()+3600000);
      this.#db.prepare('UPDATE runs SET grant_id=? WHERE id=?').run(id,runId);
    });
    return id;
  }
  revokeGrant(runId:string) {
    this.#db.prepare('UPDATE turn_grants SET revoked=? WHERE run_id=? AND revoked IS NULL').run(Date.now(),runId);
  }
  grant(runId:string) {
    return this.#db.prepare(`SELECT g.*,r.session_id,r.role_id,r.granted_tools_json FROM turn_grants g
      JOIN runs r ON g.id=r.grant_id AND r.id=g.run_id WHERE r.id=? AND g.revoked IS NULL AND g.expires>? AND r.status='running'`)
      .get(runId,Date.now());
  }

  atomic<T>(fn:()=>T):T {
    this.#db.exec('SAVEPOINT room_change');
    try { const result=fn(); this.#db.exec('RELEASE room_change'); return result; }
    catch(e) { this.#db.exec('ROLLBACK TO room_change; RELEASE room_change'); throw e; }
  }

  post(room:string,actor:string,content:string,mentions:string[]=[],runId:string|null=null,
    engine:EngineSelection|null=null,kind='message',id:string=crypto.randomUUID(),created=nowIso()) {
    return Number(this.#db.prepare(`INSERT INTO room_posts(room,id,actor,kind,content,mentions,run_id,engine,created_at)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(room,id,actor,kind,
      redactString(content,this.#secrets.listKnownSecrets()),JSON.stringify(mentions),runId,engine,created).lastInsertRowid);
  }
  posts(room:string,after=0) {
    return this.#db.prepare('SELECT * FROM room_posts WHERE room=? AND seq>? ORDER BY seq').all(room,after)
      .map(r=>({seq:Number(r.seq),id:String(r.id),actor:String(r.actor),kind:String(r.kind),
      role:r.actor==='user'?'user' as const:'assistant' as const,content:String(r.content),mentions:JSON.parse(String(r.mentions)) as string[],
      runId:r.run_id as string|null,engine:r.engine as EngineSelection|null,createdAt:String(r.created_at)}));
  }

  planItems(brief:string) {
    const rows=this.#db.prepare('SELECT * FROM plan_items WHERE brief_id=? ORDER BY rowid').all(brief) as unknown as
      {id:string;title:string;owner:string;criteria:string;state:string;task_id:string|null;session_id:string|null;serviceId?:string;modelId?:string}[];
    const routes=this.getSetting<Record<string,{serviceId:string;modelId?:string}>>('meetingRoutes:'+brief,{});
    return rows.map(row=>({...row,...routes[row.id]}));
  }
  saveItems(brief:string,items:{title:string;owner:string;criteria:string;serviceId?:string;modelId?:string}[]) {
    this.atomic(()=>{
      if(this.planItems(brief).some(i=>i.task_id))throw new Error('此计划已经派发');
      this.#db.prepare('DELETE FROM plan_items WHERE brief_id=?').run(brief);
      const put=this.#db.prepare("INSERT INTO plan_items VALUES(?,?,?,?,?,'待开始',NULL,NULL)");
      const routes:Record<string,{serviceId:string;modelId?:string}>={};
      for(const i of items){
        const id=crypto.randomUUID();
        put.run(id,brief,i.owner,i.title,i.criteria);
        if(i.serviceId)routes[id]={serviceId:i.serviceId,modelId:i.modelId};
      }
      this.setSetting('meetingRoutes:'+brief,routes);
    });
  }
  assignItem(id:string,parent:string,task:string) {
    this.#db.prepare("UPDATE plan_items SET session_id=?,task_id=?,state='进行中' WHERE id=? AND task_id IS NULL").run(parent,task,id);
  }
  itemState(id:string,state:string) {
    this.#db.prepare('UPDATE plan_items SET state=? WHERE id=? AND state<>?').run(state,id,state);
  }

  appendEvent(input: {
    sessionId: string;
    runId: string | null;
    subtaskId: string | null;
    actor: string;
    eventType: string;
    message: string;
    payload?: Record<string, unknown>;
  }): PersistedEventRecord {
    const known = this.#secrets.listKnownSecrets();
    const safeMessage = redactString(input.message, known);
    const safePayload = redactUnknown(input.payload ?? {}, known) as Record<string, unknown>;
    const createdAt = nowIso();
    const res = this.#db
      .prepare(
        `INSERT INTO events (session_id, run_id, subtask_id, actor, event_type, message, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sessionId,
        input.runId,
        input.subtaskId,
        input.actor,
        input.eventType,
        safeMessage,
        JSON.stringify(safePayload),
        createdAt,
      );
    return {
      seq: Number(res.lastInsertRowid),
      sessionId: input.sessionId,
      runId: input.runId,
      subtaskId: input.subtaskId,
      actor: input.actor,
      eventType: input.eventType,
      message: safeMessage,
      payload: safePayload,
      createdAt,
    };
  }

  dispatchAccepted(parentId: string, taskId: string): boolean {
    const row = this.#db.prepare(`SELECT event_type FROM events WHERE session_id = ?
      AND event_type IN ('dispatch_rework','dispatch_accepted','dispatch_landed','dispatch_result','subtask_reconfigured')
      AND COALESCE(json_extract(payload_json, '$.taskId'),subtask_id) = ? ORDER BY seq DESC LIMIT 1`)
      .get(parentId, taskId) as SqlRow | undefined;
    return row?.event_type === 'dispatch_accepted' || row?.event_type === 'dispatch_landed';
  }

  dispatchLanded(parentId: string, taskId: string): { commitOid: string | null; treeOid: string | null; verificationExitCode: number | null; at: string } | null {
    const row = this.#db.prepare(`SELECT event_type, payload_json, created_at FROM events WHERE session_id = ?
      AND event_type IN ('dispatch_rework','dispatch_landed','dispatch_result','subtask_reconfigured')
      AND COALESCE(json_extract(payload_json, '$.taskId'),subtask_id) = ? ORDER BY seq DESC LIMIT 1`)
      .get(parentId, taskId) as SqlRow | undefined;
    if (row?.event_type !== 'dispatch_landed') return null;
    const payload = JSON.parse(String(row.payload_json || '{}')) as Record<string, unknown>;
    return {
      commitOid: typeof payload.mergeCommitOid === 'string' ? payload.mergeCommitOid : null,
      verificationExitCode: typeof payload.verificationExitCode === 'number' ? payload.verificationExitCode : null,
      treeOid: payload.verificationExitCode===0 && payload.stagingTreeOid===payload.verifiedTreeOid && typeof payload.verifiedTreeOid === 'string' ? payload.verifiedTreeOid : null,
      at: String(row.created_at),
    };
  }

  getDispatchResult(parentId: string, taskId: string): PersistedEventRecord | null {
    const row = this.#db.prepare(`SELECT * FROM events WHERE session_id = ? AND event_type IN ('dispatch_result','dispatch_rework')
      AND json_extract(payload_json, '$.taskId') = ? ORDER BY seq DESC LIMIT 1`).get(parentId, taskId) as SqlRow | undefined;
    return row?.event_type === 'dispatch_result' ? this.#mapEvent(row) : null;
  }

  recentDispatchResults(parentId:string,limit:number):PersistedEventRecord[]{
    const rows=this.#db.prepare(`SELECT * FROM events WHERE session_id=? AND event_type='dispatch_result'
      ORDER BY seq DESC LIMIT ?`).all(parentId,limit) as unknown as SqlRow[];
    return rows.reverse().map(r=>this.#mapEvent(r));
  }

  listDispatchResults(parentId: string, afterSeq: number, limit: number): PersistedEventRecord[] {
    const rows = this.#db.prepare(`SELECT * FROM events WHERE session_id = ? AND event_type = 'dispatch_result'
      AND seq > ? ORDER BY seq ASC LIMIT ?`).all(parentId, afterSeq, limit) as unknown as SqlRow[];
    return rows.map(row => this.#mapEvent(row));
  }

  latestDispatchProgress(parentId: string): Map<string, { text: string; percent: number | null }> {
    const rows = this.#db.prepare(`SELECT child.id, e.payload_json FROM sessions child JOIN events e ON e.seq = (
      SELECT seq FROM events WHERE session_id = child.id AND event_type = 'progress_report' ORDER BY seq DESC LIMIT 1
    ) WHERE child.task_id = ?`).all(parentId);
    return new Map(rows.map(row => {
      const progress = JSON.parse(String(row.payload_json)) as { text: string; percent: number | null };
      return [String(row.id), progress];
    }));
  }

  runTools(runId:string):PersistedEventRecord[]{
    const rows=this.#db.prepare(`SELECT * FROM events WHERE run_id=? AND event_type IN ('tool_call_start','tool_call_end','tool_call_denied') ORDER BY seq`)
      .all(runId) as unknown as SqlRow[];
    return rows.map(row=>this.#mapEvent(row));
  }

  listEvents(sessionId: string, limit = 200, includeAgentEvents = true): PersistedEventRecord[] {
    const rows = this.#db
      .prepare(`SELECT * FROM events WHERE session_id = ? ${includeAgentEvents ? '' : "AND (event_type NOT GLOB 'agent.*' OR event_type = 'agent.error')"} ORDER BY seq DESC LIMIT ?`)
      .all(sessionId, limit) as unknown as SqlRow[];
    return rows.map(row => this.#mapEvent(row));
  }

  #mapEvent(row: SqlRow): PersistedEventRecord {
    return {
      seq: Number(row.seq),
      sessionId: String(row.session_id),
      runId: row.run_id ? String(row.run_id) : null,
      subtaskId: row.subtask_id ? String(row.subtask_id) : null,
      actor: String(row.actor),
      eventType: String(row.event_type),
      message: String(row.message),
      payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
      createdAt: String(row.created_at),
    };
  }

  // ---- Messages (Multi-turn Chat History) ----
  appendMessage(input: {
    leadNote?: PersistedMessageRecord['leadNote'];
    id: string;
    sessionId: string;
    runId: string | null;
    role: 'user' | 'assistant';
    actor: string;
    content: string;
    engine: EngineSelection | null;
  }): PersistedMessageRecord {
    const known = this.#secrets.listKnownSecrets();
    const safeContent = redactString(input.content, known);
    const createdAt = nowIso();
    this.#db
      .prepare(
        `INSERT INTO messages (id, session_id, run_id, role, actor, content, engine, created_at, lead_round, lead_stage)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.sessionId, input.runId, input.role, input.actor, safeContent, input.engine, createdAt,
        input.leadNote?.round??null, input.leadNote?.stage??null);
    return { ...input, content: safeContent, createdAt };
  }

  listMessages(sessionId: string, limit?: number): PersistedMessageRecord[] {
    const rows = (limit === undefined
      ? this.#db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY rowid ASC').all(sessionId)
      : this.#db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY rowid DESC LIMIT ?').all(sessionId, limit).reverse()
    ) as unknown as SqlRow[];
    return this.#mapMessages(rows);
  }
  #mapMessages(rows:SqlRow[]) {
    return rows.map(row => ({
      ...(row.role==='assistant' && row.lead_round && row.lead_stage
        ? {leadNote:{round:String(row.lead_round),stage:row.lead_stage as NonNullable<PersistedMessageRecord['leadNote']>['stage']}}
        : {}),
      id: String(row.id),
      sessionId: String(row.session_id),
      runId: row.run_id ? String(row.run_id) : null,
      role: String(row.role) as 'user' | 'assistant',
      actor: String(row.actor),
      content: String(row.content),
      engine: row.engine ? (String(row.engine) as EngineSelection) : null,
      createdAt: String(row.created_at),
    }));
  }

  // ---- Command Approvals ----
  createCommandApproval(input: Omit<CommandApprovalRecord, 'createdAt' | 'updatedAt'>): CommandApprovalRecord {
    const now = nowIso();
    const known = this.#secrets.listKnownSecrets();
    const safeCmd = redactString(input.command, known);
    const safeOut = redactString(input.outputPreview, known);
    this.#db
      .prepare(
        `INSERT INTO command_approvals (
          id, session_id, run_id, workspace_id, role_id, command, cwd_relative, reason,
          status, exit_code, output_preview, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.runId,
        input.workspaceId,
        input.roleId,
        safeCmd,
        input.cwdRelative,
        input.reason,
        input.status,
        input.exitCode,
        safeOut,
        now,
        now,
      );
    return { ...input, command: safeCmd, outputPreview: safeOut, createdAt: now, updatedAt: now };
  }

  getCommandApproval(id: string): CommandApprovalRecord | null {
    const row = this.#db.prepare('SELECT * FROM command_approvals WHERE id = ?').get(id) as
      | unknown
      | undefined;
    return row ? this.#mapCommandApproval(row as SqlRow) : null;
  }

  updateCommandApproval(
    id: string,
    patch: Partial<Pick<CommandApprovalRecord, 'status' | 'exitCode' | 'outputPreview'>>,
  ): CommandApprovalRecord | null {
    const current = this.getCommandApproval(id);
    if (!current) return null;
    const known = this.#secrets.listKnownSecrets();
    const next: CommandApprovalRecord = {
      ...current,
      ...patch,
      outputPreview: patch.outputPreview !== undefined ? redactString(patch.outputPreview, known) : current.outputPreview,
      updatedAt: nowIso(),
    };
    this.#db
      .prepare('UPDATE command_approvals SET status = ?, exit_code = ?, output_preview = ?, updated_at = ? WHERE id = ?')
      .run(next.status, next.exitCode, next.outputPreview, next.updatedAt, id);
    return next;
  }

  cancelPendingCommandApprovalsForSession(sessionId: string): number {
    const res = this.#db
      .prepare(
        "UPDATE command_approvals SET status = 'cancelled', updated_at = ? WHERE session_id = ? AND status IN ('pending', 'approved', 'running')",
      )
      .run(nowIso(), sessionId);
    return Number(res.changes);
  }

  listCommandApprovals(sessionId?: string): CommandApprovalRecord[] {
    const rows = sessionId
      ? (this.#db
          .prepare('SELECT * FROM command_approvals WHERE session_id = ? ORDER BY created_at DESC')
          .all(sessionId) as unknown as SqlRow[])
      : (this.#db.prepare('SELECT * FROM command_approvals ORDER BY created_at DESC').all() as unknown as SqlRow[]);
    return rows.map(row => this.#mapCommandApproval(row));
  }

  #mapCommandApproval(row: SqlRow): CommandApprovalRecord {
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      runId: String(row.run_id),
      workspaceId: String(row.workspace_id),
      roleId: String(row.role_id) as RoleId,
      command: String(row.command),
      cwdRelative: String(row.cwd_relative),
      reason: String(row.reason),
      status: String(row.status) as CommandApprovalStatus,
      exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
      outputPreview: String(row.output_preview),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- Aggregated Snapshot ----
  /** Older builds recorded budget stops as completed. Project the latest run for
   * the session list without changing the original audit trail. */
  legacyBudgetStops(): Set<string> {
    const rows = this.#db.prepare(`
      SELECT e.session_id FROM events e
      JOIN sessions s ON s.id = e.session_id
      WHERE e.event_type = 'budget_exceeded' AND s.status = 'done' AND s.mode = 'solo'
        AND e.run_id = (SELECT id FROM runs WHERE session_id = s.id ORDER BY started_at DESC, rowid DESC LIMIT 1)
    `).all();
    return new Set(rows.map(row => String(row.session_id)));
  }

  cursor(sessionId:string) {
    return Number(this.#db.prepare('SELECT max(seq) AS seq FROM chat_log WHERE session_id=?').get(sessionId)?.seq||0);
  }
  hasCursor(id:string,seq:number) {
    return Number.isSafeInteger(seq) && seq>0 && !!this.#db.prepare('SELECT 1 FROM chat_log WHERE session_id=? AND seq=?').get(id,seq);
  }
  getSessionDetail(sessionId: string, after=0): SessionDetailSnapshot | null {
    const session = this.getSession(sessionId);
    if (!session) return null;
    return {
      session,
      workspace: session.workspaceId ? this.getWorkspace(session.workspaceId) : null,
      messages: after ? this.#mapMessages(this.#db.prepare(`SELECT m.* FROM chat_log c JOIN messages m ON m.id=c.message_id
        WHERE c.session_id=? AND c.seq>? ORDER BY c.seq`).all(sessionId,after) as SqlRow[]) : this.listMessages(sessionId),
      subtasks: this.listSubtasks(sessionId),
      handoffs: this.listHandoffs(sessionId),
      changesets: this.listChangeSets(sessionId),
      commandApprovals: this.listCommandApprovals(sessionId),
      runs: this.listRuns(sessionId),
      // Studio still consumes legacy activity rows until unified event wiring lands.
      events: after ? this.#db.prepare(`SELECT e.* FROM chat_log c JOIN events e ON e.seq=c.event_seq
        WHERE c.session_id=? AND c.seq>? ORDER BY c.seq DESC LIMIT 200`).all(sessionId,after).map(row=>this.#mapEvent(row as SqlRow))
        : this.listEvents(sessionId, 200, false),
    };
  }
}
