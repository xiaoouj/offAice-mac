import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '@ai-room/broker';
import type { WorkspaceBroker } from '@ai-room/broker';
import type { CheckpointSummary, WorkspaceRecord } from '@ai-room/contracts';
import type { CheckpointJournal, CheckpointWrite } from '@ai-room/storage';

const MAX_FILE_BYTES = 4 * 1024 * 1024;

type FileState = { content: Buffer; mode: number } | null;
type Target = { absPath: string; relPath: string };

function readState(file: string): FileState {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isFile() || st.nlink !== 1) throw new Error('检查点只支持工作区内非链接的普通文件');
  if (st.size > MAX_FILE_BYTES) throw new Error('文件过大，无法生成检查点');
  const content = fs.readFileSync(file);
  if (content.length > MAX_FILE_BYTES) throw new Error('文件过大，无法生成检查点');
  return { content, mode: st.mode & 0o777 };
}

function atomicWrite(file: string, content: Uint8Array, mode: number): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.airoom.${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fchmodSync(fd, mode);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.unlinkSync(tmp);
    throw error;
  }
}

function matchesBefore(live: FileState, write: CheckpointWrite): boolean {
  if (write.before_content === null) return live === null;
  return live !== null && live.mode === write.before_mode && live.content.equals(write.before_content);
}

function matchesAfter(live: FileState, write: CheckpointWrite): boolean {
  return live !== null && live.mode === write.after_mode && sha256(live.content) === write.after_hash;
}

export class WorkspaceCheckpoints {
  readonly #journal: CheckpointJournal;
  readonly #broker: WorkspaceBroker;

  constructor(journal: CheckpointJournal, broker: WorkspaceBroker) {
    this.#journal = journal;
    this.#broker = broker;
  }

  #target(workspace: WorkspaceRecord, relativePath: string): Target {
    const root = fs.statSync(workspace.realPath, { bigint: true });
    const identity = `${process.platform}:${root.dev}:${root.ino}`;
    if (!root.isDirectory() || identity !== workspace.fsIdentity) throw new Error('工作区已更换，请重新登记目录');
    const resolved = this.#broker.resolveSafePath(workspace, relativePath);
    let candidate = workspace.realPath;
    for (const segment of resolved.relPath.split('/')) {
      if (segment === '.' || segment.toLowerCase() === '.git' || segment.startsWith('.airoom.')) throw new Error('检查点路径不可用');
      candidate = path.join(candidate, segment);
      if (fs.lstatSync(candidate, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error(`检查点不允许符号链接：${relativePath}`);
      }
    }
    return resolved;
  }

