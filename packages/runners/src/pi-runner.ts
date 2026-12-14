import { createHash } from 'node:crypto';
import { constants, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { AssistantMessage, ImageContent } from '@earendil-works/pi-ai';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';
import type {
  AgentEvent, AgentRunner, Attachment, ConversationMessage, ModelConfig, PermissionDecision, PermissionRequest,
  RunHandle, RunnerCapabilities, RunnerToolRuntime, StartOptions, ToolDefinition as AiRoomToolDefinition,
} from '@ai-room/contracts';
import type {
  ExtensionAPI, McpServerEntry, ModelRuntime, ProviderModelConfig, SessionManager, ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import type { RunnerConnections } from './config.ts';
import { buildScrubbedChildEnv } from './acp-runner.ts';

type PiSdk = typeof import('@earendil-works/pi-coding-agent');
type PiAi = typeof import('@earendil-works/pi-ai');
type TypeboxMod = typeof import('typebox');

let piSdkLoader: Promise<PiSdk> | undefined;
let piAiLoader: Promise<PiAi> | undefined;
let typeboxLoader: Promise<TypeboxMod> | undefined;

function loadPiSdk(): Promise<PiSdk> {
  return (piSdkLoader ??= import('@earendil-works/pi-coding-agent'));
}
function loadPiAi(): Promise<PiAi> {
  return (piAiLoader ??= import('@earendil-works/pi-ai'));
}
function loadTypebox(): Promise<TypeboxMod> {
  return (typeboxLoader ??= import('typebox'));
}

export interface PiMcpServerConfig {
  readonly name: string;
  readonly command?: string;
  readonly args?: string[];
  readonly env?: Record<string, string>;
  readonly cwd?: string;
  readonly url?: string;
  readonly headers?: Record<string, string>;
  readonly exposure?: 'direct' | 'codemode' | 'deferred' | 'hidden';
}

export interface PiRunnerOptions {
  /** Isolated AI ROOM data root (never ~/.pi). Defaults to os.tmpdir()/ai-room-pi. */
  readonly dataDir?: string;
  /** Optional MCP servers exposed to the Pi session (defaults to direct exposure). */
  readonly mcpServers?: readonly PiMcpServerConfig[] | ((opts: StartOptions) => readonly PiMcpServerConfig[]);
  /** Optional hook invoked when complete_task is called by the model. */
  readonly onCompleteTask?: (input: { summary: string; status: 'done' | 'blocked'; artifacts?: string[] }) => void | Promise<void>;
}

interface PendingDiff {
  readonly path: string;
  readonly before?: string;
  readonly after: string;
  readonly applied: boolean;
}

const READ_ONLY_TOOLS = new Set(['read', 'grep', 'find', 'ls']);
const COMMAND_TOOLS = new Set(['bash', 'powershell', 'run_command']);
const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'propose_file_change']);
const DEFAULT_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function isMagpieGateway(baseUrl?: string): boolean {
  return Boolean(baseUrl && /^http:\/\/(?:127\.0\.0\.1|localhost):3425(?:\/v1)?$/i.test(baseUrl.trim()));
}

function mapThinkingLevel(effort: ModelConfig['reasoningEffort']): ThinkingLevel {
  if (!effort || effort === 'none') return 'off';
  if (effort === 'max' || effort === 'ultra') return 'xhigh';
  return effort;
}

function resolveInsideCwd(cwd: string, rawPath: string): { abs: string; inside: boolean } {
  const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath);
  const rel = relative(resolve(cwd), abs);
  const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  return { abs, inside };
}

function readExistingFile(cwd: string, rawPath: string): string | undefined {
  const { abs, inside } = resolveInsideCwd(cwd, rawPath);
  if (!inside || !existsSync(abs)) return undefined;
  try {
    const stat = statSync(abs);
    if (!stat.isFile() || stat.size > 512 * 1024) return undefined;
    return readFileSync(abs, 'utf8');
  } catch {
    return undefined;
  }
}

function previewEditedContent(before: string | undefined, input: Record<string, unknown>): string {
  let content = before ?? '';
  const edits = Array.isArray(input.edits) ? input.edits : [];
  for (const entry of edits) {
    if (!entry || typeof entry !== 'object') continue;
    const oldText = typeof (entry as Record<string, unknown>).oldText === 'string'
      ? (entry as Record<string, unknown>).oldText as string : undefined;
    const newText = typeof (entry as Record<string, unknown>).newText === 'string'
      ? (entry as Record<string, unknown>).newText as string : undefined;
    if (newText === undefined) continue;
    content = oldText && content.includes(oldText) ? content.replace(oldText, newText) : `${content}${newText}`;
  }
  return content;
}

