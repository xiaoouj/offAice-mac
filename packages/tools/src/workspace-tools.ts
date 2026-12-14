import type { RegisteredTool, WorkspaceBroker } from '@ai-room/broker';
import type { RoleId, WorkspaceRecord } from '@ai-room/contracts';

export interface CommandApprovalRequest {
  readonly command: string;
  readonly cwdRelative: string;
  readonly reason: string;
  readonly signal: AbortSignal;
}

export interface CommandApprovalOutcome {
  readonly approved: boolean;
  readonly exitCode: number | null;
  readonly output: string;
  readonly rejectedReason?: string;
}

export interface WorkspaceToolContext {
  readonly sessionId: string;
  readonly runId: string;
  readonly roleId: RoleId;
  readonly readScope?: readonly string[];
  readonly onEvidenceRead?: (relativePath: string, sha256: string) => void;
  readonly requestCommandApproval?: (req: CommandApprovalRequest) => Promise<CommandApprovalOutcome>;
}

export const WORKSPACE_TOOL_NAMES = {
  list: 'list_workspace_files',
  read: 'read_workspace_file',
  search: 'search_workspace',
  propose: 'propose_file_change',
  git: 'git_readonly',
  command: 'run_command',
} as const;

export function createWorkspaceTools(
  broker: WorkspaceBroker,
  workspace: WorkspaceRecord,
  context: WorkspaceToolContext,
): RegisteredTool[] {
  const readHashes = new Map<string, string>();

  const listTool: RegisteredTool = {
    name: WORKSPACE_TOOL_NAMES.list,
    description: 'List readable files inside the authorized shared workspace (excludes sensitive files).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    resourceFor(args) {
      if (args !== undefined && args !== null && (typeof args !== 'object' || Object.keys(args).length > 0)) {
        return undefined;
      }
      return '*';
    },
    async execute(_resource, signal) {
      signal.throwIfAborted();
      const scope = context.readScope ?? ['*'];
      const files = scope.includes('*') ? broker.listFiles(workspace) : [...new Set(scope)].flatMap(relativePath => {
        signal.throwIfAborted();
        try {
          return [broker.readFile(workspace, relativePath)];
        } catch {
          return [];
        }
      });
      return JSON.stringify(
        files.map(item => ({ path: item.relativePath, size: item.size, sha256: item.sha256.slice(0, 12) })),
        null,
        2,
      );
    },
  };

  const readTool: RegisteredTool = {
    name: WORKSPACE_TOOL_NAMES.read,
    description: 'Read a UTF-8 file inside the authorized workspace by relative path.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside the authorized workspace' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    resourceFor(args) {
      if (!args || typeof args !== 'object' || !('path' in args) || typeof (args as { path?: unknown }).path !== 'string') {
        return undefined;
      }
      return (args as { path: string }).path.replace(/\\/g, '/').replace(/^\.\//, '');
    },
    async execute(resource, signal) {
      signal.throwIfAborted();
      const result = broker.readFile(workspace, resource);
      readHashes.set(result.relativePath, result.sha256);
      context.onEvidenceRead?.(result.relativePath, result.sha256);
      return `[FILE ${result.relativePath} | sha256:${result.sha256.slice(0, 12)}]\n${result.content}`;
    },
  };

  const proposeTool: RegisteredTool = {
    name: WORKSPACE_TOOL_NAMES.propose,
    description:
      'Propose a file creation or edit inside the authorized workspace. Submit a ChangeSet to the AI ROOM Broker for approval. Read an existing file before editing. Only status applied confirms a write. For pending, report it and wait without resubmitting.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative target file path inside workspace' },
        content: { type: 'string', description: 'Complete proposed UTF-8 file content' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    resourceFor(args) {
      if (!args || typeof args !== 'object') return undefined;
      const obj = args as Record<string, unknown>;
      if (typeof obj.path !== 'string' || typeof obj.content !== 'string') return undefined;
      return obj.path.replace(/\\/g, '/').replace(/^\.\//, '');
    },
    async execute(resource, signal, args) {
      signal.throwIfAborted();
      const content = (args as { content: string }).content;
      const change = broker.proposeChange({
        sessionId: context.sessionId,
        runId: context.runId,
        workspace,
        roleId: context.roleId,
        relativePath: resource,
        proposedContent: content,
        baseHash: readHashes.get(resource),
      });
      return JSON.stringify({
        changeId: change.id,
        path: change.relativePath,
        status: change.status,
        baseHash: change.baseHash.slice(0, 12),
        note: 'Proposal queued for human diff approval. Disk file unchanged.',
      });
    },
  };

  const gitTool: RegisteredTool = {
    name: WORKSPACE_TOOL_NAMES.git,
    description: 'Run strictly read-only local git inspection (status, diff, or log). No network or writes.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', enum: ['status', 'diff', 'log'] },
      },
      required: ['command'],
      additionalProperties: false,
    },
    resourceFor(args) {
      if (!args || typeof args !== 'object') return undefined;
      const cmd = (args as Record<string, unknown>).command;
      if (cmd === 'status' || cmd === 'diff' || cmd === 'log') return cmd;
      return undefined;
    },
    async execute(resource, signal) {
      signal.throwIfAborted();
      return broker.gitReadOnly(workspace, resource as 'status' | 'diff' | 'log');
    },
  };

  const searchTool: RegisteredTool = {
    name: WORKSPACE_TOOL_NAMES.search,
    description: 'Search for text across readable files in the authorized workspace (case-insensitive substring match).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text substring to search for' },
        maxMatches: { type: 'integer', description: 'Optional max results (default 40)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    resourceFor(args) {
      if (!args || typeof args !== 'object') return undefined;
      const q = (args as Record<string, unknown>).query;
      if (typeof q !== 'string' || !q.trim()) return undefined;
      return '*';
    },
    async execute(_resource, signal, args) {
      signal.throwIfAborted();
      const obj = args as { query: string; maxMatches?: number };
      const needle = obj.query.trim().toLowerCase();
      const maxMatches = Math.min(100, Math.max(1, Number(obj.maxMatches) || 40));
      const scope = context.readScope ?? ['*'];
      const paths = scope.includes('*')
        ? broker.listFiles(workspace).map(f => f.relativePath)
        : [...new Set(scope)];
      const hits: string[] = [];
      for (const relPath of paths) {
        signal.throwIfAborted();
        if (hits.length >= maxMatches) break;
        try {
          const { content } = broker.readFile(workspace, relPath);
          const lines = content.split('\n');
          for (let i = 0; i < lines.length; i += 1) {
            if (lines[i]!.toLowerCase().includes(needle)) {
              hits.push(`${relPath}:${i + 1}: ${lines[i]!.trim().slice(0, 180)}`);
              if (hits.length >= maxMatches) break;
            }
          }
        } catch {
          // Skip unreadable files
        }
      }
      return hits.length ? hits.join('\n') : '未在授权工作区文件中找到匹配内容。';
    },
  };

  const commandTool: RegisteredTool = {
    name: WORKSPACE_TOOL_NAMES.command,
    description:
      'Request execution of a local shell command inside the authorized workspace directory. Always pauses for explicit human approval in the UI before executing.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run inside the workspace' },
        cwd: { type: 'string', description: 'Optional relative subdirectory inside workspace (default ".")' },
        reason: { type: 'string', description: 'Brief explanation of why this command is needed' },
      },
      required: ['command'],
      additionalProperties: false,
    },
    resourceFor(args) {
      if (!args || typeof args !== 'object') return undefined;
      const obj = args as Record<string, unknown>;
      if (typeof obj.command !== 'string' || !obj.command.trim()) return undefined;
      if (obj.cwd !== undefined && typeof obj.cwd !== 'string') return undefined;
      return '*';
    },
    async execute(_resource, signal, args) {
      signal.throwIfAborted();
      if (!context.requestCommandApproval) {
        return JSON.stringify({ approved: false, error: 'Command execution is disabled for this session.' });
      }
      const obj = args as { command: string; cwd?: string; reason?: string };
      const outcome = await context.requestCommandApproval({
        command: obj.command.trim(),
        cwdRelative: (obj.cwd || '.').trim() || '.',
        reason: (obj.reason || '').trim(),
        signal,
      });
      if (!outcome.approved) {
        return JSON.stringify({
          approved: false,
          reason: outcome.rejectedReason || '用户拒绝执行该命令',
        });
      }
      return JSON.stringify({
        approved: true,
        exitCode: outcome.exitCode,
        output: outcome.output,
      });
    },
  };

  return [listTool, readTool, searchTool, proposeTool, gitTool, commandTool];
}
