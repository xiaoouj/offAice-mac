/** @deprecated Legacy persistence/R01 values. New adapters use EngineKind. */
export type RunnerEngineKind = 'builtin-pi' | 'builtin-vercel' | 'builtin-demo' | 'external-cli-isolated';
export type EngineKind = 'pi' | 'acp:claude' | 'acp:codex' | 'acp:gemini' | 'acp:opencode' | 'acp:custom' | 'readonly' | 'vercel';
export type EngineSelection = EngineKind | RunnerEngineKind;
export type PermissionMode = 'ask' | 'auto-edit' | 'full-auto';
export type HarnessToolName = string;

export interface EngineProfile {
  readonly id: EngineKind;
  readonly label: string;
  readonly description: string;
  readonly transport: 'in-process' | 'acp' | 'cli-rpc' | 'readonly';
  readonly isExternalCli: boolean;
  readonly supportedProviders: readonly RuntimeProvider[];
  readonly defaultProvider: RuntimeProvider | null;
  readonly requiresApiKey: boolean;
  readonly requiresModelId: boolean;
  readonly supportsLocalLogin: boolean;
  readonly supportsDispatch: boolean;
  readonly supportsCompaction: boolean;
  readonly readonly: boolean;
  readonly needsIsolatedCwdWithoutWorkspace: boolean;
  readonly denyUnknownOtherToolsWithoutPath: boolean;
}

export const ENGINE_PROFILES: Readonly<Record<EngineKind, EngineProfile>> = {
  pi: {
    id: 'pi',
    label: '内置引擎 · Pi',
    description: '内置完整 Agent 内核 · 原生工具、自动上下文压缩、检查点回滚与团队派遣',
    transport: 'in-process',
    isExternalCli: false,
    supportedProviders: ['openai', 'anthropic'],
    defaultProvider: null,
    requiresApiKey: true,
    requiresModelId: true,
    supportsLocalLogin: false,
    supportsDispatch: true,
    supportsCompaction: true,
    readonly: false,
    needsIsolatedCwdWithoutWorkspace: false,
    denyUnknownOtherToolsWithoutPath: false,
  },
  vercel: {
    id: 'vercel',
    label: '内置引擎',
    description: '内置兼容引擎 · 适合轻量问答、工具调用与自定义兼容网关',
    transport: 'in-process',
    isExternalCli: false,
    supportedProviders: ['openai', 'anthropic'],
    defaultProvider: null,
    requiresApiKey: true,
    requiresModelId: true,
    supportsLocalLogin: false,
    supportsDispatch: true,
    supportsCompaction: false,
    readonly: false,
    needsIsolatedCwdWithoutWorkspace: false,
    denyUnknownOtherToolsWithoutPath: false,
  },
  readonly: {
    id: 'readonly',
    label: '只读引擎',
    description: '安全审阅内核 · 仅允许探索工作区与生成 Diff 提案，硬拦截命令与直接写入',
    transport: 'readonly',
    isExternalCli: false,
    supportedProviders: ['openai', 'anthropic'],
    defaultProvider: null,
    requiresApiKey: true,
    requiresModelId: true,
    supportsLocalLogin: false,
    supportsDispatch: false,
    supportsCompaction: false,
    readonly: true,
    needsIsolatedCwdWithoutWorkspace: false,
    denyUnknownOtherToolsWithoutPath: false,
  },
  'acp:claude': {
    id: 'acp:claude',
    label: 'Claude Code',
    description: '外部 CLI（ACP）· 支持本机 Claude 登录或 Anthropic 兼容网关',
    transport: 'acp',
    isExternalCli: true,
    supportedProviders: ['anthropic'],
    defaultProvider: 'anthropic',
    requiresApiKey: false,
    requiresModelId: false,
    supportsLocalLogin: true,
    supportsDispatch: false,
    supportsCompaction: false,
    readonly: false,
    needsIsolatedCwdWithoutWorkspace: true,
    denyUnknownOtherToolsWithoutPath: true,
  },
  'acp:codex': {
    id: 'acp:codex',
    label: 'Codex CLI',
    description: '外部 CLI · 原生 OpenAI Codex 执行内核（支持本机登录与 worktree 隔离）',
    transport: 'cli-rpc',
    isExternalCli: true,
    supportedProviders: ['openai'],
    defaultProvider: 'openai',
    requiresApiKey: false,
    requiresModelId: false,
    supportsLocalLogin: true,
    supportsDispatch: false,
    supportsCompaction: false,
    readonly: false,
    needsIsolatedCwdWithoutWorkspace: true,
    denyUnknownOtherToolsWithoutPath: true,
  },
  'acp:gemini': {
    id: 'acp:gemini',
    label: 'Gemini CLI',
    description: '外部 CLI（ACP）· 支持本机登录或兼容接口',
    transport: 'acp',
    isExternalCli: true,
    supportedProviders: ['openai', 'anthropic'],
    defaultProvider: 'openai',
    requiresApiKey: false,
    requiresModelId: false,
    supportsLocalLogin: true,
    supportsDispatch: false,
    supportsCompaction: false,
    readonly: false,
    needsIsolatedCwdWithoutWorkspace: true,
    denyUnknownOtherToolsWithoutPath: true,
  },
  'acp:opencode': {
    id: 'acp:opencode',
    label: 'OpenCode',
    description: '外部 CLI（ACP）· 支持多模型兼容接口与本机配置',
    transport: 'acp',
    isExternalCli: true,
    supportedProviders: ['openai', 'anthropic'],
    defaultProvider: 'openai',
    requiresApiKey: false,
    requiresModelId: false,
    supportsLocalLogin: true,
    supportsDispatch: false,
    supportsCompaction: false,
    readonly: false,
    needsIsolatedCwdWithoutWorkspace: true,
    denyUnknownOtherToolsWithoutPath: true,
  },
  'acp:custom': {
    id: 'acp:custom',
    label: '自定义 CLI',
    description: '外部 CLI（ACP）· 接入任意兼容 Agent Client Protocol 的本地执行器',
    transport: 'acp',
    isExternalCli: true,
    supportedProviders: ['openai', 'anthropic'],
    defaultProvider: null,
    requiresApiKey: false,
    requiresModelId: false,
    supportsLocalLogin: true,
    supportsDispatch: false,
    supportsCompaction: false,
    readonly: false,
    needsIsolatedCwdWithoutWorkspace: true,
    denyUnknownOtherToolsWithoutPath: true,
  },
};

