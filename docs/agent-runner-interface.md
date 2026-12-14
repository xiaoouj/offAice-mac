# AgentRunner 新接口落地设计

- 状态：已定稿（用户 2026-12-11 确认）
- 依据：[architecture.md](./architecture.md) 第 5.1 节（草案）、第 5.4、5.5 节、第 17 节；[ROADMAP.md](./ROADMAP.md) 第 2–3 周「引擎接口改造」
- 目标：把 `packages/contracts` 里**一次性 `run()`** 的 `AgentRunner`，改为 architecture.md 5.1 的**有状态会话句柄**（`start / prompt / cancel / resume` + `RunnerCapabilities / StartOptions / PermissionGate / RunHandle`）。本阶段**只出设计，不改代码**；真正落地在第 2–3 周，VercelAIRunner 先行适配、契约测试先行。

---

## 0. 现状（已核对代码，行号为撰写时）

| 位置 | 现状 |
| --- | --- |
| `packages/contracts/src/index.ts` | `interface AgentRunner { kind: RunnerEngineKind; healthCheck(modelConfig); run(params: RunStartParams): AsyncIterable<RunnerEvent> }`。`RunStartParams` 含 `runId/idempotencyKey/modelConfig/systemPrompt/messages/tools/limits/signal/beginModelStep/callTool`。事件 `RunnerEvent = text_delta/usage/model_finished/runner_error`，`ToolEvent = tool_call_start/end/denied`，外层 `RunEvent` 带 `runId+seq`，`RunOutcome = done/cancelled/timed_out/failed`。 |
| `packages/runtime/src/index.ts` | `class Harness`：**已经是「运行句柄」雏形**——`start(StartRun): RunHandle { runId, done, events() }`，`cancel({runId})`。内部 `for await (runner.run(...))` 把 `RunnerEvent` 翻译进 `RunEvent` 日志，带 idempotency-key 指纹去重、步数预算、超时、AbortSignal。 |
| `packages/runtime/src/service.ts`（~1706–1800） | 每次跑一轮就 `new Harness(broker, [runner])` → `harness.start(...)` → `for await (handle.events())` → `await handle.done` → 写 run 结果。**每轮新建 Harness、每次把全部 `messages` 重传给 runner**，这就是「一次性」的根因。 |
| `packages/runners/src/{pi,vercel,demo}.ts` | 三个实现 `run(params): AsyncIterable<RunnerEvent>`，内部用 AI SDK `ToolLoopAgent` / `pi-agent-core` 的 `stream`，`limits.maxSteps` 控步、`signal` 控中断。 |
| `RunnerEngineKind` | `'builtin-pi' \| 'builtin-vercel' \| 'builtin-demo' \| 'external-cli-isolated'`。目标按 architecture 改：新增 `pi / acp:*` 语义，`external-cli-isolated` → `acp:*`。 |

**结论：** Harness 已经有 `RunHandle` 的形状（`done` + `events()` + `cancel`），但它只服务「单轮 run」，不持有跨轮会话（每次重传全部历史、无 `engineSessionRef`）。新接口要把「会话级句柄」下沉到 `AgentRunner`，让引擎自己持有对话历史（Pi 会话文件 / ACP sessionId），而 Harness 退化为「把引擎事件翻译成 AgentEvent 并落库」的桥。

---

## 1. TypeScript 类型定义草案（放进 `packages/contracts`）

> 与 architecture.md 5.1 保持一致，补上现有代码里已有、草案未列的细节（`budget`、`Attachment`、`PermissionRequest` 对齐现有 `Approval['kind']`）。

