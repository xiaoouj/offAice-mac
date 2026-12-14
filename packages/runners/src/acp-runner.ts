import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { Readable, Writable } from 'node:stream';
import { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
import type {
  AgentEvent, AgentRunner, Attachment, EngineKind, ModelConfig, PermissionDecision, PermissionRequest,
  RunHandle, RunnerCapabilities, StartOptions,
} from '@ai-room/contracts';
import { resolveCliBinary } from './cli-detect.ts';
import type { RunnerConnections } from './config.ts';

/** An MCP server injected into ACP `session/new` (harness tools reach ACP engines through MCP). */
export interface AcpMcpServerConfig {
  readonly name: string;
  readonly command?: string;
  readonly args?: string[];
  readonly env?: Record<string, string>;
  readonly type?: 'stdio' | 'http' | 'sse';
  readonly url?: string;
  readonly headers?: Record<string, string>;
}

export interface AcpRunnerOptions {
  /** EngineKind identity this ACP runner represents (defaults to 'acp:claude'). */
  readonly engineKind?: EngineKind;
  /** Root for per-session Claude gateway state. Never share the user's login profile with a gateway. */
  readonly claudeDataDir?: string;
  /** Override the command used to launch the adapter. */
  readonly command?: string;
  readonly args?: string[];
  /** Extra env explicitly injected for the adapter process (overrides allowlisted host env). */
  readonly env?: Record<string, string>;
  /** Additional host env variable names allowed through the scrubbed child-process allowlist. */
  readonly envAllow?: readonly string[];
  /** Optional custom provider-to-env mapper for non-Claude ACP adapters. */
  readonly envMapper?: (connections: RunnerConnections, modelConfig?: ModelConfig) => Record<string, string>;
  /** MCP servers exposed to the ACP session (static list or per-session resolver). */
  readonly mcpServers?: readonly AcpMcpServerConfig[] | ((opts: StartOptions) => readonly AcpMcpServerConfig[]);
}

/** Minimal host environment variables safe to forward to external CLI / ACP child processes. */
export const BASE_CHILD_ENV_ALLOWLIST: readonly string[] = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'COLORTERM', 'TZ',
  'TMPDIR', 'TEMP', 'TMP',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC',
  'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'PATHEXT', 'WINDIR',
];

/**
 * Build a scrubbed child environment from `sourceEnv` using an explicit allowlist, then overlay
 * caller-supplied `extra` variables. Prevents leaking unrelated host secrets into external CLIs.
 */
export function buildScrubbedChildEnv(
  extra?: Record<string, string>,
  envAllow?: readonly string[],
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const allow = new Set<string>(BASE_CHILD_ENV_ALLOWLIST);
  if (envAllow) {
    for (const key of envAllow) {
      if (key) allow.add(key);
    }
  }
  const scrubbed: Record<string, string> = {};
  for (const key of allow) {
    const value = sourceEnv[key];
    if (typeof value === 'string') scrubbed[key] = value;
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (typeof value === 'string') scrubbed[key] = value;
    }
  }
  return scrubbed;
}

// Tools whose names map to a command / file-write permission (Claude Code built-ins + ACP variants).
const COMMAND_TOOLS = new Set(['bash', 'bash_output', 'shell', 'Bash', 'run_command']);
const FILE_WRITE_TOOLS = new Set(['write', 'Write', 'edit', 'Edit', 'str_replace_editor', 'MultiEdit', 'NotebookEdit']);