export function normalizeEngineKind(engine: EngineSelection): EngineKind {
  if (engine === 'builtin-pi') return 'pi';
  if (engine === 'builtin-vercel') return 'vercel';
  if (engine === 'builtin-demo') return 'readonly';
  if (engine === 'external-cli-isolated') return 'acp:claude';
  return engine;
}

export function getEngineProfile(engine: EngineSelection): EngineProfile {
  return ENGINE_PROFILES[normalizeEngineKind(engine)] ?? ENGINE_PROFILES.pi;
}

export interface CustomAcpConfig {
  readonly label?: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly envAllow: readonly string[];
}

export interface LocalCliDetection {
  readonly id: 'codex' | 'claude' | 'gemini' | 'opencode' | 'agy' | 'dsh';
  readonly engine: EngineKind | null;
  readonly label: string;
  readonly binaryName: string;
  readonly installed: boolean;
  readonly source: 'env' | 'path' | 'app-bundle' | 'bundled' | 'missing';
  readonly binaryPath: string | null;
  readonly version: string | null;
  readonly hasLocalAuth: boolean;
  readonly authHint: string;
  readonly runnable: boolean;
  readonly sandboxSupport: 'native-os' | 'acp-permission-gate' | 'none';
  readonly note?: string;
}

export interface Role {
  readonly id: string;
  readonly name: string;
  readonly avatar?: string;
  readonly engine: EngineKind;
  readonly serviceId?: string;
  readonly model?: string;
  readonly provider?: RuntimeProvider;
  readonly acpCommand?: { cmd: string; args: string[]; env?: Record<string, string> };
  readonly systemPrompt: string;
  readonly defaultPermission: PermissionMode;
  readonly harnessTools: readonly HarnessToolName[];
  readonly canDispatch: boolean;
  readonly maxConcurrent?: number;
}