```ts
// ========= 引擎种类（对齐 architecture 4.1 / 17 节）=========
export type EngineKind =
  | 'pi'              // 默认：Pi coding agent SDK
  | 'acp:claude'
  | 'acp:codex'
  | 'acp:gemini'
  | 'acp:opencode'
  | 'acp:custom'
  | 'readonly'        // 现有 4 工具内核（ReadonlyRunner）
  | 'vercel';         // 备用
// 迁移期保留旧联集作为别名，逐步弃用：
// export type RunnerEngineKind = 'builtin-pi' | 'builtin-vercel' | 'builtin-demo' | 'external-cli-isolated';

// ========= 能力声明 =========
export interface RunnerCapabilities {
  resume: boolean;              // 支持 resume(opts, ref)
  cancel: boolean;
  streamingToolOutput: boolean; // 能提供 tool.output 实时块
  nativeHarnessTools: boolean;  // true=原生注册；false=MCP/代理
  reportsContext: boolean;      // 能报告 contextUsed/contextMax
}

// ========= 启动参数 =========
export interface StartOptions {
  session: Session;             // 见 rename-plan 的 SessionRecord（改名后）
  role: Role;
  cwd: string;
  systemPrompt: string;         // 角色提示 + 任务说明 / 会议上下文
  harnessTools: HarnessToolName[];
  permissionGate: PermissionGate;
  budget?: Budget;              // = Task['budget']：maxTokens/maxMinutes/maxSteps
  emit: (e: AgentEvent) => void;
}

export interface Budget {
  maxTokens?: number;
  maxMinutes?: number;
  maxSteps?: number;
}

// ========= 权限门 =========
export type PermissionGate = (req: PermissionRequest) => Promise<'allow' | 'deny'>;

export interface PermissionRequest {
  kind: Approval['kind'];       // 'command' | 'file-write' | 'file-delete' | 'network' | 'plan-dispatch' | 'merge' | 'other'
  tool: string;
  command?: string;             // bash
  paths?: string[];             // 涉及文件
  diff?: { path: string; before?: string; after: string }[];
}

// ========= 运行句柄 =========
export interface Attachment {
  readonly name: string;
  readonly mimeType: string;
  readonly dataBase64?: string;
  readonly path?: string;
}

export interface RunHandle {
  prompt(input: { text: string; attachments?: Attachment[] }): Promise<void>;
  cancel(): Promise<void>;      // 中断当前这一轮，会话保留（≠ dispose）
  dispose(): Promise<void>;     // 释放会话（关闭 Pi 会话 / ACP close）
  engineSessionRef(): string | undefined;
}

// ========= 引擎 =========
export interface AgentRunner {
  readonly kind: EngineKind;
  capabilities(): RunnerCapabilities;
  start(opts: StartOptions): Promise<RunHandle>;
  resume?(opts: StartOptions, ref: string): Promise<RunHandle>;
}
```

### 1.1 与旧接口的对应

| 旧 | 新 | 说明 |
| --- | --- | --- |
| `run(params): AsyncIterable` | `start(opts): Promise<RunHandle>` + `handle.prompt(...)` | 一次 `start` 建立会话，`prompt` 推进一轮；不再每轮重传全量历史 |
| `params.messages` | 引擎自持历史 | AI ROOM 的事件表是显示源；引擎内部历史以引擎为准（architecture 第 2–3 周约定） |
| `params.callTool` | `opts.permissionGate` + `opts.harnessTools` | runner 内部通过 harness 工具注册表调用；写/跑命令前调 `permissionGate` |
| `params.signal` | `handle.cancel()` | 中断改为显式方法 |
| `params.beginModelStep` | 由 runner 自己按 `budget.maxSteps` 计步并 `emit usage` | 预算下沉进 runner（Pi 原生支持；ACP 以 agent 上报为准） |
| `RunnerEvent / ToolEvent` | `AgentEvent`（architecture 4.5） | 事件更细：`tool.output` 实时块、`thinking.delta`、`file.diff`、`permission.request`、`plan.update`、`usage`、`done` |
| `healthCheck(modelConfig)` | 保留为可选 `check?(modelConfig, connections)` 或移到 `capabilities()` 之外的 `preflight` | 供 `provider.test` RPC 使用，可保留旧签名做独立诊断方法，不放进核心循环 |

### 1.2 须保留的「业务约束」不下沉到引擎

- **idempotency-key 指纹去重**、**run 记录落库**、**step/超时的最终裁决**、**事件 seq 落库**：仍留在 Harness / service 层。引擎只负责产出 `AgentEvent`，不碰存储。
- **4 工具内核**（`packages/tools` + Broker）：作为 `ReadonlyRunner` 的 `harnessTools` 白名单注入，不在 Pi SDK 里重写（architecture 18 节 D4）。

---

## 2. VercelAIRunner 适配层方案（先行，保证迁移期可用）

目标：**在不改内部 `ToolLoopAgent` 逻辑的前提下，把一次性 `run()` 包成有状态句柄**，让它在新接口下继续工作，直到 PiRunner 接好。

### 2.1 适配骨架