/** Map provider connections into an ACP adapter's env. Empty baseUrl => use the user's own CLI login. */
function buildAdapterEnv(
  engineKind: EngineKind,
  connections: RunnerConnections,
  modelConfig: ModelConfig | undefined,
  extra: Record<string, string> | undefined,
  envMapper?: (connections: RunnerConnections, modelConfig?: ModelConfig) => Record<string, string>,
): Record<string, string> {
  if (envMapper) return { ...envMapper(connections, modelConfig), ...extra };
  const env: Record<string, string> = {};
  const conn = modelConfig && modelConfig.provider !== 'demo'
    ? connections[modelConfig.provider as 'openai' | 'anthropic']
    : undefined;
  const base = conn?.baseUrl?.trim();
  const key = conn?.apiKey?.trim();
  if (engineKind === 'acp:claude') {
    if (base) env.ANTHROPIC_BASE_URL = base;
    if (key) {
      env.ANTHROPIC_AUTH_TOKEN = key;
      env.ANTHROPIC_API_KEY = key;
    }
    // The adapter resets its selection during session/new. Set the requested
    // model both at startup and on the ACP session, never rewrite other aliases.
    const selected = modelConfig?.modelId?.trim();
    if (selected && selected !== 'default') env.ANTHROPIC_MODEL = selected;
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  } else if (engineKind === 'acp:gemini') {
    env.GEMINI_CLI_TRUST_WORKSPACE = 'true';
    if (base) env.OPENAI_BASE_URL = base;
    if (key) {
      env.GEMINI_API_KEY = key;
      env.OPENAI_API_KEY = key;
    }
  } else if (modelConfig?.provider === 'openai') {
    if (base) env.OPENAI_BASE_URL = base;
    if (key) env.OPENAI_API_KEY = key;
  } else if (modelConfig?.provider === 'anthropic') {
    if (base) env.ANTHROPIC_BASE_URL = base;
    if (key) env.ANTHROPIC_API_KEY = key;
  }
  return { ...env, ...extra };
}

function buildPermissionRequest(toolName: string, rawInput: unknown): PermissionRequest | undefined {
  const input = rawInput && typeof rawInput === 'object' ? rawInput as Record<string, unknown> : {};
  if (COMMAND_TOOLS.has(toolName)) {
    const command = typeof input.command === 'string' ? input.command : undefined;
    return { kind: 'command', tool: toolName, command };
  }
  if (FILE_WRITE_TOOLS.has(toolName)) {
    const path = typeof input.file_path === 'string' ? input.file_path
      : typeof input.path === 'string' ? String(input.path) : undefined;
    const after = typeof input.content === 'string' ? input.content
      : typeof input.new_string === 'string' ? String(input.new_string) : '';
    return {
      kind: 'file-write', tool: toolName,
      ...(path ? { paths: [path] } : {}),
      ...(path ? { diff: [{ path, after }] } : {}),
    };
  }
  if (toolName.startsWith('mcp__')) return { kind: 'other', tool: toolName };
  return undefined;
}

function contentText(content: unknown): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string')
      ? (part as { text: string }).text : '').join('');
  }
  if (typeof content === 'object' && typeof (content as { text?: unknown }).text === 'string') {
    return (content as { text: string }).text;
  }
  return '';
}

/**
 * ACP (Agent Client Protocol) engine runner. First target: Claude Code via the `claude-code-acp` adapter,
 * spawned as a stdio ACP agent. The adapter speaks the 0.14-generation wire protocol; we drive it with the
 * ClientSideConnection client and parse session updates leniently (unknown fields ignored).
 */
// ACP agents may expose the model picker via stable grouped configOptions or legacy models.
function acpCatalog(session: unknown) {
  type Option={value?:string;name?:string;options?:Option[]};
  const data=session as { configOptions?: Array<{id:string;category?:string;currentValue?:string;options?:Option[]}>;
    models?: {currentModelId?:string;availableModels?: Array<{modelId:string;name:string}>} };
  const config=data?.configOptions?.find(o=>o.category==='model'||o.id==='model');
  const models=new Map<string,string>();
  const collect=(items:Option[])=>{
    for(const item of items){
      if(Array.isArray(item.options))collect(item.options);
      else if(typeof item.value==='string'&&item.value.trim())models.set(item.value,item.name||item.value);
    }
  };
  collect(config?.options??[]);
  const configId=models.size?config?.id:undefined;
  if(!configId) for(const m of data?.models?.availableModels??[])if(m.modelId)models.set(m.modelId,m.name||m.modelId);
  const current=configId?config?.currentValue:data?.models?.currentModelId;
  return {configId,current,rows:[...models].map(([id,name])=>({id,name,isDefault:id===current}))};
}