/** A saved role override. Omitted fields inherit the application defaults. */
export type RoleBinding = Partial<Pick<Role, 'engine' | 'provider' | 'serviceId' | 'model' | 'systemPrompt' | 'defaultPermission' | 'harnessTools' | 'canDispatch'>>;

export interface SessionExecutionSelection {
  readonly serviceId?: string;
  readonly engine?: EngineSelection;
  readonly provider?: RuntimeProvider;
  readonly modelId?: string;
}

export interface RunnerCapabilities {
  readonly resume: boolean;
  readonly cancel: boolean;
  readonly streamingToolOutput: boolean;
  readonly nativeHarnessTools: boolean;
  readonly reportsContext: boolean;
}

export interface Budget {
  readonly maxTokens?: number;
  readonly maxMinutes?: number;
  readonly maxSteps?: number;
}

export interface PermissionRequest {
  readonly callId?: string;
  readonly kind: 'command' | 'file-write' | 'file-delete' | 'network' | 'plan-dispatch' | 'merge' | 'other';
  readonly tool: string;
  readonly command?: string;
  readonly paths?: string[];
  readonly diff?: { path: string; before?: string; after: string }[];
}

/** Gate result. `allow`/`deny` are the common cases; a structured deny carries a user-facing reason
 *  (e.g. the rejection note the user typed) so engines can tell the model *why* it was blocked. */
export type PermissionDecision = 'allow' | 'deny' | { readonly decision: 'deny'; readonly reason: string };
export type PermissionGate = (req: PermissionRequest) => Promise<PermissionDecision>;

export interface Attachment {
  readonly name: string;
  readonly mimeType: string;
  readonly dataBase64?: string;
  readonly path?: string;
}

export type AgentEvent =
  | { type: 'text.delta'; text: string }
  | { type: 'text.done'; text: string }
  | { type: 'thinking.delta'; text: string }
  | { type: 'tool.start'; callId: string; tool: string; title: string; input: unknown }
  | { type: 'tool.output'; callId: string; chunk: string }
  | { type: 'tool.end'; callId: string; ok: boolean; summary?: string }
  | { type: 'file.diff'; path: string; before?: string; after: string; applied: boolean }
  | { type: 'permission.request'; approvalId: string }
  | { type: 'plan.update'; items: { title: string; status: string }[] }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens?: number; contextUsed?: number; contextMax?: number }
  | { type: 'compaction.start'; reason: 'manual' | 'threshold' | 'overflow' }
  | { type: 'compaction.end'; reason: 'manual' | 'threshold' | 'overflow'; ok: boolean; tokensBefore?: number; tokensAfter?: number; summary?: string; error?: string }
  | { type: 'status'; status: 'idle' | 'running' | 'waiting_approval' | 'interrupted' | 'closed' }
  | { type: 'error'; message: string; retryable: boolean }
  | { type: 'done'; stopReason: 'end_turn' | 'cancelled' | 'budget' | 'error';
      budgetReason?: 'max_steps' | 'max_tokens' | 'max_minutes'; finishReason?: 'length'; errorCode?: 'engine_failed' | 'model_unavailable' };

/** Scoped Broker bridge for non-native tool adapters; obtain a fresh binding on each prompt. */
export interface RunnerToolRuntime {
  bind(): {
    readonly definitions: readonly ToolDefinition[];
    readonly beginModelStep: () => void;
    readonly callTool: (call: ToolCall) => Promise<ToolResult>;
  };
}

export interface CheckpointSummary {
  readonly id: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly createdAt: string;
  readonly paths: readonly string[];
  readonly status: 'ready' | 'unconfirmed' | 'undoing' | 'undone';
}