```ts
export class VercelAIRunner implements AgentRunner {
  readonly kind = 'vercel';
  #connections: RunnerConnections;
  #preflight(modelConfig: ModelConfig) { /* 复用现 healthCheck 逻辑 */ }

  capabilities(): RunnerCapabilities {
    return {
      resume: false,               // AI SDK 无原生会话，靠上层重放历史
      cancel: true,                // AbortController
      streamingToolOutput: false,  // 当前不吐 tool.output 块（后续可加）
      nativeHarnessTools: false,   // 经 callTool 代理
      reportsContext: false,
    };
  }

  async start(opts: StartOptions): Promise<RunHandle> {
    const controller = new AbortController();
    const history: ConversationMessage[] = [];  // runner 侧累积，模拟会话
    let lastRef: string | undefined;
    const emit = opts.emit;

    const handle: RunHandle = {
      async prompt({ text, attachments }) {
        history.push({ role: 'user', content: text /* + attachments 转文本/路径 */ });
        // 复用现有 ToolLoopAgent.stream 循环，把 RunnerEvent 映射为 AgentEvent 后 emit：
        //   text_delta      -> { type:'text.delta' }
        //   tool_call_start -> { type:'tool.start' }（经由 opts.harnessTools 的 callTool 代理触发）
        //   tool_call_end   -> { type:'tool.end' }
        //   usage           -> { type:'usage' }
        //   model_finished  -> 累积 assistant 文本 -> { type:'text.done' } + { type:'done', stopReason }
        // 关键：把 params.callTool 替换为「先 opts.permissionGate(req)，allow 才执行 harness 工具」。
        await runOneTurn({ history, controller, opts, emit });
        lastRef = /* vercel 无引擎会话 id，用 session.id 兜底 */ opts.session.id;
      },
      async cancel() { controller.abort(new DOMException('cancel', 'AbortError')); },
      async dispose() { controller.abort(); /* 清空 history */ },
      engineSessionRef() { return lastRef; },
    };
    return handle;
  }
  // resume 不实现（capabilities.resume=false）
}
```

### 2.2 要点

- **`prompt` 内部复用现有 `ToolLoopAgent` 代码**：只把「输入是全量 messages」改为「输入是 runner 累积的 `history`」，把「输出 `RunnerEvent`」改为「映射成 `AgentEvent` 后 `emit`」。
- **权限门接线**：AI SDK 的 `tool.execute` 回调里，先 `await opts.permissionGate({kind, tool, command, paths, diff})`，返回 `deny` 则不执行、向模型返回一个「被拒绝」的工具结果（对应现有 `ToolResult{ok:false, code:'denied'}` 语义，让模型换做法而不崩）。
- **`resume` 不支持**：`capabilities.resume=false`。跨进程恢复时由上层用持久化的 `messages` 重放（这就是「一次性」接口尚能兜底的原因）。接 PiRunner 后由 Pi 会话文件提供真正的 resume。
- **`healthCheck` 保留**：改成独立方法 `preflight(modelConfig)` 供 `provider.test` 用，不进核心循环。
- **DemoRunner** 同法适配（纯本地，`resume:false`，事件映射同 vercel 的最小集），用于测试不烧钱。

### 2.3 Harness / service 侧的改动点（适配期）

- `Harness.start` 从「跑一轮」改为「建立会话并返回句柄」；新增 `Harness.prompt({runId, text})` 推进一轮；`cancel` 改调 `handle.cancel()`；`events()` 继续从引擎 `emit` 收集、加 `seq`、落库。
- service 的 `sendChatMessage` 不再每轮 `new Harness`，而是按 `sessionId` 取（或建）长驻句柄缓存 `#handles: Map<sessionId, RunHandle>`；`pause/resume/cancel` 走 `handle.cancel()` / 重建。
- 旧的 `idempotency-key` 去重、`RunOutcome` 落库、step/timeout 裁决保留在 Harness。

---

## 3. 契约测试清单（先行，所有 runner 共用）

放在 `packages/runners/__tests__/runner-contract.test.ts`，用 DemoRunner + 一个 fake runner 跑，不烧真实模型。每个 runner 都要过同一套。

### 3.1 能力契约
- [ ] `capabilities()` 返回完整 `RunnerCapabilities`，布尔字段与实现一致（`resume` 为 true 时 `resume` 方法必须存在，反之 `resume()` 抛「不支持」）。
- [ ] `kind` 与注册表一致，不重复。