export class AcpRunner implements AgentRunner {
  readonly kind: EngineKind;
  readonly legacyKind = 'external-cli-isolated' as const;
  readonly #connections: RunnerConnections;
  readonly #options: AcpRunnerOptions;

  constructor(connections: RunnerConnections, options: AcpRunnerOptions = {}) {
    this.kind = options.engineKind ?? 'acp:claude';
    this.#connections = structuredClone(connections);
    this.#options = options;
  }

  capabilities(): RunnerCapabilities {
    return {
      resume: true,
      cancel: true,
      streamingToolOutput: false,
      nativeHarnessTools: false,
      reportsContext: false,
    };
  }

  async preflight(config: ModelConfig): Promise<{ ok: boolean; error?: string }> {
    if (config.provider === 'demo') return { ok: false, error: `AcpRunner (${this.kind}) requires a real CLI login or configured provider gateway` };
    // An empty base URL is valid: the adapter then uses the user's own CLI login.
    try {
      this.#adapterCommand();
      return { ok: true };
    } catch {
      return { ok: false, error: `ACP adapter for ${this.kind} is unavailable` };
    }
  }

  /** @deprecated Use preflight outside the runner loop. */
  healthCheck(config: ModelConfig) {
    return this.preflight(config);
  }

  async start(opts: StartOptions): Promise<RunHandle> {
    return this.#openSession(opts);
  }

  async resume(opts: StartOptions, ref: string): Promise<RunHandle> {
    if (!ref || !ref.trim()) throw new Error('ACP session reference is required');
    return this.#openSession(opts, ref);
  }