export interface StartOptions {
  readonly unattended?: boolean;
  readonly isolatedWorktree?: boolean;
  readonly session: SessionRecord;
  readonly role: Role;
  readonly cwd: string;
  readonly systemPrompt: string;
  readonly harnessTools: readonly HarnessToolName[];
  readonly permissionGate: PermissionGate;
  readonly budget?: Budget;
  readonly emit: (e: AgentEvent) => void;
  /** Resolved generation settings for built-in adapters; never contains credentials. */
  readonly modelConfig?: ModelConfig;
  /** One-time replay seed for engines without native restore. */
  readonly initialHistory?: readonly ConversationMessage[];
  readonly toolRuntime?: RunnerToolRuntime;
  /** False confines the runner to the tools granted through the Broker. */
  readonly nativeWorkspaceTools?: boolean;
  /** Commit the content calculated by a native file tool through the workspace writer. */
  readonly writeWorkspaceFile?: (absolutePath: string, content: string, expectedBeforeHash?: string) => void;
}

export interface CompactionSummaryRecord {
  readonly reason: 'manual' | 'threshold' | 'overflow';
  readonly at: string;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
  readonly summary?: string;
}

export interface SessionPhaseSummary {
  readonly goal: string;
  readonly stopReason: string;
  /** Runtime observations only. Assistant text is unverified, including compaction output. */
  readonly confirmedFacts: readonly string[];
  readonly modelNotes?: readonly string[];
  readonly throughMessageId?: string;
  readonly readFiles: readonly string[];
  readonly pendingItems: readonly string[];
  readonly updatedAt: string;
}

export interface RunHandle {
  /** Resolves only when this active turn accepts a new instruction. */
  steer?(text:string): Promise<void>;
  prompt(input: { text: string; attachments?: readonly Attachment[] }): Promise<void>;
  cancel(): Promise<void>;
  dispose(): Promise<void>;
  compact?(instructions?: string): Promise<{ summary: string; tokensBefore?: number; tokensAfter?: number }>;
  engineSessionRef(): string | undefined;
}

export interface AgentRunner {
  readonly kind: EngineKind;
  capabilities(): RunnerCapabilities;
  start(opts: StartOptions): Promise<RunHandle>;
  resume?(opts: StartOptions, ref: string): Promise<RunHandle>;
}
export type ModelProvider = 'openai' | 'anthropic';
export type RuntimeProvider = ModelProvider | 'demo';
export type ReasoningEffort = 'low' | 'medium' | 'high';

export interface GenerationOptions {
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly reasoningEffort?: ReasoningEffort | 'none' | 'minimal' | 'xhigh' | 'max' | 'ultra';
  readonly apiFormat?: 'responses' | 'chat';
}

export interface ModelConfig extends GenerationOptions {
  readonly provider: RuntimeProvider;
  readonly modelId: string;
}

export interface ConversationMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ToolCall {
  readonly callId: string;
  readonly name: string;
  readonly args: unknown;
}

export interface CancelRun {
  readonly runId: string;
}

export type ToolResult =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly code: 'not_granted' | 'outside_scope' | 'invalid_arguments' | 'duplicate_call' | 'tool_failed' | 'denied' };

export interface ToolGrant {
  readonly name: string;
  readonly resources: readonly string[];
}

/** @deprecated Use StartOptions and RunHandle.prompt. */
export interface RunStartParams {
  readonly runId: string;
  readonly idempotencyKey: string;
  readonly modelConfig: ModelConfig;
  readonly systemPrompt: string;
  readonly messages: readonly ConversationMessage[];
  readonly tools: readonly ToolDefinition[];
  readonly limits: { readonly maxSteps: number; readonly timeoutMs: number; readonly maxTokens?: number };
  readonly signal: AbortSignal;
  readonly beginModelStep: () => void;
  readonly callTool: (call: ToolCall) => Promise<ToolResult>;
}

