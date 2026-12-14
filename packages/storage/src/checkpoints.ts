import type { DatabaseSync } from 'node:sqlite';

export interface CheckpointWrite {
  readonly seq: number;
  readonly session_id: string;
  readonly run_id: string;
  readonly workspace_id: string;
  readonly relative_path: string;
  readonly before_content: Uint8Array | null;
  readonly before_mode: number | null;
  readonly after_hash: string;
  readonly after_mode: number;
  readonly status: 'pending' | 'applied' | 'undoing';
  readonly created_at: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_CHECKPOINTS_PER_SESSION = 20;
const MAX_WRITES_PER_RUN = 256;

export class CheckpointJournal {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  migrate(): void {
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS checkpoint_writes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        before_content BLOB,
        before_mode INTEGER,
        after_hash TEXT NOT NULL,
        after_mode INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'undoing')),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS checkpoint_run ON checkpoint_writes(session_id, run_id, seq);
      CREATE INDEX IF NOT EXISTS checkpoint_path ON checkpoint_writes(workspace_id, relative_path, seq);
    `);
  }

  begin(input: Omit<CheckpointWrite, 'seq' | 'status' | 'created_at'>): number {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const sizes = this.#db.prepare(`SELECT session_id, run_id, MAX(seq) AS latest,
        SUM(COALESCE(LENGTH(before_content), 0)) AS bytes, COUNT(*) AS writes,
        MIN(status = 'applied') AS can_prune
        FROM checkpoint_writes GROUP BY session_id, run_id ORDER BY latest ASC`).all() as
        unknown as Array<{ session_id: string; run_id: string; bytes: number; writes: number; can_prune: number }>;
      const current = sizes.find(row => row.session_id === input.session_id && row.run_id === input.run_id);
      if ((current?.writes ?? 0) >= MAX_WRITES_PER_RUN) throw new Error('本轮文件写入次数已达到检查点上限');
      let sessionCount = sizes.filter(row => row.session_id === input.session_id).length + (current ? 0 : 1);
      let bytes = sizes.reduce((sum, row) => sum + row.bytes, input.before_content?.byteLength ?? 0);
      for (const row of sizes) {
        if (bytes <= MAX_BYTES && sessionCount <= MAX_CHECKPOINTS_PER_SESSION) break;
        if (row === current || !row.can_prune) continue;
        if (bytes <= MAX_BYTES && row.session_id !== input.session_id) continue;
        this.remove(row.session_id, row.run_id);
        bytes -= row.bytes;
        if (row.session_id === input.session_id) sessionCount--;
      }
      if (bytes > MAX_BYTES || sessionCount > MAX_CHECKPOINTS_PER_SESSION) throw new Error('检查点容量不足');
      const row = this.#db.prepare(`INSERT INTO checkpoint_writes
        (session_id, run_id, workspace_id, relative_path, before_content, before_mode, after_hash, after_mode, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`).run(input.session_id, input.run_id, input.workspace_id,
          input.relative_path, input.before_content, input.before_mode, input.after_hash, input.after_mode, new Date().toISOString());
      this.#db.exec('COMMIT');
      return Number(row.lastInsertRowid);
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  finish(seq: number): void {
    this.#db.prepare("UPDATE checkpoint_writes SET status = 'applied' WHERE seq = ? AND status = 'pending'").run(seq);
  }

  discard(seq: number): void {
    this.#db.prepare("DELETE FROM checkpoint_writes WHERE seq = ? AND status = 'pending'").run(seq);
  }

  pending(workspaceId: string): CheckpointWrite[] {
    return this.#db.prepare("SELECT * FROM checkpoint_writes WHERE workspace_id = ? AND status = 'pending' ORDER BY seq")
      .all(workspaceId) as unknown as CheckpointWrite[];
  }

  list(sessionId: string): Array<{ run_id: string; workspace_id: string; relative_path: string; created_at: string; status: CheckpointWrite['status']; seq: number }> {
    return this.#db.prepare(`SELECT run_id, workspace_id, relative_path, created_at, status, seq FROM checkpoint_writes
      WHERE session_id = ? ORDER BY seq ASC`).all(sessionId) as ReturnType<CheckpointJournal['list']>;
  }

  entries(sessionId: string, runId: string): CheckpointWrite[] {
    return this.#db.prepare('SELECT * FROM checkpoint_writes WHERE session_id = ? AND run_id = ? ORDER BY seq ASC')
      .all(sessionId, runId) as unknown as CheckpointWrite[];
  }

  hasLaterWrite(write: CheckpointWrite): boolean {
    return Boolean(this.#db.prepare(`SELECT 1 FROM checkpoint_writes WHERE workspace_id = ? AND relative_path = ?
      AND seq > ? AND (session_id <> ? OR run_id <> ?) LIMIT 1`)
      .get(write.workspace_id, write.relative_path, write.seq, write.session_id, write.run_id));
  }

  unfinishedUndo(workspaceId: string): { session_id: string; run_id: string } | undefined {
    return this.#db.prepare("SELECT session_id, run_id FROM checkpoint_writes WHERE workspace_id = ? AND status = 'undoing' LIMIT 1")
      .get(workspaceId) as { session_id: string; run_id: string } | undefined;
  }

  beginUndo(sessionId: string, runId: string): void {
    this.#db.prepare("UPDATE checkpoint_writes SET status = 'undoing' WHERE session_id = ? AND run_id = ?").run(sessionId, runId);
  }

  remove(sessionId: string, runId: string): void {
    this.#db.prepare('DELETE FROM checkpoint_writes WHERE session_id = ? AND run_id = ?').run(sessionId, runId);
  }
}
