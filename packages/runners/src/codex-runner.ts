import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import {tmpdir} from 'node:os';
import type {
  AgentEvent, AgentRunner, Attachment, ModelConfig, RunHandle, RunnerCapabilities, StartOptions,
} from '@ai-room/contracts';
import { buildScrubbedChildEnv } from './acp-runner.ts';
import { resolveCliBinary } from './cli-detect.ts';
import type { RunnerConnections } from './config.ts';

export interface CodexRunnerOptions {
  /** Override the executable used to launch Codex CLI (defaults to AI_ROOM_ACP_CODEX_BIN / PATH lookup). */
  readonly command?: string;
  /** Optional prefix args before `app-server` (useful for Node/mock test fixtures). */
  readonly argsPrefix?: readonly string[];
  /** Explicit extra env vars injected into the Codex child process. */
  readonly env?: Record<string, string>;
  /** Additional host env var names allowed through the scrubbed allowlist. */
  readonly envAllow?: readonly string[];
}

type CodexSandboxMode = 'read-only' | 'workspace-write';

function selectSandboxMode(opts: StartOptions): CodexSandboxMode {
  if (!opts.isolatedWorktree || opts.role.engine === 'readonly' || opts.session.origin === 'room') return 'read-only';
  const perm = opts.session.permission ?? opts.role.defaultPermission ?? 'ask';
  return perm === 'auto-edit' || perm === 'full-auto' ? 'workspace-write' : 'read-only';
}

function buildCodexEnv(
  connections: RunnerConnections,
  modelConfig: ModelConfig | undefined,
  extra: Record<string, string> | undefined,
): Record<string, string> {
  const env: Record<string, string> = {};
  const conn = modelConfig && modelConfig.provider === 'openai' ? connections.openai : undefined;
  const base = conn?.baseUrl?.trim();
  const key = conn?.apiKey?.trim();
  if (base) env.OPENAI_BASE_URL = base;
  if (key) {
    env.OPENAI_API_KEY = key;
    env.CODEX_API_KEY = key;
  }
  return { ...env, ...extra };
}

function formatAttachmentsNote(attachments?: readonly Attachment[]): string {
  if (!attachments?.length) return '';
  const list = attachments
    .map(a => (a.path ? `${a.name} (${a.path})` : a.name))
    .join(', ');
  return `\n\n[Attachments: ${list}]`;
}

// One app-server per prompt. Reuse only the thread ID, never a previous permission grant.
export class CodexRunner implements AgentRunner {
  readonly kind = 'acp:codex' as const;
  readonly #connections: RunnerConnections;
  readonly #options: CodexRunnerOptions;

  constructor(connections: RunnerConnections, options: CodexRunnerOptions = {}) {
    this.#connections = structuredClone(connections);
    this.#options = options;
  }

  capabilities(): RunnerCapabilities {
    return {
      resume: true,
      cancel: true,
      streamingToolOutput: true,
      nativeHarnessTools: false,
      reportsContext: false,
    };
  }

