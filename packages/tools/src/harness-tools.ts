import type { RegisteredTool } from '@ai-room/broker';

/**
 * Service-side capabilities the assistant harness tools call into. Kept as a small interface so the tool
 * definitions stay in @ai-room/tools while the actual task/session management lives in the Runtime service.
 */
export interface HarnessToolContext {
  /** Current dispatching session (the caller). */
  readonly sessionId: string;
  /** Roles that may be dispatched to, with a short description of each. */
  listRoles(): Array<{ id: string; name: string; engine: string; canDispatch: boolean; tools: readonly string[] }>;
  /** Dispatch a task: create a background session running as `roleId` in `workdir`; returns the child id. */
  dispatchTask(input: {
    title: string;
    brief: string;
    roleId: string;
    workdir?: string | null;
    permission?: 'ask' | 'auto-edit' | 'full-auto';
    dependsOn?: string | null;
    expectedFiles?: string[];
    engine?: string;
    isolatedWorktree?: boolean;
  }): Promise<{ taskId: string; depth: number; worktreePath?: string | null }>;
  /** List tasks dispatched by the current session (children). */
  listDispatchedTasks(): Array<{ taskId: string; title: string; roleId: string; status: string; depth: number; summary?: string }>;
  /** Fetch one dispatched task's status/detail. */
  getDispatchedTask(taskId: string): { taskId: string; title: string; roleId: string; status: string; depth: number; output: string } | null;
  /** Cancel a dispatched task. */
  cancelDispatchedTask(taskId: string): { cancelled: boolean };
  /** Report progress on the currently executing (this) session. */
  reportProgress(text: string, percent?: number): void;
  /** Complete the currently executing (this) session with a summary. */
  completeTask(summary: string, artifacts?: string[], status?: 'done' | 'blocked' | 'needs_check'): void;
}

export class DispatchRefusal extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const EMPTY_OBJECT_SCHEMA = { type: 'object', properties: {}, additionalProperties: false } as const;

function stringProp(description: string): { type: 'string'; description: string } {
  return { type: 'string', description };
}

export const HARNESS_TOOL_NAMES = {
  listRoles: 'list_roles',
  dispatchTask: 'dispatch_task',
  listTasks: 'list_tasks',
  getTask: 'get_task',
  cancelTask: 'cancel_task',
  reportProgress: 'report_progress',
  completeTask: 'complete_task',
} as const;