function buildPermissionRequest(
  toolName: string,
  rawInput: unknown,
  cwd: string,
): { request?: PermissionRequest; diff?: PendingDiff } {
  const input = rawInput && typeof rawInput === 'object' ? rawInput as Record<string, unknown> : {};
  if (COMMAND_TOOLS.has(toolName)) {
    const command = typeof input.command === 'string' ? input.command : undefined;
    return { request: { kind: 'command', tool: toolName, command } };
  }
  if (FILE_WRITE_TOOLS.has(toolName)) {
    const targetPath = typeof input.path === 'string' ? input.path : undefined;
    const before = targetPath ? readExistingFile(cwd, targetPath) : undefined;
    const after = toolName === 'edit'
      ? previewEditedContent(before, input)
      : (typeof input.content === 'string' ? input.content : '');
    const diff = targetPath
      ? { path: targetPath, ...(before !== undefined ? { before } : {}), after, applied: toolName !== 'propose_file_change' }
      : undefined;
    return {
      request: {
        kind: 'file-write',
        tool: toolName,
        paths: targetPath ? [targetPath] : undefined,
        ...(diff ? { diff: [{ path: diff.path, ...(diff.before !== undefined ? { before: diff.before } : {}), after: diff.after }] } : {}),
      },
      diff,
    };
  }
  if (toolName.startsWith('mcp__')) {
    return { request: { kind: 'other', tool: toolName } };
  }
  if (READ_ONLY_TOOLS.has(toolName)) {
    const targetPath = typeof input.path === 'string' ? input.path : undefined;
    if (targetPath && !resolveInsideCwd(cwd, targetPath).inside) {
      return { request: { kind: 'other', tool: toolName, paths: [targetPath] } };
    }
  }
  return {};
}

function extractResultText(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string')
      ? (part as { text: string }).text
      : '')
    .join('');
}

function formatToolTitle(toolName: string, args: unknown): string {
  const input = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  if (typeof input.command === 'string' && input.command.trim()) return `${toolName}: ${input.command.trim().slice(0, 80)}`;
  if (typeof input.path === 'string' && input.path.trim()) return `${toolName}: ${input.path.trim()}`;
  return toolName;
}

const magpieCatalogCache = new Map<string, Promise<Array<{ id: string; name: string; reasoning: boolean; input: ('text' | 'image')[]; contextWindow: number; maxTokens: number }>>>();

async function fetchMagpieCatalog(baseUrl: string, apiKey: string) {
  const key = `${baseUrl}::${apiKey}`;
  let pending = magpieCatalogCache.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(2_500),
        });
        if (!res.ok) return [];
        const body = await res.json() as {
          data?: Array<{
            id?: unknown; display_name?: unknown; magpie_label?: unknown;
            reasoning?: unknown; context_window?: unknown; context_length?: unknown;
            max_output_tokens?: unknown; modalities?: { input?: unknown[] };
          }>;
        };
        return (body.data ?? [])
          .filter((item): item is typeof item & { id: string } => typeof item.id === 'string')
          .map(item => ({
            id: item.id,
            name: String(item.magpie_label || item.display_name || item.id),
            reasoning: Boolean(item.reasoning),
            input: (Array.isArray(item.modalities?.input) && item.modalities.input.includes('image')
              ? ['text', 'image'] : ['text']) as ('text' | 'image')[],
            contextWindow: Number(item.context_window || item.context_length || 128_000),
            maxTokens: Number(item.max_output_tokens || 16_384),
          }));
      } catch {
        return [];
      }
    })();
    magpieCatalogCache.set(key, pending);
  }
  const items = await pending;
  if (items.length === 0) magpieCatalogCache.delete(key);
  return items;
}

async function createCompleteTaskDefinition(
  onComplete?: PiRunnerOptions['onCompleteTask'],
): Promise<ToolDefinition> {
  const { Type } = await loadTypebox();
  return {
    name: 'complete_task',
    label: 'Complete Task',
    description: 'Submit the completed task summary and produced artifacts when finished.',
    promptSnippet: 'complete_task: Call this tool to submit your final summary and artifact paths.',
    parameters: Type.Object({
      summary: Type.String({ description: 'Concise summary of what was accomplished' }),
      status: Type.Optional(Type.Union([Type.Literal('done'), Type.Literal('blocked')])),
      artifacts: Type.Optional(Type.Array(Type.String(), { description: 'Relative artifact paths' })),
    }),
    execute: async (_toolCallId, rawParams) => {
      const params = rawParams as { summary: string; status?: 'done' | 'blocked'; artifacts?: string[] };
      const status = params.status ?? 'done';
      await onComplete?.({ summary: params.summary, status, artifacts: params.artifacts });
      return {
        content: [{ type: 'text', text: JSON.stringify({ accepted: true, status, summary: params.summary }) }],
        details: { status, artifacts: params.artifacts ?? [] },
      };
    },
  };
}