/** @deprecated Use AgentEvent. */
export type RunnerEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens?: number; contextUsed?: number; contextMax?: number }
  | { type: 'model_finished'; reason: 'stop' | 'length' | 'tool_limit' }
  | { type: 'runner_error'; code: 'engine_failed' | 'model_unavailable' };

/** @deprecated Temporary one-shot runner contract retained for Pi/R01 migration. */
export interface LegacyAgentRunner {
  readonly kind: RunnerEngineKind;
  healthCheck(modelConfig: ModelConfig): Promise<{ ok: boolean; error?: string }>;
  run(params: RunStartParams): AsyncIterable<RunnerEvent>;
}

/** @deprecated Legacy Broker projection kept until the unified event stream is wired. */
export type ToolEvent =
  | { type: 'tool_call_start'; callId: string; toolName: string }
  | { type: 'tool_call_end'; callId: string; toolName: string; ok: boolean }
  | { type: 'tool_call_denied'; callId: string; reason: Extract<ToolResult, { ok: false }>['code'] };

export type RunOutcome =
  | { status: 'done'; reason: 'stop' | 'length' | 'tool_limit' }
  | { status: 'cancelled' | 'timed_out' }
  | { status: 'failed'; code: 'engine_failed' | 'model_unavailable' };

/** @deprecated Use the Harness session event stream with AgentEvent. */
export type RunEvent = (RunnerEvent | ToolEvent
  | { type: 'started'; runner: RunnerEngineKind }
  | { type: 'completed'; outcome: RunOutcome }
) & { readonly runId: string; readonly seq: number };

// ========= V0.5 Persistent Domain Contracts =========

export type RoleId = string;
export type SessionAuthority = 'personal' | 'worker';
export type CollaborationMode = 'solo' | 'manual' | 'auto';
export type SessionSource = 'desktop' | 'meeting' | 'roundtable' | 'lounge' | 'cli' | 'alma' | 'desk';
export type SessionStatus =
  | 'ready'
  | 'planned'
  | 'waiting'
  | 'running'
  | 'paused'
  | 'pending_approval'
  | 'done'
  | 'failed'
  | 'cancelling'
  | 'cancelled'
  | 'needs_check';

export type SubtaskStatus = 'ready' | 'running' | 'review' | 'done' | 'paused' | 'failed' | 'cancelled';
export type HandoffStatus = 'pending' | 'accepted' | 'questioned' | 'returned';
export type ChangeSetStatus = 'pending' | 'conflict' | 'applied' | 'rejected' | 'cancelled';
export type CommandApprovalStatus = 'pending' | 'approved' | 'running' | 'completed' | 'failed' | 'rejected' | 'cancelled';

export interface CommandApprovalRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly roleId: RoleId;
  readonly command: string;
  readonly cwdRelative: string;
  readonly reason: string;
  readonly status: CommandApprovalStatus;
  readonly exitCode: number | null;
  readonly outputPreview: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HarnessSettings {
  /** Max tool/model steps per turn. 0 means unlimited (modern harness default; internal safety ceiling applies). */
  readonly maxStepsPerRun: number;
  readonly commandTimeoutMs: number;
  readonly commandApprovalPolicy: 'always_ask' | 'session_allowlist';
  /** Default authorization mode for newly created sessions (ask / auto-edit / full-auto). */
  readonly defaultPermission?: PermissionMode;
  /** @deprecated replaced by token/time/step Budget; kept for backward-compatible settings persistence. */
  readonly defaultSoloBudget: number;
  /** Per-run token budget (input+output). 0/undefined means unlimited. */
  readonly maxTokensPerRun?: number;
  /** Per-run wall-clock budget in minutes. 0 means unlimited. */
  readonly maxMinutesPerRun?: number;
  /** Local-calendar-day limit for admitting new dispatches; 0 disables the limit. */
  readonly maxTokensPerDay?: number;
}

export interface ModelDisplayPreference {
  readonly priority: readonly string[];
  readonly hidden: readonly string[];
  readonly onlyPriority: boolean;
}