  recover(workspace: WorkspaceRecord): void {
    for (const write of this.#journal.pending(workspace.id)) {
      const live = readState(this.#target(workspace, write.relative_path).absPath);
      if (matchesAfter(live, write)) this.#journal.finish(write.seq);
      else if (matchesBefore(live, write)) this.#journal.discard(write.seq);
    }
  }

  write(input: { sessionId: string; runId: string; workspace: WorkspaceRecord; relativePath: string;
    content: string; expectedBeforeHash?: string }): void {
    const { sessionId, runId, workspace, relativePath, content, expectedBeforeHash } = input;
    if (this.#journal.unfinishedUndo(workspace.id)) throw new Error('该工作区的检查点撤销尚未完成');
    this.recover(workspace);
    if (this.#journal.pending(workspace.id).length) throw new Error('该工作区存在无法确认的检查点写入');
    const target = this.#target(workspace, relativePath);
    const before = readState(target.absPath);
    if (expectedBeforeHash !== undefined && sha256(before?.content ?? '') !== expectedBeforeHash) {
      throw new Error(`文件在审批或读取后已变化：${target.relPath}`);
    }
    const data = Buffer.from(content);
    if (data.length > MAX_FILE_BYTES) throw new Error('写入内容过大，无法生成检查点');
    if (before?.content.equals(data)) return;
    const mode = before?.mode ?? (0o666 & ~process.umask());
    const seq = this.#journal.begin({ session_id: sessionId, run_id: runId, workspace_id: workspace.id,
      relative_path: target.relPath, before_content: before?.content ?? null, before_mode: before?.mode ?? null,
      after_hash: sha256(data), after_mode: mode });
    try {
      atomicWrite(target.absPath, data, mode);
    } catch (error) {
      // Leave the durable intent for recovery if the disk state cannot be confirmed.
      this.recover(workspace);
      throw error;
    }
    this.#journal.finish(seq);
  }

  list(sessionId: string): CheckpointSummary[] {
    const groups = new Map<string, Omit<CheckpointSummary, 'paths' | 'status'> &
      { paths: Set<string>; latest: number; status: CheckpointSummary['status'] }>();
    for (const row of this.#journal.list(sessionId)) {
      const group = groups.get(row.run_id) ?? { id: `${row.run_id}:${row.seq}`, runId: row.run_id, sessionId,
        workspaceId: row.workspace_id, createdAt: row.created_at, paths: new Set<string>(), latest: row.seq, status: 'ready' };
      group.paths.add(row.relative_path);
      group.latest = row.seq;
      // A pending record may represent a write that never reached the workspace.
      if (row.status === 'pending') group.status = 'unconfirmed';
      else if (row.status === 'undoing' && group.status === 'ready') group.status = 'undoing';
      groups.set(row.run_id, group);
    }
    return Array.from(groups.values()).sort((a, b) => b.latest - a.latest)
      .map(({ paths, latest: _latest, ...summary }) => ({ ...summary, paths: [...paths] }));
  }

  undo(checkpoint: CheckpointSummary, workspace: WorkspaceRecord): CheckpointSummary {
    this.recover(workspace);
    if (this.#journal.pending(workspace.id).length) throw new Error('该工作区存在无法确认的检查点写入');
    const inProgress = this.#journal.unfinishedUndo(workspace.id);
    if (inProgress && (inProgress.session_id !== checkpoint.sessionId || inProgress.run_id !== checkpoint.runId)) {
      throw new Error('请先完成该工作区上次撤销');
    }
    const entries = this.#journal.entries(checkpoint.sessionId, checkpoint.runId);
    if (!entries.length || `${entries[0].run_id}:${entries[0].seq}` !== checkpoint.id) throw new Error('检查点已经变化');
    const files = new Map<string, { first: CheckpointWrite; last: CheckpointWrite }>();
    for (const entry of entries) {
      if (entry.workspace_id !== workspace.id) throw new Error('检查点工作区不一致');
      const prior = files.get(entry.relative_path);
      if (prior && (!entry.before_content || sha256(Buffer.from(entry.before_content)) !== prior.last.after_hash ||
          entry.before_mode !== prior.last.after_mode)) throw new Error(`同一轮写入间文件有其他改动：${entry.relative_path}`);
      files.set(entry.relative_path, { first: prior?.first ?? entry, last: entry });
    }
    const restores = Array.from(files.values()).flatMap(({ first, last }) => {
      if (this.#journal.hasLaterWrite(first)) throw new Error(`该文件在其他轮次中已改动：${first.relative_path}`);
      const target = this.#target(workspace, first.relative_path);
      const live = readState(target.absPath);
      if (inProgress && matchesBefore(live, first)) return [];
      if (!matchesAfter(live, last)) throw new Error(`文件已变化，无法安全撤销：${first.relative_path}`);
      return [{ target, first, last }];
    });
    this.#journal.beginUndo(checkpoint.sessionId, checkpoint.runId);
    for (const { target, first, last } of restores) {
      const current = this.#target(workspace, target.relPath);
      if (!matchesAfter(readState(current.absPath), last)) throw new Error(`文件已变化，撤销暂停：${target.relPath}`);
      if (first.before_content === null) fs.unlinkSync(current.absPath);
      else atomicWrite(current.absPath, first.before_content, first.before_mode!);
    }
    this.#journal.remove(checkpoint.sessionId, checkpoint.runId);
    return { ...checkpoint, status: 'undone' };
  }
}
