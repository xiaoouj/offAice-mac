import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { ChangeSetRecord, RoleId, WorkspaceFileEntry, WorkspaceRecord } from '@ai-room/contracts';
import type { AiRoomStorage } from '@ai-room/storage';

const execFileAsync = promisify(execFile);

export const EMPTY_FILE_HASH = sha256('');

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'credentials.json',
  'secrets.json',
]);

const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore']);

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.turbo', 'dist', '.next', '.cache']);

export function sha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function isSensitiveRelativePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return true;
  if (segments[0] === '.git') return true;
  const base = segments[segments.length - 1]!.toLowerCase();
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (base.startsWith('.env.')) return true;
  for (const ext of SENSITIVE_EXTENSIONS) {
    if (base.endsWith(ext)) return true;
  }
  return false;
}

export function computeUnifiedDiff(relativePath: string, before: string, after: string): string {
  const beforeLines = before === '' ? [] : before.split('\n');
  const afterLines = after === '' ? [] : after.split('\n');
  const lines: string[] = [
    `--- a/${relativePath}`,
    `+++ b/${relativePath}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
  ];
  const max = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < max; i += 1) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a && b !== undefined) {
      lines.push(` ${b}`);
    } else {
      if (b !== undefined) lines.push(`-${b}`);
      if (a !== undefined) lines.push(`+${a}`);
    }
  }
  return lines.join('\n');
}

export class WorkspaceBroker {
  readonly #storage: AiRoomStorage;
  readonly #writeLocks = new Map<string, Promise<unknown>>();

  constructor(storage: AiRoomStorage) {
    this.#storage = storage;
  }

  // A Git delivery is atomic. Every path needs explicit approval of the same merge tree.
  landApprovedTree(ws: WorkspaceRecord, commit: string, tree: string, branch: string, head: string, approved: string[]) {
    const git = (...args: string[]) => execFileSync('git', ['-C', ws.realPath, '-c','core.hooksPath=/dev/null',
      '--literal-pathspecs', ...args], {encoding:'utf8', timeout:15000, maxBuffer:4194304});
    if (git('rev-parse', commit+'^{tree}').trim() !== tree) throw new Error('整合树与预演不符');
    const paths = git('diff','--no-renames','--name-only','-z',head,tree).split('\0').filter(Boolean);
    if (!paths.length || paths.length !== approved.length || paths.some(p=>!approved.includes(p))) throw new Error('需要逐文件审批本次全部改动');
    for (const file of paths) {
      this.resolveSafePath(ws,file);
      const entry = git('ls-tree','-z',tree,'--',file);
      if (!/^100(644|755) blob /.test(entry)) throw new Error('暂不自动合入删除、链接或特殊文件');
      if (git('status','--porcelain','--ignored','--',file)) throw new Error('目标文件已变化，请重新预演');
    }
    if (git('symbolic-ref','HEAD').trim() !== 'refs/heads/'+branch || git('rev-parse','HEAD').trim() !== head)
      throw new Error('合流目标已变化，请重新预演');
    git('merge','--no-overwrite-ignore','--ff-only',commit);
  }

  registerWorkspace(inputPath: string, options: { displayName?: string; isSample?: boolean } = {}): WorkspaceRecord {
    const resolved = path.resolve(inputPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Workspace directory does not exist: ${resolved}`);
    }
    const realPath = fs.realpathSync(resolved);
    const stat = fs.statSync(realPath, { bigint: true });
    if (!stat.isDirectory()) {
      throw new Error(`Workspace path is not a directory: ${realPath}`);
    }
    const fsIdentity = `${process.platform}:${stat.dev.toString()}:${stat.ino.toString()}`;
    const displayName = options.displayName?.trim() || path.basename(realPath) || realPath;
    return this.#storage.upsertWorkspace({
      id: `ws_${crypto.randomUUID().slice(0, 12)}`,
      displayName,
      realPath,
      fsIdentity,
      platform: process.platform,
      defaultPolicy: 'readonly_propose',
      isSample: Boolean(options.isSample),
    });
  }

  /**
   * Resolves a relative path inside a workspace, rejecting traversal, absolute paths,
   * sensitive files, and symlinks/reparse points that resolve outside workspace.realPath.
   */
  resolveSafePath(workspace: WorkspaceRecord, relativePath: string): { absPath: string; relPath: string } {
    if (!relativePath || relativePath.includes('\0')) {
      throw new Error('Invalid relative path');
    }
    if (path.isAbsolute(relativePath) || /^[A-Za-z]:/.test(relativePath)) {
      throw new Error('Absolute paths are rejected by WorkspaceBroker');
    }
    const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (cleanRel.split('/').some(seg => seg === '..' || seg === '')) {
      throw new Error('Path traversal is rejected by WorkspaceBroker');
    }
    if (isSensitiveRelativePath(cleanRel)) {
      throw new Error(`Access to sensitive file is blocked: ${cleanRel}`);
    }

    const rootReal = fs.realpathSync(workspace.realPath);
    const candidate = path.resolve(rootReal, cleanRel);
    const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    if (candidate !== rootReal && !candidate.startsWith(rootPrefix)) {
      throw new Error('Target path escapes workspace root');
    }

    // Walk up to the nearest existing ancestor and verify its realpath stays inside rootReal.
    let probe = candidate;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (fs.existsSync(probe)) {
      const probeReal = fs.realpathSync(probe);
      if (probeReal !== rootReal && !probeReal.startsWith(rootPrefix)) {
        throw new Error('Symlink or reparse point escapes workspace root');
      }
    }
    // If the target itself exists as a symlink, verify its resolved realpath too.
    if (fs.existsSync(candidate)) {
      const lstat = fs.lstatSync(candidate);
      if (lstat.isSymbolicLink()) {
        const targetReal = fs.realpathSync(candidate);
        if (targetReal !== rootReal && !targetReal.startsWith(rootPrefix)) {
          throw new Error('Symlink target escapes workspace root');
        }
      }
    }

    return { absPath: candidate, relPath: cleanRel };
  }

  listFiles(workspace: WorkspaceRecord, maxFiles = 200): WorkspaceFileEntry[] {
    const rootReal = fs.realpathSync(workspace.realPath);
    const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    const results: WorkspaceFileEntry[] = [];

    const walk = (dir: string, relDir: string) => {
      if (results.length >= maxFiles) return;
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (results.length >= maxFiles) break;
        if (entry.name.startsWith('.airoom.')) continue;
        const abs = path.join(dir, entry.name);
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          walk(abs, rel);
          continue;
        }
        if (entry.isSymbolicLink()) {
          try {
            const real = fs.realpathSync(abs);
            if (!real.startsWith(rootPrefix)) continue;
            const st = fs.statSync(real);
            if (!st.isFile()) continue;
          } catch {
            continue;
          }
        } else if (!entry.isFile()) {
          continue;
        }
        if (isSensitiveRelativePath(rel)) continue;
        try {
          const stat = fs.statSync(abs);
          if (stat.size > 2 * 1024 * 1024) continue; // skip >2MB binaries in listing
          const buf = fs.readFileSync(abs);
          results.push({
            relativePath: rel,
            size: stat.size,
            sha256: sha256(buf),
            modifiedAt: stat.mtime.toISOString(),
          });
        } catch {
          // Skip unreadable files
        }
      }
    };

    walk(rootReal, '');
    return results;
  }

  readFile(workspace: WorkspaceRecord, relativePath: string): {
    relativePath: string;
    content: string;
    sha256: string;
    size: number;
  } {
    const { absPath, relPath } = this.resolveSafePath(workspace, relativePath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`File not found in workspace: ${relPath}`);
    }
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw new Error(`Path is not a regular file: ${relPath}`);
    }
    if (stat.size > 1024 * 1024) {
      throw new Error(`File exceeds 1MB read limit: ${relPath}`);
    }
    const content = fs.readFileSync(absPath, 'utf8');
    return {
      relativePath: relPath,
      content,
      sha256: sha256(content),
      size: stat.size,
    };
  }

  #readLiveState(workspace: WorkspaceRecord, relativePath: string): {
    absPath: string;
    relPath: string;
    exists: boolean;
    content: string;
    hash: string;
  } {
    const { absPath, relPath } = this.resolveSafePath(workspace, relativePath);
    if (!fs.existsSync(absPath)) {
      return { absPath, relPath, exists: false, content: '', hash: EMPTY_FILE_HASH };
    }
    const content = fs.readFileSync(absPath, 'utf8');
    return { absPath, relPath, exists: true, content, hash: sha256(content) };
  }

  proposeChange(input: {
    sessionId: string;
    runId: string;
    workspace: WorkspaceRecord;
    roleId: RoleId;
    relativePath: string;
    proposedContent: string;
    baseHash?: string;
  }): ChangeSetRecord {
    const live = this.#readLiveState(input.workspace, input.relativePath);
    const baseHash = input.baseHash ?? live.hash;
    const diff = computeUnifiedDiff(live.relPath, live.content, input.proposedContent);
    const change = this.#storage.createChangeSet({
      id: `chg_${crypto.randomUUID().slice(0, 12)}`,
      sessionId: input.sessionId,
      runId: input.runId,
      workspaceId: input.workspace.id,
      roleId: input.roleId,
      relativePath: live.relPath,
      baseHash,
      beforeContent: live.content,
      proposedContent: input.proposedContent,
      unifiedDiff: diff,
      status: 'pending',
      appliedHash: null,
      receipt: null,
    });
    this.#storage.appendEvent({
      sessionId: input.sessionId,
      runId: input.runId,
      subtaskId: null,
      actor: input.roleId,
      eventType: 'changeset_proposed',
      message: `生成文件变更提案 ${live.relPath}（等待人工审批）`,
      payload: { changeId: change.id, relativePath: live.relPath, baseHash },
    });
    return change;
  }

  async #withWorkspaceLock<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.#writeLocks.get(workspaceId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const chained = prior.then(() => gate);
    this.#writeLocks.set(workspaceId, chained);
    await prior;
    try {
      return await fn();
    } finally {
      release();
      if (this.#writeLocks.get(workspaceId) === chained) {
        this.#writeLocks.delete(workspaceId);
      }
    }
  }

  /**
   * Serialized, conflict-checked, atomic apply.
   * Workspace mutations from the runtime share the same journaled writer.
   */
  async applyChangeSet(changeId: string,
    write?: (workspace: WorkspaceRecord, change: ChangeSetRecord) => void): Promise<ChangeSetRecord> {
    const initial = this.#storage.getChangeSet(changeId);
    if (!initial) throw new Error(`ChangeSet not found: ${changeId}`);
    const workspace = this.#storage.getWorkspace(initial.workspaceId);
    if (!workspace) throw new Error(`Workspace not found: ${initial.workspaceId}`);

    return this.#withWorkspaceLock(workspace.id, async () => {
      const change = this.#storage.getChangeSet(changeId);
      if (!change) throw new Error(`ChangeSet not found: ${changeId}`);
      if (change.status !== 'pending') {
        throw new Error(`ChangeSet ${changeId} is not pending (status=${change.status})`);
      }

      const live = this.#readLiveState(workspace, change.relativePath);
      if (live.hash !== change.baseHash) {
        const conflicted = this.#storage.updateChangeSet(change.id, {
          status: 'conflict',
          receipt: {
            liveHash: live.hash,
            liveContent: live.content,
            reason: 'Disk file hash changed after proposal baseline',
          },
        })!;
        this.#storage.appendEvent({
          sessionId: change.sessionId,
          runId: change.runId,
          subtaskId: null,
          actor: 'broker',
          eventType: 'changeset_conflict',
          message: `写入已拦截：${change.relativePath} 基线哈希与磁盘当前版本不一致`,
          payload: { changeId: change.id, expectedBaseHash: change.baseHash, liveHash: live.hash },
        });
        return conflicted;
      }

      if (write) {
        write(workspace, change);
      } else {
        const dir = path.dirname(live.absPath);
        fs.mkdirSync(dir, { recursive: true });
        const tmpPath = path.join(dir, `.airoom.${change.id}.${process.pid}.tmp`);
        fs.writeFileSync(tmpPath, change.proposedContent, 'utf8');
        fs.renameSync(tmpPath, live.absPath);
      }

      const appliedHash = sha256(fs.readFileSync(live.absPath, 'utf8'));
      const appliedAt = new Date().toISOString();
      const updated = this.#storage.updateChangeSet(change.id, {
        status: 'applied',
        appliedHash,
        receipt: { appliedAt, liveHash: appliedHash },
      })!;

      this.#storage.appendEvent({
        sessionId: change.sessionId,
        runId: change.runId,
        subtaskId: null,
        actor: 'broker',
        eventType: 'changeset_applied',
        message: `已批准并原子落盘 ${change.relativePath}（sha256:${appliedHash.slice(0, 10)}）`,
        payload: { changeId: change.id, relativePath: change.relativePath, appliedHash, appliedAt },
      });

      this.#refreshSessionStatusAfterApproval(change.sessionId);
      return updated;
    });
  }

  rejectChangeSet(changeId: string, reason = '人工驳回'): ChangeSetRecord {
    const change = this.#storage.getChangeSet(changeId);
    if (!change) throw new Error(`ChangeSet not found: ${changeId}`);
    if (!['pending', 'conflict'].includes(change.status)) {
      throw new Error(`ChangeSet ${changeId} cannot be rejected (status=${change.status})`);
    }
    const updated = this.#storage.updateChangeSet(changeId, {
      status: 'rejected',
      receipt: { reason },
    })!;
    this.#storage.appendEvent({
      sessionId: change.sessionId,
      runId: change.runId,
      subtaskId: null,
      actor: 'user',
      eventType: 'changeset_rejected',
      message: `已驳回文件提案 ${change.relativePath}`,
      payload: { changeId, reason },
    });
    this.#refreshSessionStatusAfterApproval(change.sessionId);
    return updated;
  }

  rebaseChangeSet(changeId: string): ChangeSetRecord {
    const change = this.#storage.getChangeSet(changeId);
    if (!change) throw new Error(`ChangeSet not found: ${changeId}`);
    if (change.status !== 'conflict') {
      throw new Error(`Only conflicted ChangeSets can be rebased (status=${change.status})`);
    }
    const workspace = this.#storage.getWorkspace(change.workspaceId);
    if (!workspace) throw new Error(`Workspace not found: ${change.workspaceId}`);
    const live = this.#readLiveState(workspace, change.relativePath);
    const diff = computeUnifiedDiff(live.relPath, live.content, change.proposedContent);
    const updated = this.#storage.updateChangeSet(changeId, {
      status: 'pending',
      baseHash: live.hash,
      beforeContent: live.content,
      unifiedDiff: diff,
      receipt: null,
    })!;
    this.#storage.appendEvent({
      sessionId: change.sessionId,
      runId: change.runId,
      subtaskId: null,
      actor: 'user',
      eventType: 'changeset_rebased',
      message: `已按磁盘最新基线重建 ${change.relativePath} 提案，仍需人工审批`,
      payload: { changeId, newBaseHash: live.hash },
    });
    return updated;
  }

  #refreshSessionStatusAfterApproval(sessionId: string): void {
    const session = this.#storage.getSession(sessionId);
    if (!session || session.status !== 'pending_approval') return;
    const stillPending = this.#storage
      .listChangeSets(sessionId)
      .some(item => item.status === 'pending' || item.status === 'conflict');
    if (!stillPending) {
      this.#storage.updateSession(sessionId, { status: 'done' });
    }
  }

  async gitReadOnly(workspace: WorkspaceRecord, subcommand: 'status' | 'diff' | 'log'): Promise<string> {
    const argsMap: Record<'status' | 'diff' | 'log', readonly string[]> = {
      status: ['status', '--short', '--branch'],
      diff: ['diff', '--no-ext-diff', '--no-textconv'],
      log: ['log', '-n', '12', '--oneline'],
    };
    const args = argsMap[subcommand];
    if (!Object.hasOwn(argsMap, subcommand)) throw new Error('Unsupported read-only Git command');
    try {
      const gitOptions = {
        cwd: workspace.realPath,
        timeout: 5_000,
        maxBuffer: 256 * 1024,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          LC_ALL: 'C',
        },
      } as const;
      const safeArgs = ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false'];
      const root = await execFileAsync('git', [...safeArgs, 'rev-parse', '--show-toplevel'], gitOptions);
      if (fs.realpathSync(root.stdout.trim()) !== workspace.realPath) {
        return 'Git 查询需要将仓库根目录显式登记为工作区。';
      }
      const { stdout, stderr } = await execFileAsync('git', [...safeArgs, ...args], gitOptions);
      return (stdout || stderr || '(无输出)').trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('not a git repository')) {
        return '当前工作区未初始化 Git 仓库。';
      }
      return `只读 Git 查询失败：${msg}`;
    }
  }
}