### 3.2 生命周期
- [ ] `start(opts)` 返回 `RunHandle`，`engineSessionRef()` 在 Pi/ACP 返回非空字符串；在 vercel/demo 返回 `undefined` 或 session.id 兜底（按各实现断言）。
- [ ] `prompt()` 多次调用 = 多轮，引擎持有历史（第二轮的 `emit` 不应要求调用方重传第一轮 message）。
- [ ] `cancel()` 后当前轮产生 `done{stopReason:'cancelled'}`，**会话不销毁**，再 `prompt()` 仍可用。
- [ ] `dispose()` 后不再接受 `prompt()`（抛错或静默忽略，按实现断言其一）。
- [ ] `resume(opts, ref)`（capabilities.resume=true 的实现）：新句柄 `engineSessionRef()===ref`，且能接着上一会话历史继续。

### 3.3 权限门
- [ ] 写文件 / 跑命令前必须调用 `permissionGate`，参数含 `kind/tool/command|paths|diff`。
- [ ] `deny` 时对应工具不执行、模型收到「被拒绝」结果、会话不崩、可继续下一步。
- [ ] `allow` 时工具正常执行并 `emit tool.end{ok:true}`。

### 3.4 事件契约（对齐 architecture 5.5 对照表）
- [ ] 文字流 → 至少一个 `text.delta` + 一个 `text.done`。
- [ ] 工具调用 → `tool.start` 必发；支持 `streamingToolOutput` 的实现额外发至少一个 `tool.output`；结束发 `tool.end{ok}`。
- [ ] 一轮结束必发 `done{stopReason: end_turn|cancelled|budget|error}`。
- [ ] `usage` 在 `reportsContext` 的引擎里含 `contextUsed/contextMax`；其余至少 `inputTokens+outputTokens`。
- [ ] `seq` 单调递增、无空洞、无重复（由 Harness 保证，runner 契约测试验证跨轮事件流）。

### 3.5 隔离与并行
- [ ] 两个 `start({cwd:A})` 与 `start({cwd:B})` 并行，工具访问不串目录（用 fake 工具断言收到的 cwd）。
- [ ] 两个会话的 `emit` 互不串流（各自句柄各自 emit）。

### 3.6 预算
- [ ] `budget.maxSteps` 触达时 `done{stopReason:'budget'}`，emit 明确原因；不再产生 `text.delta`。

### 3.7 回归（迁移期护栏）
- [ ] `VercelAIRunner` 在新接口下的 adapter 契约全绿，且与旧 `Harness→ToolBroker→SQLite` 管线衔接的集成测试仍过（证明迁移期没退化）。
- [ ] `DemoRunner` 在新接口下驱动完整 pipeline（`pnpm test` 的既有 demo 流程改走 `start/prompt`）仍全绿。

---

## 4. 落地顺序建议（第 2–3 周执行，本阶段只记录）

1. **契约测试先行**：把 3.1–3.7 写成可运行的红灯测试（对旧接口先跳过，对新接口断言）。
2. **contracts** 落 `EngineKind / RunnerCapabilities / StartOptions / PermissionGate / RunHandle / AgentRunner` 新类型，旧类型标 `@deprecated` 保留过渡。
3. **Harness/service** 改「会话句柄」模型 + 句柄缓存。
4. **VercelAIRunner / DemoRunner 适配** → 契约绿 + 回归绿（迁移期可用闭环）。
5. **新 PiRunner**（Pi SDK 会话，删 `pi.ts`）→ 契约绿。
6. **AcpRunner**（先 Claude Code）→ 契约绿。
7. 全部契约 + 全量 `pnpm check && pnpm check:repo && pnpm test` 绿后，摘掉旧 `run()` 接口与 `@deprecated` 类型。

---

## 5. 风险与未决

- **`EngineKind` 与 `RunnerEngineKind` 并存期**：storage 里的 `engine TEXT` 存的是旧值（`builtin-*`）。改名 + 值域变化（`external-cli-isolated`→`acp:*`）需要一次数据迁移（与 rename-plan 的迁移同批或紧随）。本阶段只标注。
- **Pi 会话文件的位置与配置隔离**：`engineSessionRef` 存 Pi 会话文件路径还是 ID，需第 1 周实测确定（architecture 第 15 节「进程重启后会话能恢复」）。
- **`tool.output` 实时块**：AI SDK / ACP 是否都能稳定吐实时 bash 输出，第 1 周实测（architecture 5.5 表已假设可行，需验证）。
- **`healthCheck` 的去留**：`provider.test`/`provider.models` RPC 依赖它，建议保留为独立 `preflight` 方法，不塞进核心循环。
- **`Harness` 长驻句柄的资源管理**：空闲句柄何时 `dispose`（防 Pi 进程/会话泄漏），需在 service 层加空闲回收策略，第 2–3 周定。