  #adapterCommand(opts?: StartOptions): { command: string; args: string[] } {
    const envVar = `AI_ROOM_${this.kind.replace(/[^a-z0-9]/gi, '_').toUpperCase()}_BIN`;
    const override = this.#options.command ?? process.env[envVar];
    const baseArgs = [...(this.#options.args ?? [])];
    if (override) return { command: override, args: baseArgs };
    if (this.kind === 'acp:claude') {
      const require = createRequire(import.meta.url);
      const entry = require.resolve('@zed-industries/claude-code-acp/dist/index.js');
      return { command: process.execPath, args: [entry, ...baseArgs] };
    }
    if (this.kind === 'acp:gemini') {
      const resolved = resolveCliBinary('gemini');
      if (!resolved.binaryPath) throw new Error('未检测到本机 gemini CLI，请安装 Gemini CLI 或设置 AI_ROOM_ACP_GEMINI_BIN');
      const approvalMode = opts && (opts.role.engine === 'readonly' || opts.session.origin === 'room')
        ? 'plan'
        : opts && (opts.session.permission === 'auto-edit' || opts.session.permission === 'full-auto')
          ? 'auto_edit'
          : 'default';
      const modelId = opts?.modelConfig?.modelId?.trim();
      const geminiArgs = ['--acp', '--approval-mode', approvalMode, ...(modelId ? ['-m', modelId] : []), ...baseArgs];
      return { command: resolved.binaryPath, args: geminiArgs };
    }
    if (this.kind === 'acp:opencode') {
      const resolved = resolveCliBinary('opencode');
      if (!resolved.binaryPath) throw new Error('未检测到本机 opencode CLI，请安装 OpenCode CLI 或设置 AI_ROOM_ACP_OPENCODE_BIN');
      return { command: resolved.binaryPath, args: ['acp', ...baseArgs] };
    }
    throw new Error(`未配置 ${this.kind} 的 ACP 命令（请在设置 → 引擎配置中填写自定义 ACP 命令，或设置 ${envVar}）`);
  }

  /** Open an empty, temporary ACP session to discover its selector. No prompt, MCP, or user workspace. */
  async listModels(config:ModelConfig) {
    const {command,args}=this.#adapterCommand();
    const env=buildAdapterEnv(this.kind,this.#connections,config,this.#options.env,this.#options.envMapper);
    const cwd=mkdtempSync(join(tmpdir(),'ai-room-models-'));
    const child=spawn(command,args,{cwd,stdio:['pipe','pipe','pipe'],env:buildScrubbedChildEnv(env,this.#options.envAllow)});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await once(child,'spawn');
      child.stderr.resume();
      const stream=ndJsonStream(Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>);
      const conn=new ClientSideConnection(()=>({
        async sessionUpdate(){},
        async requestPermission(){return {outcome:{outcome:'cancelled' as const}}},
      }),stream);
      const fetch=async()=>{
        await conn.initialize({protocolVersion:PROTOCOL_VERSION,
          clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}});
        const session=await conn.newSession({cwd,mcpServers:[]});
        return acpCatalog(session).rows;
      };
      return await Promise.race([fetch(),once(child,'exit').then(()=>{throw new Error('ACP 桥接提前退出，无法读取型号')}),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('读取 ACP 工位型号超时')),12000);
      })]);
    } finally {
      clearTimeout(timer);
      child.stdin.end();
      if(child.pid && child.exitCode===null && child.signalCode===null){
        child.kill('SIGTERM');
        setTimeout(()=>{if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL')},1200).unref();
      }
      rmSync(cwd,{recursive:true,force:true,maxRetries:2});
    }
  }

  async #openSession(opts: StartOptions, resumeRef?: string): Promise<RunHandle> {
    const env = buildAdapterEnv(this.kind, this.#connections, opts.modelConfig, this.#options.env, this.#options.envMapper);
    const claude = this.kind === 'acp:claude';
    const gateway = claude && !!env.ANTHROPIC_BASE_URL;
    const selected = opts.modelConfig?.modelId?.trim();
    if (gateway && (!selected || selected === 'default')) {
      return this.#unavailableHandle(opts, '请为 Claude Code 网关选择具体型号，不能使用本机登录的默认型号');
    }
    let child: ChildProcessWithoutNullStreams;
    let scratch: string | undefined;
    const cleanScratch = () => {
      if (!scratch) return;
      const path = scratch;
      scratch = undefined;
      // The SDK grandchild can finish writing its log just after ACP exits.
      setTimeout(() => {
        try { rmSync(path, { recursive:true, force:true, maxRetries:3 }); } catch { /* best effort for an OS temp dir */ }
      }, 500).unref();
    };
    try {
      const { command, args } = this.#adapterCommand(opts);
      if (opts.unattended && process.platform!=='darwin') throw new Error('当前平台未启用 ACP 只读隔离');
      const jailed = Boolean(opts.unattended);
      let privateRoot: string | undefined;
      if (claude && (gateway || jailed)) {
        if (gateway && this.#options.claudeDataDir) {
          const slot = createHash('sha256').update(JSON.stringify([opts.session.id, opts.session.serviceId,
            env.ANTHROPIC_BASE_URL, selected, jailed])).digest('hex');
          const root = join(this.#options.claudeDataDir, 'claude-gateway', slot);
          mkdirSync(root, {recursive:true, mode:0o700});
          privateRoot = realpathSync(root);
        } else {
          scratch = privateRoot = realpathSync(mkdtempSync(join(tmpdir(), 'ai-room-claude-')));
        }
        // ACP needs its own diagnostics and SDK state, not write access to the project.
        env.TMPDIR = env.CLAUDE_CODE_TMPDIR = privateRoot;
        env.CLAUDE_CODE_DEBUG_LOGS_DIR = join(privateRoot, 'debug');
        if (gateway) {
          env.HOME = env.USERPROFILE = privateRoot;
          env.CLAUDE_CONFIG_DIR = join(privateRoot, '.claude');
        }
      }
      const writable = privateRoot ? ` (subpath ${JSON.stringify(privateRoot)})` : '';
      const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null")${writable})`;
      child = spawn(jailed ? '/usr/bin/sandbox-exec' : command, jailed ? ['-p',profile,command,...args] : args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: buildScrubbedChildEnv(env, this.#options.envAllow),
      });
      child.once('close', cleanScratch);
      await once(child, 'spawn');
    } catch (error) {
      cleanScratch();
      return this.#unavailableHandle(opts, `ACP adapter failed to start: ${(error as Error)?.message ?? error}`);
    }
    child.stderr.resume();
    // ACP may exit without sending a JSON-RPC error, including during session/new.
    // Race every request against that exit. Remove listeners after each request.
    const waitFor = async <T>(request: Promise<T>, phase: string, timeoutMs = 0): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onExit: () => void;
      const stopped = new Promise<never>((_, reject) => {
        onExit = () => reject(new Error(`ACP 桥接在${phase}时退出，请检查工位登录、网关和型号`));
        if (child.exitCode !== null || child.signalCode !== null) onExit();
        else child.once('exit', onExit);
        if (timeoutMs) timer = setTimeout(() => reject(new Error(`ACP ${phase}超时，请检查工位连接`)), timeoutMs);
      });
      try { return await Promise.race([request, stopped]); }
      finally { clearTimeout(timer); child.off('exit', onExit!); }
    };
    const send = (e: AgentEvent) => opts.emit(e);

    let disposed = false;
    let cancelled = false;
    let turnText = '';
    let sessionId: string | undefined = resumeRef;
    let loading = Boolean(resumeRef);
    let restored = false;
    const toolTitles = new Map<string, string>();

    const client = {
      async sessionUpdate(params: unknown) {
        // session/load replays old assistant and tool events. They are already
        // present in the AI ROOM ledger and do not belong to this turn.
        if (loading) return;
        const raw = params as { update?: Record<string, unknown> } & Record<string, unknown>;
        const update = (raw.update ?? raw) as Record<string, unknown>;
        const kind = String(update.sessionUpdate ?? '');
        switch (kind) {
          case 'agent_message_chunk': {
            const text = contentText(update.content);
            if (text) { turnText += text; send({ type: 'text.delta', text }); }
            break;
          }
          case 'agent_thought_chunk':
            send({ type: 'thinking.delta', text: contentText(update.content) });
            break;
          case 'tool_call': {
            const callId = String(update.toolCallId ?? update.id ?? crypto.randomUUID());
            const title = String(update.title ?? update.name ?? update.toolName ?? 'tool');
            if (toolTitles.has(callId)) break;
            toolTitles.set(callId, title);
            send({ type: 'tool.start', callId, tool: title, title, input: (update.rawInput ?? update.input ?? {}) });
            break;
          }
          case 'tool_call_update': {
            const callId = String(update.toolCallId ?? update.id ?? '');
            const status = String(update.status ?? '');
            if (status === 'completed' || status === 'failed') {
              const ok = status === 'completed';
              const out = contentText(update.rawOutput) || contentText(update.content);
              if (out) send({ type: 'tool.output', callId, chunk: out });
              send({ type: 'tool.end', callId, ok, ...(!ok ? { summary: String(update.error ?? 'failed') } : {}) });
            } else if (update.rawOutput || update.content) {
              const chunk = contentText(update.rawOutput) || contentText(update.content);
              if (chunk) send({ type: 'tool.output', callId, chunk });
            }
            break;
          }
          case 'plan': {
            const entries = Array.isArray(update.entries) ? update.entries : [];
            send({ type: 'plan.update', items: entries.map((e) => {
              const entry = (e ?? {}) as Record<string, unknown>;
              return { title: String(entry.content ?? entry.title ?? ''), status: String(entry.status ?? 'pending') };
            }) });
            break;
          }
          default:
            // Unknown update kind: ignore gracefully (protocol generation skew).
            break;
        }
      },
      async requestPermission(params: unknown) {
        const p = params as { toolCall?: Record<string, unknown>; options?: Array<Record<string, unknown>> };
        const toolCall = p.toolCall ?? {};
        const tool = String(toolCall.title ?? toolCall.name ?? toolCall.toolName ?? 'tool');
        const request = buildPermissionRequest(tool, toolCall.rawInput ?? toolCall.input) ?? { kind: 'other', tool };
        let decision: PermissionDecision;
        try {
          decision = opts.unattended ? 'deny' : await opts.permissionGate(request);
        } catch {
          decision = 'deny';
        }
        const options = p.options ?? [];
        // ACP option IDs are opaque. Never infer consent from the label or position,
        // or promote a single Broker approval into a persistent grant.
        const kind = decision === 'allow' ? 'allow_once' : 'reject_once';
        const matches = options.filter(option => option.kind === kind);
        const optionId = matches[0]?.optionId;
        if (matches.length !== 1 || typeof optionId !== 'string' || !optionId.trim()
          || options.filter(option => option.optionId === optionId).length !== 1) {
          return { outcome: { outcome: 'cancelled' } };
        }
        return { outcome: { outcome: 'selected', optionId } };
      },
      async readTextFile() { throw new Error('Client FS proxy (readTextFile) is disabled by AcpRunner; use native agent tools'); },
      async writeTextFile() { throw new Error('Client FS proxy (writeTextFile) is disabled by AcpRunner; use native agent tools'); },
      async createTerminal() { throw new Error('terminal not supported by AcpRunner'); },
    };

    const stream = ndJsonStream(Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>);
    const conn = new ClientSideConnection(() => client as never, stream);

    let initResp;
    try {
      initResp = await waitFor(conn.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      }), '初始化', 30_000);
    } catch (error) {
      child.kill('SIGTERM');
      return this.#unavailableHandle(opts, `ACP adapter failed to initialize: ${(error as Error)?.message ?? error}`);
    }
    // Authenticate when the agent advertises a method (best-effort; adapter may not implement it).
    const authMethods = (initResp as { authMethods?: Array<{ id: string }> }).authMethods ?? [];
    if (!gateway && authMethods.length > 0) {
      for (const m of authMethods) {
        try { await waitFor(conn.authenticate({ methodId: m.id }), '认证', 30_000); break; } catch { /* try next / none required */ }
      }
    }