function seedHistoryIntoSessionManager(
  sessionManager: SessionManager,
  history: readonly ConversationMessage[],
  model: NonNullable<ReturnType<ModelRuntime['getModel']>>,
): void {
  if (history.length === 0 || sessionManager.getBranch().length > 0) return;
  const baseTs = Date.now();
  for (const [idx, msg] of history.entries()) {
    const timestamp = baseTs + idx;
    if (msg.role === 'user') {
      sessionManager.appendMessage({ role: 'user', content: msg.content, timestamp });
    } else {
      sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'text', text: msg.content }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        stopReason: 'stop',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...DEFAULT_COST, total: 0 } },
        timestamp,
      });
    }
  }
}

function adaptToolRuntimeDefinition(
  def: AiRoomToolDefinition,
  getBinding: () => ReturnType<RunnerToolRuntime['bind']> | undefined,
): ToolDefinition {
  return {
    name: def.name,
    label: def.name,
    description: def.description,
    parameters: structuredClone(def.inputSchema) as unknown as ToolDefinition['parameters'],
    execute: async (callId, args) => {
      const binding = getBinding();
      if (!binding) {
        return { content: [{ type: 'text', text: 'Tool runtime binding is inactive' }], isError: true, details: {} };
      }
      const result = await binding.callTool({ callId, name: def.name, args });
      return {
        content: [{ type: 'text', text: result.ok ? result.content : result.code }],
        isError: !result.ok,
        details: { ok: result.ok },
      };
    },
  };
}

export class PiRunner implements AgentRunner {
  readonly kind = 'pi' as const;
  readonly legacyKind = 'builtin-pi' as const;
  readonly #connections: RunnerConnections;
  readonly #dataDir: string;
  readonly #mcpServers: readonly PiMcpServerConfig[] | ((opts: StartOptions) => readonly PiMcpServerConfig[]);
  readonly #onCompleteTask?: PiRunnerOptions['onCompleteTask'];

  constructor(connections: RunnerConnections, options: PiRunnerOptions = {}) {
    this.#connections = structuredClone(connections);
    this.#dataDir = options.dataDir ?? join(tmpdir(), 'ai-room-pi');
    this.#mcpServers = typeof options.mcpServers === 'function'
      ? options.mcpServers
      : (options.mcpServers ? structuredClone(options.mcpServers) : []);
    this.#onCompleteTask = options.onCompleteTask;
  }

  capabilities(): RunnerCapabilities {
    return {
      resume: true,
      cancel: true,
      streamingToolOutput: true,
      nativeHarnessTools: true,
      reportsContext: true,
    };
  }