/** The first batch of assistant harness tools, registered natively (Pi) or via MCP (ACP, later). */
export function createHarnessTools(ctx: HarnessToolContext): RegisteredTool[] {
  const listRoles: RegisteredTool = {
    name: HARNESS_TOOL_NAMES.listRoles,
    description: 'List the roles you can dispatch work to, with each role\'s engine and whether it can itself dispatch.',
    inputSchema: EMPTY_OBJECT_SCHEMA,
    resourceFor: () => '*',
    async execute(_resource, signal) {
      signal.throwIfAborted();
      return JSON.stringify(ctx.listRoles(), null, 2);
    },
  };

  const dispatchTask: RegisteredTool = {
    name: HARNESS_TOOL_NAMES.dispatchTask,
    description:
      'Dispatch a task to a role. Creates a background session running as that role in the given workdir and '
      + 'returns a taskId you can poll with get_task / list_tasks. Prefer one task per self-contained piece of work.',
    inputSchema: {
      type: 'object',
      properties: {
        title: stringProp('Short task title'),
        brief: stringProp('Full self-contained instructions for the role'),
        roleId: stringProp('Role id to dispatch to (from list_roles)'),
        workdir: stringProp('Optional workspace real path / registered workspace id to run in'),
        permission: { type: 'string', enum: ['ask', 'auto-edit', 'full-auto'], description: 'Permission mode for the dispatched session' },
        expectedFiles:{type:'array',items:{type:'string'},description:'Relative files this task must produce by Broker writes. Omit for research and review.'},
        dependsOn: stringProp('Optional taskId this task depends on (runs after it completes)'),
        engine: stringProp('Optional engine override (e.g. pi, acp:codex, acp:claude, vercel, readonly)'),
        isolatedWorktree: { type: 'boolean', description: 'When true and the workspace is a Git repo, provision an isolated Git worktree for this dispatched task' },
      },
      required: ['title', 'brief', 'roleId'],
      additionalProperties: false,
    },
    resourceFor: () => '*',
    async execute(_resource, signal, rawArgs) {
      signal.throwIfAborted();
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      if (typeof args.title !== 'string' || !args.title.trim()) throw new Error('dispatch_task requires a non-empty title');
      if (typeof args.brief !== 'string' || !args.brief.trim()) throw new Error('dispatch_task requires a non-empty brief');
      if (typeof args.roleId !== 'string' || !args.roleId.trim()) throw new Error('dispatch_task requires a roleId');
      try {
        const result = await ctx.dispatchTask({
          title: args.title.trim(), brief: args.brief.trim(), roleId: args.roleId.trim(),
          workdir: typeof args.workdir === 'string' && args.workdir.trim() ? args.workdir.trim() : null,
          permission: args.permission === 'auto-edit' || args.permission === 'full-auto' || args.permission === 'ask' ? args.permission : undefined,
          expectedFiles:Array.isArray(args.expectedFiles)?args.expectedFiles.map(String):undefined,
          dependsOn: typeof args.dependsOn === 'string' && args.dependsOn.trim() ? args.dependsOn.trim() : null,
          engine: typeof args.engine === 'string' && args.engine.trim() ? args.engine.trim() : undefined,
          isolatedWorktree: args.isolatedWorktree === true ? true : undefined,
        });
        return JSON.stringify({
          accepted: true,
          taskId: result.taskId,
          depth: result.depth,
          ...(result.worktreePath ? { worktreePath: result.worktreePath } : {}),
        });
      } catch (error) {
        if (!(error instanceof DispatchRefusal)) throw error;
        return JSON.stringify({ accepted: false, code: error.code, message: error.message });
      }
    },
  };

  const listTasks: RegisteredTool = {
    name: HARNESS_TOOL_NAMES.listTasks,
    description: 'List the tasks you have dispatched, with their current status.',
    inputSchema: EMPTY_OBJECT_SCHEMA,
    resourceFor: () => '*',
    async execute(_resource, signal) {
      signal.throwIfAborted();
      const rows=ctx.listDispatchedTasks();
      return JSON.stringify(rows.slice(-16).map(t=>({...t,title:t.title.slice(0,120),summary:t.summary?.slice(0,300)})));
    },
  };

  const getTask: RegisteredTool = {
    name: HARNESS_TOOL_NAMES.getTask,
    description: 'Get the status, output and failure reason of a dispatched task by taskId.',
    inputSchema: {
      type: 'object',
      properties: { taskId: stringProp('The taskId returned by dispatch_task'),offset:{type:'integer',minimum:0,description:'Character offset, follow nextOffset to read more'} },
      required: ['taskId'],
      additionalProperties: false,
    },
    resourceFor: () => '*',
    async execute(_resource, signal, rawArgs) {
      signal.throwIfAborted();
      const taskId = (rawArgs as { taskId?: unknown } | undefined)?.taskId;
      if (typeof taskId !== 'string' || !taskId.trim()) throw new Error('get_task requires a taskId');
      const task = ctx.getDispatchedTask(taskId.trim());
      if (!task) return JSON.stringify({ found: false, taskId });
      const pos=(rawArgs as {offset?:number}).offset??0;
      if(!Number.isSafeInteger(pos)||pos<0)throw new Error('invalid offset');
      const output=task.output.slice(pos,pos+6000);
      return JSON.stringify({ found:true,...task,output,offset:pos,nextOffset:pos+output.length<task.output.length?pos+output.length:null },null,2);
    },
  };

  const cancelTask: RegisteredTool = {
    name: HARNESS_TOOL_NAMES.cancelTask,
    description: 'Cancel a dispatched task by taskId.',
    inputSchema: {
      type: 'object',
      properties: { taskId: stringProp('The taskId to cancel') },
      required: ['taskId'],
      additionalProperties: false,
    },
    resourceFor: () => '*',
    async execute(_resource, signal, rawArgs) {
      signal.throwIfAborted();
      const taskId = (rawArgs as { taskId?: unknown } | undefined)?.taskId;
      if (typeof taskId !== 'string' || !taskId.trim()) throw new Error('cancel_task requires a taskId');
      const result = ctx.cancelDispatchedTask(taskId.trim());
      return JSON.stringify({ ...result, taskId });
    },
  };

  const reportProgress: RegisteredTool = {
    name: HARNESS_TOOL_NAMES.reportProgress,
    description: 'Report a short progress update for the task you are currently executing.',
    inputSchema: {
      type: 'object',
      properties: {
        text: stringProp('Progress update text'),
        percent: { type: 'number', description: 'Optional completion percentage 0-100' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    resourceFor: () => '*',
    async execute(_resource, signal, rawArgs) {
      signal.throwIfAborted();
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('report_progress requires text');
      const percent = typeof args.percent === 'number' && Number.isFinite(args.percent)
        ? Math.max(0, Math.min(100, Math.round(args.percent))) : undefined;
      ctx.reportProgress(args.text.trim(), percent);
      return JSON.stringify({ accepted: true });
    },
  };

  const completeTask: RegisteredTool = {
    name: HARNESS_TOOL_NAMES.completeTask,
    description: 'Submit your final summary (and produced artifact paths) to mark the task done.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: stringProp('Concise summary of what was accomplished'),
        status: { type: 'string', enum: ['done', 'blocked', 'needs_check'], description: 'Completion status (default done)' },
        artifacts: { type: 'array', items: { type: 'string' }, description: 'Relative artifact paths' },
      },
      required: ['summary'],
      additionalProperties: false,
    },
    resourceFor: () => '*',
    async execute(_resource, signal, rawArgs) {
      signal.throwIfAborted();
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      if (typeof args.summary !== 'string' || !args.summary.trim()) throw new Error('complete_task requires a summary');
      if (args.status!==undefined && !['done','blocked','needs_check'].includes(String(args.status)))throw new Error('invalid completion status');
      const status = args.status === 'blocked' || args.status==='needs_check' ? args.status : 'done';
      const artifacts = Array.isArray(args.artifacts) ? args.artifacts.filter((a): a is string => typeof a === 'string') : undefined;
      ctx.completeTask(args.summary.trim(), artifacts, status);
      return JSON.stringify({ accepted: true, status, summary: args.summary.trim() });
    },
  };

  return [listRoles, dispatchTask, listTasks, getTask, cancelTask, reportProgress, completeTask];
}

/** Names of every harness tool (for validating role.harnessTools and building grants). */
export const HARNESS_TOOL_LIST: readonly string[] = Object.values(HARNESS_TOOL_NAMES);