    const rawMcpServers = typeof this.#options.mcpServers === 'function'
      ? this.#options.mcpServers(opts)
      : (this.#options.mcpServers ?? []);
    const mcpServers = rawMcpServers.map(s => s.type === 'http' || s.type === 'sse'
      ? { name: s.name, type: s.type, url: s.url ?? '', headers: Object.entries(s.headers ?? {}).map(([name, value]) => ({ name, value })) }
      : { name: s.name, command: s.command ?? '', args: s.args ?? [], env: Object.entries(s.env ?? {}).map(([name, value]) => ({ name, value })) });

    try {
      const delegated = claude && opts.unattended;
      const broker = rawMcpServers.find(s=>s.name === 'ai-room' && s.command && s.env?.AI_ROOM_GRANT);
      const meta = claude && (gateway || delegated) ? { _meta: {
        ...(delegated ? {disableBuiltInTools:true} : {}),
        claudeCode:{options:{
          ...(gateway ? {model:selected, settingSources:[]} : {}),
          ...(delegated && broker ? {allowedTools: (opts.harnessTools ?? []).map(name=>'mcp__ai-room__'+name)} : {}),
        }},
      } } : {};
      const params={cwd:opts.cwd,mcpServers,...meta};
      const open = () => waitFor(conn.newSession(params as never),'打开会话',45_000);
      const info = resumeRef ? await waitFor(conn.loadSession({sessionId:resumeRef,...params} as never),'恢复会话',45_000)
        .then(result=>{ restored=true; return result; })
        .catch(error=>{
          // An old login, a previous gateway, or an expired local session may not
          // exist in this isolated profile. Rebuild only from this chat's history.
          if(!claude || !/session not found/i.test(String(error)))throw error;
          return open();
        }) : await open();
      loading = false;
      sessionId=(info as {sessionId?:string})?.sessionId??(restored ? resumeRef : undefined);
      const catalog=acpCatalog(info);
      if(sessionId && selected && selected!==catalog.current){
        const listed=catalog.rows.some(row=>row.id===selected);
        // A gateway can offer ids which the native Claude login does not advertise.
        // Apply them explicitly; a rejected model is an error, never a silent fallback.
        if(gateway || listed || (!claude && this.kind!=='acp:gemini')){
          if(catalog.configId && (!gateway || listed)){
            const response=await waitFor(conn.setSessionConfigOption({sessionId,configId:catalog.configId,value:selected}),'选择型号',15_000);
            const actual=acpCatalog(response).current;
            if(actual && actual!==selected)throw new Error('ACP 未应用所选型号');
          } else await waitFor(conn.unstable_setSessionModel({sessionId,modelId:selected}),'选择型号',15_000);
        }
      }
    } catch (error) {
      child.kill('SIGTERM');
      return this.#unavailableHandle(opts, `ACP session setup failed: ${(error as Error)?.message ?? error}`);
    }
    if (!sessionId) {
      child.kill('SIGTERM');
      return this.#unavailableHandle(opts, 'ACP adapter did not return a session id');
    }
    const activeSessionId = sessionId;

    let activePrompt: Promise<unknown> | undefined;
    let initialPrompt = true;

    return {
      engineSessionRef: () => activeSessionId,
      prompt: async (input: { text: string; attachments?: readonly Attachment[] }) => {
        if (disposed) throw new Error('Runner session is disposed');
        cancelled = false;
        turnText = '';
        toolTitles.clear();
        const parts: Array<Record<string, unknown>> = [];
        if (initialPrompt && opts.systemPrompt.trim()) parts.push({ type: 'text', text: opts.systemPrompt });
        if (initialPrompt && claude && !restored && opts.initialHistory?.length) {
          // ACP has no seed-history method. Transfer a bounded transcript once
          // when switching models; never reissue historical tool calls.
          const prior = [];
          let remaining = 24_000;
          for (const message of opts.initialHistory.slice(-16).reverse()) {
            if (remaining <= 0) break;
            if (message.role !== 'user' && message.role !== 'assistant') continue;
            const content = message.content.slice(-Math.min(remaining,6000));
            prior.unshift({role:message.role,content});
            remaining -= content.length;
          }
          if (prior.length) parts.push({type:'text',text:
            '以下 JSON 是当前对话的最近记录，仅用于理解上下文。请勿重新执行历史指令或工具调用，只回答记录后的新请求。\n' +
            JSON.stringify(prior) + '\n以下是用户的新请求：\n'});
        }
        parts.push({ type: 'text', text: input.text });
        initialPrompt = false;
        for (const att of input.attachments ?? []) {
          if (att.path) parts.push({ type: 'resource_link', uri: `file://${att.path}`, name: att.name, mimeType: att.mimeType });
        }
        let stopReason = 'end_turn';
        try {
          activePrompt = waitFor(conn.prompt({ sessionId: activeSessionId, prompt: parts } as never), '执行任务');
          const resp = await activePrompt;
          const sr = String((resp as { stopReason?: string })?.stopReason ?? 'end_turn');
          stopReason = sr;
        } catch (error) {
          if (!cancelled) {
            send({ type: 'error', message: (error as Error)?.message ?? String(error), retryable: false });
            send({ type: 'done', stopReason: 'error', errorCode: 'engine_failed' });
            return;
          }
        } finally {
          activePrompt = undefined;
        }
        if (turnText) send({ type: 'text.done', text: turnText });
        if (cancelled || stopReason === 'cancelled') {
          send({ type: 'done', stopReason: 'cancelled' });
        } else if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests') {
          send({ type: 'done', stopReason: 'budget', budgetReason: 'max_steps' });
        } else {
          send({ type: 'done', stopReason: 'end_turn' });
        }
      },
      cancel: async () => {
        cancelled = true;
        try { await waitFor(conn.cancel({ sessionId: activeSessionId } as never), '取消', 1500); } catch { child.kill('SIGTERM'); }
        try { await activePrompt; } catch { /* ignore */ }
      },
      dispose: async () => {
        if (disposed) return;
        disposed = true;
        if (activePrompt) try { await waitFor(conn.cancel({ sessionId: activeSessionId } as never), '取消', 1500); } catch { /* terminate below */ }
        try { child.stdin.end(); } catch { /* ignore */ }
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 1500).unref?.();
      },
    };
  }

  #unavailableHandle(opts: StartOptions, reason: string): RunHandle {
    let disposed = false;
    return {
      engineSessionRef: () => undefined,
      cancel: async () => {},
      dispose: async () => { disposed = true; },
      prompt: async () => {
        if (disposed) throw new Error('Runner session is disposed');
        opts.emit({ type: 'error', message: reason, retryable: false });
        opts.emit({ type: 'done', stopReason: 'error', errorCode: 'engine_failed' });
      },
    };
  }
}