  async preflight(config: ModelConfig): Promise<{ ok: boolean; error?: string }> {
    if (config.provider === 'demo') return { ok: false, error: 'PiRunner requires openai or anthropic provider' };
    if (!this.#connections[config.provider]?.apiKey) return { ok: false, error: 'Missing explicit provider credential' };
    if (!config.modelId.trim()) return { ok: false, error: 'Model ID required' };
    return { ok: true };
  }

  /** @deprecated Use preflight outside the runner loop. */
  healthCheck(config: ModelConfig) {
    return this.preflight(config);
  }

  async start(opts: StartOptions): Promise<RunHandle> {
    return this.#openSession(opts);
  }

  async resume(opts: StartOptions, ref: string): Promise<RunHandle> {
    if (!ref || !ref.trim()) throw new Error('Pi session reference is required');
    if (!existsSync(ref)) throw new Error(`Pi session file not found: ${ref}`);
    return this.#openSession(opts, ref);
  }

  async #openSession(opts: StartOptions, resumeRef?: string): Promise<RunHandle> {
    const sdk = await loadPiSdk();
    const piAi = await loadPiAi();
    const {
      createAgentSession, createMcpExtension, DefaultResourceLoader,
      ModelRuntime, SessionManager, SettingsManager, createEditToolDefinition, createWriteToolDefinition,
    } = sdk;

    const modelConfig = opts.modelConfig ?? { provider: opts.session.provider, modelId: opts.session.modelId };
    if (modelConfig.provider === 'demo') {
      return this.#createUnavailableHandle(opts, 'PiRunner does not support demo provider');
    }
    const connection = this.#connections[modelConfig.provider];
    if (!connection?.apiKey || !modelConfig.modelId.trim()) {
      return this.#createUnavailableHandle(opts, 'Missing explicit provider credential or model ID');
    }

    const piRoot = join(this.#dataDir, 'pi');
    const agentDir = join(piRoot, 'agent');
    const sessionDir = join(piRoot, 'sessions');
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(sessionDir, { recursive: true });

    const modelRuntime = await ModelRuntime.create({
      authPath: join(agentDir, 'auth.json'),
      modelsPath: null,
      refreshOnCreate: false,
    });

    const model = await this.#registerAndResolveModel(modelRuntime, modelConfig, connection);
    if (!model) {
      return this.#createUnavailableHandle(opts, `Model not available: ${modelConfig.provider}/${modelConfig.modelId}`);
    }

    const sessionManager = resumeRef
      ? SessionManager.open(resumeRef, sessionDir)
      : SessionManager.create(opts.cwd, sessionDir);

    if (!resumeRef && opts.initialHistory?.length) {
      seedHistoryIntoSessionManager(sessionManager, opts.initialHistory, model);
    }

    const settingsManager = SettingsManager.inMemory(
      { compaction: { enabled: true }, retry: { enabled: false } },
      { projectTrusted: false },
    );

    const requestedHarness = new Set([...opts.harnessTools, ...opts.role.harnessTools]);
    const customTools: ToolDefinition[] = [];
    if (requestedHarness.has('complete_task')) {
      customTools.push(await createCompleteTaskDefinition(this.#onCompleteTask));
    }

    const editBaselines = new Map<string, string>();
    if (opts.writeWorkspaceFile && opts.nativeWorkspaceTools !== false) {
      const commit = opts.writeWorkspaceFile;
      const writeTool = createWriteToolDefinition(opts.cwd, { operations: {
        async mkdir() { /* The journaled writer creates parents after validating the path. */ },
        async writeFile(file, content) { commit(file, content); },
      } });
      const editTool = createEditToolDefinition(opts.cwd, { operations: {
        access: file => access(file, constants.R_OK | constants.W_OK),
        async readFile(file) {
          const data = await readFile(file);
          editBaselines.set(file, createHash('sha256').update(data).digest('hex'));
          return data;
        },
        async writeFile(file, content) {
          const baseline = editBaselines.get(file);
          editBaselines.delete(file);
          commit(file, content, baseline);
        },
      } });
      // The SDK accepts heterogeneous tools but its public array erases each schema.
      customTools.push(writeTool as unknown as ToolDefinition, editTool as unknown as ToolDefinition);
    }

    // Per-turn mutable state shared between event listener, tool_call interceptor, and streamFn budget guard.
    const maxSteps = opts.budget?.maxSteps ?? Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) {
      throw new Error('Model-step budget must be a positive integer');
    }
    const maxTokens = opts.budget?.maxTokens;
    let disposed = false;
    let activeTurn: { done: Promise<void>; cancel: () => Promise<void> } | undefined;
    let turnBinding: ReturnType<RunnerToolRuntime['bind']> | undefined;
    let extApi: ExtensionAPI | undefined;
    const registeredRuntimeTools = new Set<string>();
    const deniedCalls = new Set<string>();
    const pendingDiffs = new Map<string, PendingDiff>();
    const toolOutputLen = new Map<string, number>();

    let turnSteps = 0;
    let turnInputTokens = 0;
    let turnOutputTokens = 0;
    let turnCacheRead = 0;
    let lastStepContextTokens = 0;
    let finalAssistant: AssistantMessage | undefined;
    let omittedTail = '';
    let turnText = '';
    let budgetReason: 'max_steps' | 'max_tokens' | undefined;
    let cancelRequested = false;

    const extensionFactories: NonNullable<ConstructorParameters<typeof DefaultResourceLoader>[0]['extensionFactories']> = [
      (pi) => {
        extApi = pi;
        pi.on('tool_call', async (event) => {
          if (cancelRequested || budgetReason) {
            return { block: true, reason: 'Turn is already ending' };
          }
          const { request, diff } = buildPermissionRequest(event.toolName, event.input, opts.cwd);
          if (!request) return undefined;
          let decision: PermissionDecision;
          try {
            decision = await opts.permissionGate(request);
          } catch {
            decision = 'deny';
          }
          if (decision !== 'allow') {
            deniedCalls.add(event.toolCallId);
            const userReason = typeof decision === 'object' && decision && decision.reason ? decision.reason : undefined;
            return {
              block: true,
              reason: userReason
                ? `Permission denied by AI ROOM Broker for ${event.toolName}: ${userReason}`
                : `Permission denied by AI ROOM Broker for ${event.toolName}. Try a different approach or explain the block to the user.`,
            };
          }
          if (diff) pendingDiffs.set(event.toolCallId, diff);
          return undefined;
        });
      },
    ];

    const activeMcpServers = typeof this.#mcpServers === 'function'
      ? this.#mcpServers(opts)
      : this.#mcpServers;

    if (activeMcpServers.length > 0) {
      const mcpEntries: McpServerEntry[] = activeMcpServers.map(srv => ({
        name: srv.name,
        source: 'ai-room',
        config: {
          ...(srv.command
            ? {
                command: srv.command,
                args: srv.args ? [...srv.args] : undefined,
                env: buildScrubbedChildEnv(srv.env, Object.keys(srv.env ?? {})),
                cwd: srv.cwd,
              }
            : {}),
          ...(srv.url ? { url: srv.url, headers: srv.headers ? { ...srv.headers } : undefined } : {}),
          exposure: srv.exposure ?? 'direct',
        } as McpServerEntry['config'],
      }));
      extensionFactories.push(createMcpExtension({
        loadConfig: () => ({ servers: mcpEntries, autoEnableCodemode: false, errors: [] }),
        logPath: join(agentDir, 'mcp.log'),
        startupWaitMs: 5_000,
      }));
      const directPrefixes = activeMcpServers
        .filter(srv => (srv.exposure ?? 'direct') === 'direct')
        .map(srv => `mcp__${srv.name.replace(/[^A-Za-z0-9_]/g, '_')}__`);
      if (directPrefixes.length > 0) {
        extensionFactories.push((pi) => {
          pi.on('before_agent_start', () => {
            const active = new Set(pi.getActiveTools());
            const discovered = pi.getAllTools()
              .map(t => t.name)
              .filter(name => directPrefixes.some(prefix => name.startsWith(prefix)));
            if (discovered.some(name => !active.has(name))) {
              pi.setActiveTools([...active, ...discovered]);
            }
          });
        });
      }
    }

    const resourceLoader = new DefaultResourceLoader({
      cwd: opts.cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: opts.systemPrompt,
      extensionFactories,
    });
    await resourceLoader.reload();

    const hasMcp = activeMcpServers.length > 0;
    const suppressAllTools = !hasMcp && Boolean(opts.toolRuntime) && requestedHarness.size === 0 &&
      (opts.role.engine === 'pi' || opts.nativeWorkspaceTools === false);
    const baseTools = opts.nativeWorkspaceTools === false ? []
      : opts.role.engine === 'readonly' ? ['read', 'grep', 'find', 'ls'] : ['read', 'bash', 'edit', 'write'];
    const mcpGlob = hasMcp ? ['mcp__*'] : [];
    const initialTools = suppressAllTools
      ? []
      : [...new Set([...baseTools, ...requestedHarness, ...mcpGlob])];

    const { session } = await createAgentSession({
      cwd: opts.cwd,
      agentDir,
      modelRuntime,
      model,
      thinkingLevel: mapThinkingLevel(modelConfig.reasoningEffort),
      settingsManager,
      resourceLoader,
      sessionManager,
      ...(suppressAllTools ? { noTools: 'all' as const } : { tools: initialTools }),
      customTools,
    });
    await session.bindExtensions({});

    // Wrap agent.streamFunction to enforce maxSteps/maxTokens before HTTP dispatch,
    // forward maxTokens/temperature, and notify optional Harness toolRuntime step counter.
    const origStreamFn = session.agent.streamFunction;
    const wrappedStreamFn: typeof origStreamFn = async (selectedModel, context, streamOpts) => {
      if (cancelRequested) {
        return createAbortedStream(piAi, selectedModel, 'Cancelled');
      }
      if (turnSteps >= maxSteps) {
        budgetReason = 'max_steps';
        void session.abort();
        return createAbortedStream(piAi, selectedModel, 'Model-step budget exhausted');
      }
      if (maxTokens !== undefined && (turnInputTokens + turnOutputTokens) >= maxTokens) {
        budgetReason = 'max_tokens';
        void session.abort();
        return createAbortedStream(piAi, selectedModel, 'Token budget exhausted');
      }
      try {
        turnBinding?.beginModelStep();
      } catch {
        budgetReason = 'max_steps';
        void session.abort();
        return createAbortedStream(piAi, selectedModel, 'Model-step budget exhausted');
      }
      turnSteps++;
      return origStreamFn(selectedModel, context, {
        ...streamOpts,
        ...(modelConfig.maxTokens ? { maxTokens: modelConfig.maxTokens } : {}),
        ...(modelConfig.temperature !== undefined ? { temperature: modelConfig.temperature } : {}),
      });
    };
    session.agent.streamFunction = wrappedStreamFn;

    const unsubscribe = session.subscribe((ev) => {
      if (ev.type === 'compaction_start') {
        opts.emit({ type: 'compaction.start', reason: ev.reason });
        return;
      }
      if (ev.type === 'compaction_end') {
        const res = ev.result as { summary?: string; tokensBefore?: number } | undefined;
        const afterTokens = session.getContextUsage()?.tokens ?? undefined;
        opts.emit({
          type: 'compaction.end',
          reason: ev.reason,
          ok: !ev.aborted && !ev.errorMessage,
          ...(typeof res?.tokensBefore === 'number' ? { tokensBefore: res.tokensBefore } : {}),
          ...(typeof afterTokens === 'number' ? { tokensAfter: afterTokens } : {}),
          ...(typeof res?.summary === 'string' && res.summary ? { summary: res.summary.slice(0, 600) } : {}),
          ...(ev.errorMessage ? { error: ev.errorMessage } : {}),
        });
        return;
      }
      if (!activeTurn) return;
      if (ev.type === 'message_update') {
        const ae = ev.assistantMessageEvent;
        if (ae.type === 'text_delta') {
          if (cancelRequested || budgetReason) return;
          turnText += ae.delta;
          opts.emit({ type: 'text.delta', text: ae.delta });
        } else if (ae.type === 'thinking_delta') {
          if (cancelRequested || budgetReason) return;
          opts.emit({ type: 'thinking.delta', text: ae.delta });
        }
      } else if (ev.type === 'tool_execution_start') {
        toolOutputLen.set(ev.toolCallId, 0);
        opts.emit({
          type: 'tool.start',
          callId: ev.toolCallId,
          tool: ev.toolName,
          title: formatToolTitle(ev.toolName, ev.args),
          input: ev.args,
        });
      } else if (ev.type === 'tool_execution_update') {
        const fullText = extractResultText(ev.partialResult);
        const prev = toolOutputLen.get(ev.toolCallId) ?? 0;
        if (fullText.length > prev) {
          toolOutputLen.set(ev.toolCallId, fullText.length);
          opts.emit({ type: 'tool.output', callId: ev.toolCallId, chunk: fullText.slice(prev) });
        }
      } else if (ev.type === 'tool_execution_end') {
        toolOutputLen.delete(ev.toolCallId);
        const denied = deniedCalls.delete(ev.toolCallId);
        const diff = pendingDiffs.get(ev.toolCallId);
        pendingDiffs.delete(ev.toolCallId);
        const summary = denied ? 'denied' : (ev.isError ? extractResultText(ev.result).slice(0, 200) || 'error' : undefined);
        opts.emit({
          type: 'tool.end',
          callId: ev.toolCallId,
          ok: !ev.isError && !denied,
          ...(summary ? { summary } : {}),
        });
        if (!ev.isError && !denied && diff) {
          const finalAfter = diff.applied ? (readExistingFile(opts.cwd, diff.path) ?? diff.after) : diff.after;
          opts.emit({
            type: 'file.diff',
            path: diff.path,
            ...(diff.before !== undefined ? { before: diff.before } : {}),
            after: finalAfter,
            applied: diff.applied,
          });
        }
      } else if (ev.type === 'turn_end' && ev.message.role === 'assistant') {
        finalAssistant = ev.message;
        const usage = ev.message.usage;
        const stepIn = usage.input + usage.cacheRead + usage.cacheWrite;
        turnInputTokens += stepIn;
        turnOutputTokens += usage.output;
        turnCacheRead += usage.cacheRead || 0;
        lastStepContextTokens = stepIn + usage.output;
        if (maxTokens !== undefined && (turnInputTokens + turnOutputTokens) >= maxTokens) {
          budgetReason = 'max_tokens';
        }
      }
    });

    const syncRuntimeTools = () => {
      if (!turnBinding || !extApi) return;
      const added: string[] = [];
      for (const def of turnBinding.definitions) {
        if (registeredRuntimeTools.has(def.name)) continue;
        extApi.registerTool(adaptToolRuntimeDefinition(def, () => turnBinding));
        registeredRuntimeTools.add(def.name);
        added.push(def.name);
      }
      if (added.length > 0) {
        session.setActiveToolsByName([...new Set([...session.getActiveToolNames(), ...added])]);
      }
    };

    const runCancel = async () => {
      cancelRequested = true;
      await session.abort();
      await activeTurn?.done;
    };

    return {
      engineSessionRef: () => session.sessionFile ?? session.sessionId,
      compact: async (instructions?: string) => {
        if (disposed) throw new Error('Runner session is disposed');
        if (activeTurn) throw new Error('会话运行中，无法手动压缩上下文');
        const before = session.getContextUsage()?.tokens ?? undefined;
        const result = await session.compact(instructions);
        const after = session.getContextUsage()?.tokens ?? undefined;
        const res = result as { summary?: string; tokensBefore?: number } | undefined;
        return {
          summary: typeof res?.summary === 'string' ? res.summary : '',
          tokensBefore: typeof res?.tokensBefore === 'number' ? res.tokensBefore : before,
          tokensAfter: typeof after === 'number' ? after : undefined,
        };
      },
      cancel: runCancel,
      dispose: async () => {
        if (disposed) return;
        disposed = true;
        try {
          await runCancel();
        } finally {
          unsubscribe();
          try {
            if (session.extensionRunner?.hasHandlers?.('session_shutdown')) {
              await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
            }
          } finally {
            session.dispose();
          }
        }
      },
      steer: async text=>{
        if(disposed||!activeTurn||!session.isStreaming)throw new Error('当前引擎尚未就绪，请稍后重试');
        await session.steer(text);
      },
      prompt: async ({ text, attachments }) => {
        if (disposed) throw new Error('Runner session is disposed');
        if (activeTurn) throw new Error('Runner session already has an active turn');

        turnSteps = 0;
        turnInputTokens = 0;
        turnOutputTokens = 0;
        turnCacheRead = 0;
        lastStepContextTokens = 0;
        finalAssistant = undefined;
        turnText = '';
        budgetReason = undefined;
        cancelRequested = false;
        deniedCalls.clear();
        pendingDiffs.clear();
        toolOutputLen.clear();
        editBaselines.clear();

        turnBinding = opts.toolRuntime?.bind();
        syncRuntimeTools();

        const { promptText, images } = formatPromptWithAttachments(text, attachments);
        const prompt = omittedTail ? `上次输出末尾（仅供衔接）：\n${omittedTail}\n\n${promptText}` : promptText;
        omittedTail = '';
        const execute = (async () => {
          let runError: unknown;
          try {
            await session.prompt(prompt, {
              expandPromptTemplates: false,
              ...(images.length > 0 ? { images } : {}),
            });
          } catch (error) {
            runError = error;
          } finally {
            turnBinding = undefined;
          }

          const emitUsage = (alwaysEmit = false) => {
            if (!alwaysEmit && turnInputTokens === 0 && turnOutputTokens === 0) return;
            const contextMax = model.contextWindow || 128_000;
            const reportedCtx = session.getContextUsage()?.tokens;
            // Distinguish true active context occupancy (single latest step / Pi projection) from cumulative turn spend.
            const contextUsed = typeof reportedCtx === 'number' && reportedCtx > 0
              ? reportedCtx
              : reportedCtx === null ? undefined : lastStepContextTokens;
            opts.emit({
              type: 'usage',
              inputTokens: turnInputTokens,
              outputTokens: turnOutputTokens,
              ...(turnCacheRead > 0 ? { cacheReadTokens: turnCacheRead } : {}),
              contextUsed,
              contextMax,
            });
          };

          // Pi may drop a length-stopped assistant from its projection while attempting
          // overflow recovery. Use the actual turn end instead of an older assistant.
          const projected = [...session.messages].reverse().find((m): m is AssistantMessage => m.role === 'assistant');
          const lastAssistant = finalAssistant ?? projected;
          if (lastAssistant?.stopReason === 'length' && projected?.timestamp !== lastAssistant.timestamp) {
            omittedTail = turnText.slice(-2400);
          }
          if (cancelRequested) {
            emitUsage();
            opts.emit({ type: 'done', stopReason: 'cancelled' });
            return;
          }
          if (budgetReason) {
            emitUsage();
            opts.emit({ type: 'done', stopReason: 'budget', budgetReason });
            return;
          }
          if (runError || !lastAssistant || lastAssistant.stopReason === 'error') {
            const msg = runError instanceof Error ? runError.message : (lastAssistant?.errorMessage || 'Pi execution failed');
            opts.emit({ type: 'error', message: msg, retryable: false });
            opts.emit({ type: 'done', stopReason: 'error', errorCode: 'engine_failed' });
            return;
          }
          emitUsage(true);
          if (turnText.length > 0) {
            opts.emit({ type: 'text.done', text: turnText });
          }
          opts.emit({
            type: 'done',
            stopReason: 'end_turn',
            ...(lastAssistant.stopReason === 'length' ? { finishReason: 'length' } : {}),
          });
        })();

        activeTurn = { done: execute, cancel: runCancel };
        try {
          await execute;
        } finally {
          activeTurn = undefined;
        }
      },
    };
  }

  async #registerAndResolveModel(
    modelRuntime: ModelRuntime,
    modelConfig: ModelConfig,
    connection: { readonly apiKey: string; readonly baseUrl?: string },
  ) {
    const isMagpie = modelConfig.provider === 'openai' && isMagpieGateway(connection.baseUrl);
    const providerId = isMagpie ? 'magpie' : modelConfig.provider;
    const desiredApi = modelConfig.provider === 'anthropic'
      ? 'anthropic-messages' as const
      : (modelConfig.apiFormat === 'chat' ? 'openai-completions' as const : 'openai-responses' as const);

    const existing = modelRuntime.getModel(providerId, modelConfig.modelId);
    if (existing && existing.api === desiredApi && !isMagpie) {
      modelRuntime.registerProvider(providerId, {
        ...(connection.baseUrl ? { baseUrl: connection.baseUrl } : {}),
        apiKey: connection.apiKey,
      });
      return modelRuntime.getModel(providerId, modelConfig.modelId);
    }

    const magpieCatalog = isMagpie && connection.baseUrl
      ? await fetchMagpieCatalog(connection.baseUrl, connection.apiKey)
      : [];
    const matched = magpieCatalog.find(item => item.id === modelConfig.modelId);
    const wantsReasoning = Boolean(modelConfig.reasoningEffort && modelConfig.reasoningEffort !== 'none');

    const customEntry: ProviderModelConfig = {
      type: 'chat',
      id: modelConfig.modelId,
      name: matched?.name ?? existing?.name ?? modelConfig.modelId,
      api: desiredApi,
      reasoning: wantsReasoning || matched?.reasoning || existing?.reasoning || false,
      input: matched?.input ?? existing?.input ?? ['text', 'image'],
      cost: existing?.cost ?? { ...DEFAULT_COST },
      contextWindow: modelConfig.contextWindow ?? matched?.contextWindow ?? existing?.contextWindow ?? 128_000,
      maxTokens: modelConfig.maxTokens ?? matched?.maxTokens ?? existing?.maxTokens ?? 16_384,
      ...(existing?.thinkingLevelMap ? { thinkingLevelMap: existing.thinkingLevelMap } : {}),
      ...(existing?.compat ? { compat: existing.compat } : {}),
    };

    const extraEntries: ProviderModelConfig[] = magpieCatalog
      .filter(item => item.id !== modelConfig.modelId)
      .map(item => ({
        type: 'chat',
        id: item.id,
        name: item.name,
        api: desiredApi,
        reasoning: item.reasoning,
        input: item.input,
        cost: { ...DEFAULT_COST },
        contextWindow: item.contextWindow,
        maxTokens: item.maxTokens,
      }));

    modelRuntime.registerProvider(providerId, {
      ...(isMagpie ? { name: 'Magpie' } : {}),
      ...(connection.baseUrl ? { baseUrl: connection.baseUrl } : {}),
      apiKey: connection.apiKey,
      api: desiredApi,
      models: [customEntry, ...extraEntries],
    });
    return modelRuntime.getModel(providerId, modelConfig.modelId);
  }

  #createUnavailableHandle(opts: StartOptions, reason: string): RunHandle {
    let disposed = false;
    return {
      engineSessionRef: () => undefined,
      cancel: async () => {},
      dispose: async () => { disposed = true; },
      prompt: async () => {
        if (disposed) throw new Error('Runner session is disposed');
        opts.emit({ type: 'error', message: reason, retryable: false });
        opts.emit({ type: 'done', stopReason: 'error', errorCode: 'model_unavailable' });
      },
    };
  }
}

function formatPromptWithAttachments(text: string, attachments?: readonly Attachment[]) {
  if (!attachments?.length) return { promptText: text, images: [] as ImageContent[] };
  const images: ImageContent[] = [];
  const refs: string[] = [];
  for (const item of attachments) {
    if (item.mimeType.startsWith('image/') && item.dataBase64) {
      images.push({ type: 'image', data: item.dataBase64, mimeType: item.mimeType });
    } else {
      refs.push(`[attachment: ${item.name} (${item.mimeType})${item.path ? ` · ${item.path}` : ''}]`);
    }
  }
  return {
    promptText: refs.length ? [text, ...refs].join('\n') : text,
    images,
  };
}

function createAbortedStream(piAi: PiAi, model: NonNullable<ReturnType<ModelRuntime['getModel']>>, message: string) {
  const stream = piAi.createAssistantMessageEventStream();
  queueMicrotask(() => {
    const abortedMessage: AssistantMessage = {
      role: 'assistant',
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      stopReason: 'aborted',
      errorMessage: message,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...DEFAULT_COST, total: 0 } },
      timestamp: Date.now(),
    };
    stream.push({ type: 'error', reason: 'aborted', error: abortedMessage });
  });
  return stream;
}