export interface AppPreferences {
  readonly modelDisplay?: Readonly<Record<string, ModelDisplayPreference>>;
  readonly layoutMode: 'knowledge' | 'engineering';
  readonly sendKey: 'enter' | 'cmd_enter';
  readonly queueMode: 'queue' | 'immediate';
  readonly showTelemetry: boolean;
  readonly autoMatchCharacter: boolean;
  readonly cardFinish?: 'satin' | 'prism' | 'stars';
  readonly cardMode: '3d' | 'lenticular';
  readonly officeLayout: 'map' | 'list';
  readonly notifyOnComplete: boolean;
  readonly notifyOnApproval: boolean;
  readonly soundEffects: boolean;
  /** Lead character chosen in 外观与角色; null = nothing saved yet, so auto-match may fill it. */
  readonly leadCharId?: string | null;
  /** Default workspace for new chats; null = none. */
  readonly selectedWorkspaceId?: string | null;
}

export interface WorkspaceRecord {
  readonly id: string;
  readonly displayName: string;
  readonly realPath: string;
  readonly fsIdentity: string;
  readonly platform: string;
  readonly defaultPolicy: 'readonly_propose';
  readonly isSample: boolean;
  readonly createdAt: string;
}

export interface WorkspaceFileEntry {
  readonly relativePath: string;
  readonly size: number;
  readonly sha256: string;
  readonly modifiedAt: string;
}