  #resolveCommand(): { command: string; argsPrefix: string[] } {
    if (this.#options.command) {
      return { command: this.#options.command, argsPrefix: [...(this.#options.argsPrefix ?? [])] };
    }
    const resolved = resolveCliBinary('codex');
    if (resolved.binaryPath) {
      return { command: resolved.binaryPath, argsPrefix: [...(this.#options.argsPrefix ?? [])] };
    }
    throw new Error('未检测到本机 Codex CLI。请安装 ChatGPT 桌面版（自带 Codex）或运行 npm i -g @openai/codex，装好后在「设置 → 本机 CLI」点刷新；也可以把这个角色换回内置引擎。');
  }

  /** Read the model catalog from the same executable and identity used for a turn.
   * No thread/start, prompt or project directory is required. */
  async listModels():Promise<{id:string;name:string;isDefault:boolean;reasoning:boolean;image:boolean}[]> {
    const {command,argsPrefix}=this.#resolveCommand();
    const env=buildScrubbedChildEnv(buildCodexEnv(this.#connections,{provider:'openai',modelId:''},this.#options.env),
      [...(this.#options.envAllow??[]),'CODEX_HOME']);
    return new Promise((resolve,reject)=>{
      const child=spawn(command,[...argsPrefix,'app-server'],{env,cwd:tmpdir(),stdio:['pipe','pipe','ignore']});
      const io=createInterface({input:child.stdout});
      const models=new Map<string,{id:string;name:string;isDefault:boolean;reasoning:boolean;image:boolean}>();
      let next=1,ended=false;
      const cursors=new Set<string>();
      const timer=setTimeout(()=>finish('查询 Codex CLI 型号超时，请检查本机登录状态'),15000);
      function finish(error?:string){
        if(ended)return;
        ended=true;
        clearTimeout(timer);
        io.close();
        child.stdin.end();
        if(child.exitCode===null){
          child.kill('SIGTERM');
          setTimeout(()=>{if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL')},1200).unref();
        }
        if(error)reject(new Error(error));else resolve([...models.values()]);
      }
      child.on('error',()=>finish('无法启动本机 Codex CLI'));
      child.on('close',()=>finish('Codex CLI 未返回完整的型号列表'));
      child.stdin.on('error',()=>finish('Codex CLI 连接已结束'));
      const send=(method:string,params?:unknown,id?:number)=>child.stdin.write(JSON.stringify({method,params,id})+'\n');
      io.on('line',line=>{
        if(ended)return;
        try{
          const msg=JSON.parse(line);
          if(msg.method || msg.id!==next)return;
          if(msg.error)return finish('Codex CLI 无法读取型号，请检查登录和连接设置');
          if(next===1){
            send('initialized');
            send('model/list',{limit:100,includeHidden:false},++next);
            return;
          }
          const data=msg.result?.data;
          if(!Array.isArray(data))return finish('Codex CLI 型号列表格式错误');
          for(const entry of data){
            const id=entry?.model||entry?.id;
            if(typeof id!=='string'||!id.trim()||entry.hidden || models.has(id))continue;
            models.set(id,{id,name:typeof entry.displayName==='string'?entry.displayName:id,isDefault:entry.isDefault===true,
              reasoning:Boolean(entry.supportedReasoningEfforts?.length),image:entry.inputModalities?.includes('image')===true});
          }
          const cursor=msg.result.nextCursor;
          if(cursor==null||cursor==='')return finish();
          if(typeof cursor!=='string'||cursors.has(cursor)||cursors.size>=100)return finish('Codex CLI 分页异常，请重试');
          cursors.add(cursor);
          send('model/list',{limit:100,includeHidden:false,cursor},++next);
        }catch{finish('无法解析 Codex CLI 的型号列表')}
      });
      send('initialize',{capabilities:{experimentalApi:true},clientInfo:{name:'ai_room',title:'AI ROOM',version:'0.5.0'}},1);
    });
  }

  async preflight(config: ModelConfig): Promise<{ ok: boolean; error?: string }> {
    if (config.provider === 'demo') {
      return { ok: false, error: 'Codex CLI 需要本机 Codex 登录或 OpenAI 兼容网关' };
    }
    try {
      this.#resolveCommand();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async start(opts: StartOptions): Promise<RunHandle> {
    return this.#createHandle(opts);
  }

  async resume(opts: StartOptions, ref: string): Promise<RunHandle> {
    if (!ref || !ref.trim()) throw new Error('Codex thread reference is required');
    return this.#createHandle(opts, ref.trim());
  }

  #createHandle(opts: StartOptions, initialThreadId?: string): RunHandle {
    const resolveCommand = () => this.#resolveCommand();
    const connections = this.#connections;
    const options = this.#options;
    let threadId: string | undefined = initialThreadId;
    let steer: ((text:string)=>Promise<void>)|undefined;
    let steerId=1000;
    let disposed = false;
    let activeChild: ChildProcessWithoutNullStreams | null = null;
    let cancelRequested = false;

    const send = (e: AgentEvent) => opts.emit(e);

    const terminateChild = (child: ChildProcessWithoutNullStreams | null) => {
      if (!child || child.exitCode !== null || child.killed) return;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      const timer = setTimeout(() => {
        if (child.exitCode === null) {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }, 1500);
      timer.unref?.();
    };

    return {
      engineSessionRef: () => threadId,
      async steer(text:string){
        if(!steer)throw new Error('Codex 尚未开始这一轮，请稍后重试');
        return steer(text);
      },
      async prompt(input) {
        if (disposed) throw new Error('CodexRunner handle has been disposed');
        let resolved: { command: string; argsPrefix: string[] };
        try {
          resolved = resolveCommand();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          send({ type: 'error', message, retryable: false });
          send({ type: 'done', stopReason: 'error', errorCode: 'engine_failed' });
          return;
        }

        cancelRequested = false;
        const sandbox = opts.unattended ? 'read-only' : selectSandboxMode(opts);
        const binding = opts.unattended ? opts.toolRuntime?.bind() : undefined;
        const workerLimit = opts.budget?.maxSteps;
        let workerCalls = 0;
        const dynamicTools = binding?.definitions.map(({name,description,inputSchema})=>({name,description,inputSchema}));
        const modelId = opts.modelConfig?.modelId?.trim();
        const extraEnv = buildCodexEnv(connections, opts.modelConfig, options.env);
        const envAllow = [...(options.envAllow ?? []), 'CODEX_HOME'];
        const childEnv = buildScrubbedChildEnv(extraEnv, envAllow);

        const jailed=opts.unattended && process.platform==='darwin';
        const argv=[...resolved.argsPrefix,'app-server'];
        const profile='(version 1)(allow default)(deny file-write* (subpath '+JSON.stringify(opts.cwd)+'))';
        const child = spawn(jailed?'/usr/bin/sandbox-exec':resolved.command, jailed?['-p',profile,resolved.command,...argv]:argv, {
          cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: childEnv,
        });
        activeChild = child;
        const completed = Promise.withResolvers<void>();
        let finished = false;
        let turn = '';
        let text = '';
        const worker = dynamicTools?.some(t=>t.name==='complete_task');
        const strings = {type:'array',items:{type:'string'}};
        const outputSchema = worker ? {type:'object',additionalProperties:false,
          properties:{status:{type:'string',enum:['done','blocked','needs_check']}, summary:{type:'string'},
            changedFiles:strings,checks:strings,openIssues:strings},
          required:['status','summary','changedFiles','checks','openIssues']} : undefined;
        let finalMessage='';
        let stderr = '';
        const streamed = new Set<string>();
        const changes = new Map<string, { path: string; diff: string; kind?: { move_path?: string; movePath?: string } }[]>();
        const pendingSteers=new Map<number,(error?:string)=>void>();
        const finish = (error?: string) => {
          if (finished) return;
          finished = true;
          steer=undefined;
          for(const settle of pendingSteers.values())settle('本轮已结束，未收到 Codex 插话确认');
          clearTimeout(handshake);
          if (cancelRequested || disposed) send({ type: 'done', stopReason: 'cancelled' });
          else if (error) {
            send({ type: 'error', message: error, retryable: false });
            send({ type: 'done', stopReason: 'error', errorCode: 'engine_failed' });
          } else {
            if (text || finalMessage) send({ type: 'text.done', text: finalMessage||text });
            send({ type: 'done', stopReason: 'end_turn' });
          }
          child.stdin.end();
          terminateChild(child);
          activeChild = null;
          completed.resolve();
        };
        const handshake = setTimeout(() => finish('Codex app-server 启动或创建会话超时'), 45_000);
        child.on('error', e => finish(e.message));
        child.stdin.on('error', e => finish(e.message));
        child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-800); });
        child.on('close', () => finish(stderr.trim() || 'Codex 在完成本轮前退出'));
        const write = (message: unknown) => {
          if (!finished && !child.stdin.destroyed && !cancelRequested) child.stdin.write(JSON.stringify(message) + '\n');
        };
        steer=text=>new Promise<void>((resolve,reject)=>{
          if(!threadId||!turn||finished||cancelRequested)return reject(new Error('Codex 本轮尚未就绪或已经结束'));
          const id=++steerId;
          const timer=setTimeout(()=>pendingSteers.get(id)?.('Codex 未确认收到补充指令，请查看本轮输出'),10000);
          pendingSteers.set(id,error=>{
            clearTimeout(timer);pendingSteers.delete(id);
            if(error)reject(new Error(error));else resolve();
          });
          write({id,method:'turn/steer',params:{threadId,expectedTurnId:turn,input:[{type:'text',text,text_elements:[]}]}});
        });
        const lines = createInterface({ input: child.stdout });
        lines.on('line', line => {
          if (finished || cancelRequested) return;
          try {
            const msg = JSON.parse(line);
            const { method, id, result, params: p } = msg;
            if(!method && typeof id==='number' && id>1000){
              pendingSteers.get(id)?.(msg.error || result?.turnId!==turn?'Codex 未接收此次补充，请核对运行状态':undefined);
              return;
            }
            if (!method && msg.error) return finish(String(msg.error.message || 'Codex 请求失败'));
            if (!method && id === 1) {
              write({ method: 'initialized', params: {} });
              write({ id: 2, method: threadId ? 'thread/resume' : 'thread/start', params: {
                ...(threadId ? { threadId } : {}), cwd: opts.cwd, sandbox, approvalPolicy: opts.unattended ? 'never' : 'on-request',
                ...(dynamicTools?.length && !threadId ? {dynamicTools} : {}),
                approvalsReviewer: 'user', developerInstructions: opts.systemPrompt, ...(modelId ? { model: modelId } : {}),
              } });
            } else if (!method && id === 2) {
              if (!result?.thread?.id || (threadId && threadId !== result.thread.id)) return finish('Codex 会话不匹配');
              threadId = result.thread.id;
              write({ id: 3, method: 'turn/start', params: { threadId, outputSchema,
                input: [{ type: 'text', text: input.text + formatAttachmentsNote(input.attachments), text_elements: [] }] } });
            } else if (!method && id === 3) {
              turn = result.turn.id;
              clearTimeout(handshake);
            } else if (method && id != null) {
              const answer = (allow: boolean) => write({ id, result: { decision: allow ? 'accept' : 'decline' } });
              if (method==='item/tool/call' && binding && turn && p?.threadId===threadId && p.turnId===turn &&
                  typeof p.callId==='string' && binding.definitions.some(t=>t.name===p.tool)) {
                const reply=(success:boolean,text:string)=>write({id,result:{success,contentItems:[{type:'inputText',text}]}});
                void Promise.resolve().then(async ()=>{
                  // Reserve the final authorised call for delivery. An oversized batch
                  // must not turn a successful report into a budget failure.
                  if (workerLimit && (workerCalls >= workerLimit || (p.tool !== 'complete_task' &&
                      workerCalls >= workerLimit - 1 && binding.definitions.some(t=>t.name==='complete_task')))) {
                    return {ok:false as const,code:'已到查阅上限，请停止检索，提交 complete_task 和最终结论。'};
                  }
                  binding.beginModelStep();
                  workerCalls++;
                  return binding.callTool({name:p.tool,callId:p.callId,args:p.arguments});
                }).then(r=>reply(r.ok,r.ok?r.content:r.code),()=>reply(false,'本轮授权已结束或超过预算'));
                return;
              }
              if (opts.unattended) return answer(false);
              const file = method === 'item/fileChange/requestApproval';
              if (!file && method !== 'item/commandExecution/requestApproval') {
                write({ id, error: { code: -32601, message: 'Unsupported approval' } });
                return;
              }
              if (!turn || p.threadId !== threadId || p.turnId !== turn || !p.itemId || p.networkApprovalContext ||
                p.grantRoot || p.additionalPermissions || (p.kind && p.kind !== 'command') ||
                (!file && (!p.command || !p.cwd || path.resolve(p.cwd) !== opts.cwd))) return answer(false);
              const edits = changes.get(p.itemId);
              if (file && (!opts.isolatedWorktree || !edits?.length || edits.some(e => e.kind?.movePath || e.kind?.move_path)))
                return answer(false);
              const paths = edits?.map(e => path.relative(opts.cwd, path.resolve(opts.cwd, e.path)));
              void opts.permissionGate({ kind: file ? 'file-write' : 'command', tool: 'codex.approval', callId: p.itemId,
                ...(file ? { paths, diff: edits?.map((e, i) => ({ path: paths![i]!, after: e.diff })) } : { command: p.command }),
              }).then(value => answer(value === 'allow'), () => answer(false));
            } else if (p?.threadId && p.threadId !== threadId) return;
            else if (method === 'turn/started') {
              turn = p.turn.id;
              clearTimeout(handshake);
            } else if (p?.turnId && p.turnId !== turn) return;
            else if (method === 'item/agentMessage/delta') {
              streamed.add(p.itemId);
              text += p.delta;
              if(!worker)send({ type: 'text.delta', text: p.delta });
            } else if (method === 'item/started' || method === 'item/completed') {
              const item = p.item;
              const end = method === 'item/completed';
              const callId = item.id;
              if (worker && item.type==='agentMessage' && end && item.text)finalMessage=item.text;
              if (item.type === 'agentMessage' && end && !streamed.has(callId)) {
                text += item.text;
                if(!worker)send({ type: 'text.delta', text: item.text });
              } else if (item.type === 'reasoning' && end) {
                const summary = item.summary?.join('\n');
                if (summary) send({ type: 'thinking.delta', text: summary });
              } else if (['commandExecution', 'fileChange', 'mcpToolCall'].includes(item.type)) {
                const tool = item.type === 'commandExecution' ? 'bash' : item.type === 'fileChange' ? 'file_change' : item.tool;
                if (!end) {
                  if (item.type === 'fileChange') changes.set(callId, item.changes);
                  send({ type: 'tool.start', callId, tool, title: item.command ?? tool, input: item.command ? {command:item.command} : item.changes ?? {} });
                } else {
                  if (item.aggregatedOutput && !streamed.has(callId)) send({ type: 'tool.output', callId, chunk: item.aggregatedOutput });
                  send({ type: 'tool.end', callId, ok: item.status === 'completed' && !item.exitCode });
                }
              }
            } else if (method === 'item/commandExecution/outputDelta') {
              streamed.add(p.itemId);
              send({ type: 'tool.output', callId: p.itemId, chunk: p.delta });
            } else if (method === 'thread/tokenUsage/updated' && p.tokenUsage?.last) {
              const usage = p.tokenUsage.last;
              send({ type: 'usage', inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cacheReadTokens: usage.cachedInputTokens });
            } else if (method === 'turn/completed' && p.turn.id === turn) {
              finish(p.turn.status === 'completed' ? undefined : p.turn.error?.message || 'Codex 执行中断');
            } else if (method === 'error' && !p.willRetry) finish(p.error?.message || 'Codex 执行失败');
          } catch (error) { finish('Codex 协议错误：' + String(error)); }
        });
        write({ id: 1, method: 'initialize', params: { capabilities:{experimentalApi:true}, clientInfo: { name: 'ai_room', title: 'AI ROOM', version: '0.5.0' } } });
        await completed.promise;
      },
      async cancel() {
        cancelRequested = true;
        terminateChild(activeChild);
      },
      async dispose() {
        disposed = true;
        cancelRequested = true;
        terminateChild(activeChild);
        activeChild = null;
      },
    };
  }
}