export interface SessionRecord {
  readonly serviceId?: string;
  readonly id: string;
  readonly workspaceId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly mode: CollaborationMode;
  readonly source: SessionSource;
  readonly origin: 'personal' | 'office' | 'desk' | 'cli' | 'alma' | 'room';
  /** Independent authority of this session: 'personal' (Personal Agent orchestrator) vs 'worker' (specialist/child). */
  readonly authority?: SessionAuthority;
  readonly leadRoleId: RoleId;
  /** Optional view metadata. The stored role and execution authority never come from the artwork. */
  readonly displayRoleId?: RoleId;
  readonly teamPhase?: string;
  readonly teamBlocked?: boolean;
  readonly teamDelivery?: 'submitted' | 'review' | 'accepted' | 'outdated';
  readonly permission?: PermissionMode;
  readonly engine: EngineSelection;
  readonly provider: RuntimeProvider;
  readonly modelId: string;
  readonly status: SessionStatus;
  readonly budgetCalls: number;
  readonly spentCalls: number;
  readonly outputText: string;
  readonly notes: readonly string[];
  readonly evidence: Readonly<Record<string, string>>;
  /** Latest reported active context-window occupancy (distinct from cumulative session token spend). */
  readonly nativeReadFiles?: readonly string[];
  readonly contextUsedTokens?: number;
  readonly contextMaxTokens?: number;
  readonly lastCompaction?: CompactionSummaryRecord | null;
  readonly phaseSummary?: SessionPhaseSummary | null;
  readonly engineSessionRef?: string | null;
  /** Parent session id when this session was dispatched as a task (lineage for depth / anti-runaway). */
  readonly parentSessionId?: string | null;
  readonly dispatchDependsOn?: string | null;
  readonly pinned?: boolean;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TrashStateSnapshot {
  readonly archived: readonly SessionRecord[];
  readonly deleted: readonly SessionRecord[];
  readonly counts: {
    readonly archived: number;
    readonly deleted: number;
  };
}

export interface SubtaskRecord {
  readonly jobTitle?: string;
  readonly serviceId?: string;
  readonly id: string;
  readonly parentSessionId: string;
  readonly title: string;
  readonly roleId: RoleId;
  readonly engine: EngineSelection;
  readonly provider: RuntimeProvider;
  readonly modelId: string;
  readonly readScope: readonly string[];
  readonly dependsOnSubtaskId: string | null;
  readonly retryCount: number;
  readonly status: SubtaskStatus;
  readonly outputText: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HandoffRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly fromSubtaskId: string;
  readonly toSubtaskId: string;
  readonly fromRoleId: RoleId;
  readonly toRoleId: RoleId;
  readonly goal: string;
  readonly artifactSummary: string;
  readonly evidenceVersions: Readonly<Record<string, string>>;
  readonly openQuestions: readonly string[];
  readonly status: HandoffStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ChangeSetRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly roleId: RoleId;
  readonly relativePath: string;
  readonly baseHash: string;
  readonly beforeContent: string;
  readonly proposedContent: string;
  readonly unifiedDiff: string;
  readonly status: ChangeSetStatus;
  readonly appliedHash: string | null;
  readonly receipt: {
    readonly appliedAt?: string;
    readonly liveHash?: string;
    readonly liveContent?: string;
    readonly reason?: string;
  } | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PersistedRunRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly subtaskId: string | null;
  readonly idempotencyKey: string;
  readonly roleId: RoleId;
  readonly engine: EngineSelection;
  readonly provider: RuntimeProvider;
  readonly modelId: string;
  readonly grantedTools: readonly ToolGrant[];
  readonly status: 'running' | 'done' | 'paused' | 'cancelled' | 'timed_out' | 'failed' | 'needs_check';
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly tokensPerSec?: number;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

export interface PersistedEventRecord {
  readonly seq: number;
  readonly sessionId: string;
  readonly runId: string | null;
  readonly subtaskId: string | null;
  readonly actor: string;
  readonly eventType: string;
  readonly message: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface ProviderProfile {
  readonly generation?: GenerationOptions;
  readonly provider: RuntimeProvider;
  readonly modelId: string;
  readonly baseUrl?: string;
  readonly hasApiKey: boolean;
  readonly defaultEngine: EngineSelection;
}

export interface PersistedMessageRecord {
  /** Authored by the coordinator. Model prose must not change what the UI treats as a past action. */
  readonly leadNote?: { readonly round: string; readonly stage: 'draft' | 'contact' | 'dispatch' | 'attention' | 'summary' };
  readonly id: string;
  readonly sessionId: string;
  readonly runId: string | null;
  readonly role: 'user' | 'assistant';
  readonly actor: string;
  readonly content: string;
  readonly engine: EngineSelection | null;
  readonly createdAt: string;
}

export interface SessionDetailSnapshot {
  readonly team?: {
    readonly semantic?:boolean;
    readonly limits?:{ownerFiles:readonly string[];noCommands:boolean;noCreate:boolean};
    readonly interpretation?:{intent:string;reason:string;modelId:string;runId:string;outcome:string};
    readonly id:string;
    readonly phase:string;
    readonly goal:string;
    readonly reason:string;
    readonly issue:string;
    readonly revision:number;
    readonly readOnly:boolean;
    readonly review?:boolean;
    readonly replyState?:{status:string};
    readonly contact?:Record<number,{ok:boolean;reply:string;runId?:string;instruction?:string}>;
    readonly routingIssue?:string;
    readonly excluded?:readonly string[];
    readonly textOnly?:boolean;
    readonly pins?:readonly {seat:number;job:string}[];
    readonly stale?:boolean;
    readonly seats:readonly {name:string;serviceId:string;roleId:string;modelId:string;engine:EngineSelection}[];
    readonly jobs:readonly {modelId?:string;roleId?:string;displayRoleId?:string;engine?:EngineSelection;seat:number;job:string;brief:string;accept:string;after:number[];taskId?:string;status?:string;outdated?:boolean;
      files?:readonly {id:string;path:string;status:ChangeSetStatus;by:'user'|'lead'|'broker';matches?:boolean;hash?:string;carried?:boolean;sourceRunId?:string}[]; fileStatus?:string;
      delegation?:PermissionMode;reviewing?:boolean;reviewingCommand?:boolean;pendingCommands?:number;pendingChanges?:number;
      decisions?:readonly {kind:'file'|'command';id:string;subject:string;workerRunId:string;decision:'approved'|'ask'|'blocked';reason:string;reviewerRunId?:string;modelId?:string;at:string;commandStatus?:CommandApprovalStatus;exitCode?:number|null}[];
      instruction?:string;lastInstruction?:string;sent?:boolean;reviewRunId?:string;reply?:string;summary?:string;fromText?:boolean;
      result?:string;progress?:string;checks?:string[];openIssues?:string[];ready?:boolean;waitingFor?:string;accepted?:boolean}[];
  };
  readonly session: SessionRecord;
  readonly workspace: WorkspaceRecord | null;
  readonly messages: readonly PersistedMessageRecord[];
  readonly subtasks: readonly SubtaskRecord[];
  readonly handoffs: readonly HandoffRecord[];
  readonly changesets: readonly ChangeSetRecord[];
  readonly commandApprovals: readonly CommandApprovalRecord[];
  readonly runs: readonly PersistedRunRecord[];
  readonly events: readonly PersistedEventRecord[];
}

export interface DaemonStatus {
  readonly pid: number;
  readonly platform: string;
  readonly nodeVersion: string;
  readonly socketPath: string;
  readonly httpUrl: string | null;
  readonly dataDir: string;
  readonly defaultEngine: EngineSelection;
  readonly activeRuns: number;
  readonly uptimeSec: number;
}

export interface IpcRequest {
  readonly id: string;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface IpcResponse {
  readonly id: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { readonly code: string; readonly message: string };
}

export interface DispatchLandPlan {
  readonly mergedTree?: string;
  readonly reviews?: {path:string; diff:string}[];
  readonly taskId: string;
  readonly parentSessionId: string;
  readonly mode: 'git-merge-tree' | 'broker-changeset';
  readonly canLand: boolean;
  readonly blockers: readonly string[];
  readonly warnings: readonly string[];
  readonly worktreePath: string | null;
  readonly sourceWorkspaceId: string | null;
  readonly targetBranch: string | null;
  readonly targetHeadOid: string | null;
  readonly candidateOid: string | null;
  readonly candidateTreeOid: string | null;
  readonly requiresVerification?:boolean;
  readonly capturedTreeOid?:string|null;
  readonly stagingTreeOid?:string|null;
  readonly verifiedTreeOid: string | null;
  readonly staleVerification: boolean;
  readonly uncommittedTracked: readonly string[];
  readonly untrackedFiles: readonly string[];
  readonly changedFiles: readonly string[];
  readonly conflictFiles: readonly string[];
  readonly dirtyTargetFiles: readonly string[];
  readonly dirtyOverlaps: readonly string[];
  readonly diffStat: string | null;
  readonly diffSummary: string | null;
}

export interface DispatchLandResult {
  readonly landed: boolean;
  readonly taskId: string;
  readonly mode: 'git-merge-tree' | 'broker-changeset';
  readonly mergeCommitOid: string | null;
  readonly landedCommitOid?:string|null;
  readonly stagingTreeOid?:string|null;
  readonly verifiedTreeOid: string | null;
  readonly verificationOutput: string | null;
  readonly verificationExitCode: number | null;
  readonly changeIds?: readonly string[];
  readonly worktreeRemoved: boolean;
  readonly worktreeKeptReason: string | null;
  readonly plan: DispatchLandPlan;
}

export interface McpServerSetting {
  readonly id: string;
  readonly name: string;
  readonly transport: 'stdio' | 'http' | 'sse';
  readonly enabled: boolean;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly exposure?: 'direct' | 'codemode' | 'deferred';
}

export interface NetworkSettings {
  readonly enabled: boolean;
  readonly searchProvider: 'auto' | 'duckduckgo' | 'bing' | 'custom';
  readonly customSearchEndpoint?: string;
  readonly proxyUrl?: string;
  readonly allowedDomains: readonly string[];
  readonly blockedDomains: readonly string[];
  readonly requireFetchApproval: boolean;
  readonly timeoutMs: number;
  readonly maxFetchBytes: number;
}

export interface SkillSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: 'global' | 'workspace' | 'extra';
  readonly path: string;
  readonly enabled: boolean;
}

export interface PersonalMemorySnapshot {
  readonly content: string;
  readonly updatedAt: string | null;
}
