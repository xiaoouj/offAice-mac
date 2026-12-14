# AI ROOM 架构设计

- 制定日期：2026-12-11
- 状态：**草案，已做第一轮代码核对（2026-12-11）**。核对结论见第 18 节，D4、D5、第 5.2、5.4、10、17 节已据此修正。改名方案和新 `AgentRunner` 接口在第 0 周定稿；Pi 与 ACP 的行为以第 1 周实测为准。
- 配套文档：[ROADMAP.md](./ROADMAP.md)（v2.1）、HANDOFF-2026-12-11-harness-ui.md（本地记录）

---

## 1. 目标与范围

AI ROOM 是一个能直接干活的多 agent harness。四项基础功能与模块的对应关系如下：

| # | 功能 | 主要依赖的模块 |
| --- | --- | --- |
| 1 | **单独对话**：对每个 AI 单独聊天、让它干活 | Session、引擎层、权限层 |
| 2 | **会议与群聊**：群聊、圆桌、会议室；会议结束后自动派遣任务 | Room、任务单（Plan）、调度器 |
| 3 | **助手 Agent**：具备 harness 任务能力的助手 | harness 工具（元工具）、调度器 |
| 4 | **外接与跨端**：外接各家 CLI，也能在 harness 内直接选模型干活；跨端控制 | 引擎层（Pi + ACP）、远程访问 |

不在本文范围：卡牌和办公室的视觉效果、深色模式等界面打磨（按路线图放到第 4–5 周以后）。

---

## 2. 总体结构

```
┌──────────────────────────── 界面（Electron / 浏览器 / 手机） ────────────────────────────┐
│  单聊       群聊 · 圆桌 · 会议室       办公室看板（并行任务）       审批卡 · 检视面板        │
└───────────────────────────────▲──────────────────────────────┬────────────────────────────┘
                     订阅事件流 │                              │ RPC（现有 ipc.ts）
┌───────────────────────────────┴──────────────────────────────▼────────────────────────────┐
│ Runtime 守护进程（AI ROOM 自有，编排底座）                                                  │
│  ┌──────────┐  ┌──────────┐  ┌───────────┐  ┌──────────────┐  ┌────────────────────────┐   │
│  │ Room     │→ │ Plan     │→ │ Scheduler │→ │ Task Runner  │→ │ 验收 · 审查 · 合并      │   │
│  │ 发言调度 │  │ 任务单   │  │ 依赖/并发 │  │ worktree 隔离│  │ 结果回写 Room           │   │
│  └──────────┘  └──────────┘  └───────────┘  └──────┬───────┘  └────────────────────────┘   │
│  Role 注册表（提示词 + 引擎 + 模型 + 权限 + 工具）      │                                     │
│  Broker 权限层（硬拒绝 → 会话白名单 → 权限模式 → 审批卡）│                                     │
│  harness 工具（dispatch_task 等，Pi 原生注册 / 对 ACP 以 MCP 提供）                          │
│  统一事件流 + SQLite 存储                               │                                     │
└────────────────────────────────────────────────────────┼─────────────────────────────────────┘
                                                         │ AgentRunner 接口
        ┌──────────────────────┬─────────────────────────┼──────────────────────┐
        ▼                      ▼                         ▼                      ▼
   PiRunner（默认）       AcpRunner                ReadonlyRunner          VercelAIRunner
   Pi SDK，进程内        Claude Code / Codex /     现有引擎 + 只读工具      备用，保留现状
   走 Magpie 网关        Gemini CLI / OpenCode     授权（只读安全模式）
```

### 总原则

1. **编排自己做，引擎用现成的。** 会议、派遣、调度、审批、存储都在 Runtime 里；agent 循环、工具、上下文压缩交给 Pi 或外接 CLI，不再自己写。
2. **所有引擎输出同一套事件。** 界面、看板、手机端只认 `AgentEvent`，不认具体引擎。
3. **权限只有一个出口。** 不管哪个引擎，写文件、跑命令都要经过 Broker；需要人确认的一律走审批卡。
4. **并行以隔离为前提。** 改代码的并行任务必须各自在独立的 git worktree 里跑。

---

## 3. 关键决策

| 编号 | 决策 | 理由 | 放弃的方案 |
| --- | --- | --- | --- |
| D1 | 编排层（Room / Plan / Scheduler）由 AI ROOM 自己实现 | 各家 agent 只管自己的会话；ACP 只规定编辑器怎么调用 agent，不管 agent 之间怎么协作。跨引擎编排只能放在这一层，这也是产品特色 | 用某家 CLI 的子 agent 功能做编排（只能调本家模型） |
| D2 | **默认引擎用 Pi coding agent SDK，嵌在 Runtime 进程里** | 不带权限弹窗、子 agent、计划模式，只提供底层能力，不会和 Broker、SQLite 重复；支持自定义提供方，可接 Magpie；能直接注册自定义工具；是 npm 包，好打进 Electron；项目已在用 Pi 底层库 | OpenCode 做默认（自带权限和会话体系，需单独起服务进程，要带外部二进制并签名） |
| D3 | 外接 CLI 统一走 **ACP 客户端**（`AcpRunner`） | 写一次客户端就能接 Claude Code、Codex、Gemini CLI、OpenCode、Goose 等，以后换引擎成本低 | 每家单独对接（Codex app-server 等以后需要更细事件时再单独做） |
| D4 | 「只读安全模式」不是单独的引擎，而是**现有引擎（Vercel 或新 Pi）+ 只授权 4 个工具**，即 `ReadonlyRunner` = 引擎 + 工具白名单。4 个工具留在 `packages/tools`，经 Broker 执行 | 4 工具内核本来就在 `packages/tools` + Broker 里，`pi.ts` 和 `vercel.ts` 共用；便宜、安全，适合会议讨论角色 | 保留旧 `pi.ts` 当只读引擎 |
| D5 | 新 PiRunner 改用 `pi-coding-agent` SDK 会话；旧 `packages/runners/src/pi.ts`（`pi-agent-core` + `getModel`）删除 | 旧写法只认 Pi 内置模型目录，接不上 Magpie；SDK 会话自带读、写、编辑、bash 和完整 agent 循环。「4 次调用」不是 Pi 的限制，而是 `service.ts` 里的预算（`budgetCalls` / `defaultSoloBudget`），改成可配置即可 | 在 4 工具内核上逐个加工具 |
| D6 | 改代码的并行任务用 git worktree 隔离 | 多个 agent 同时改一个目录必然互相覆盖；worktree 便宜、能按任务看 diff、能逐个合并 | 同目录串行（太慢）、整目录复制（大仓库太重） |
| D7 | harness 工具对 Pi 以原生工具注册，对 ACP 引擎以本地 MCP 服务提供 | 助手不需要单独开发，任何引擎挂上这些工具都能当助手 | 只给某一个引擎做助手 |
| D8 | 项目必须是 git 仓库（`git init` 是第 0 周的前置条件） | 回滚、检查点、worktree、合并都依赖 git | 继续手动备份 app |

---

## 4. 核心数据模型

以下为 TypeScript 草案，最终放进 `packages/contracts`。

### 4.1 Role（角色 = agent 配置）

```ts
type EngineKind =
  | "pi"              // 默认，Pi SDK
  | "acp:claude"      // Claude Code（ACP 适配器）
  | "acp:codex"       // Codex（ACP 适配器）
  | "acp:gemini"      // Gemini CLI（原生 ACP）
  | "acp:opencode"    // OpenCode（ACP 模式）
  | "acp:custom"      // 任意 ACP agent，按命令行启动
  | "readonly"        // 现有 4 工具内核
  | "vercel";         // 备用

type PermissionMode = "ask" | "auto-edit" | "full-auto";

interface Role {
  id: string;
  name: string;                 // 显示名，对应角色卡
  avatar?: string;              // 角色卡馆的卡面
  engine: EngineKind;
  model?: string;               // pi 引擎必填，如 "magpie/group/cheap-first"；ACP 引擎可选
  acpCommand?: { cmd: string; args: string[]; env?: Record<string, string> }; // acp:custom 用
  systemPrompt: string;         // 角色设定
  defaultPermission: PermissionMode;
  harnessTools: HarnessToolName[]; // 允许使用哪些 harness 工具（见第 9 节）
  mcpServers?: McpServerSpec[];    // 第 6 周以后：CRM、NAS 等业务数据
  canDispatch: boolean;         // 能否派遣任务（助手为 true，普通执行角色为 false）
  maxConcurrent?: number;       // 这个角色同时最多跑几个任务
}
```

示例：

| 角色 | 引擎 | 模型 | 用途 |
| --- | --- | --- | --- |
| 助手 | pi | Magpie 上较强的模型 | 主持会议、拆任务、派遣、汇总 |
| 规划 | acp:claude | Claude Code 自带 | 架构和方案 |
| 编码 | acp:codex | Codex 自带 | 写代码 |
| 读长文档 | acp:gemini | Gemini CLI 自带 | 大文档、合同 |
| 讨论员 | readonly | `group/cheap-first` | 会议发言，只读 |
| 审查 | pi | 与执行角色不同的模型 | 验收审查 |

### 4.2 Session（一次连续对话）

```ts
interface Session {
  id: string;
  kind: "chat" | "room-participant" | "task";
  roleId: string;
  engine: EngineKind;
  engineSessionRef?: string;   // 引擎侧会话 ID，用于恢复（Pi 会话文件 / ACP sessionId）
  cwd: string;                 // 工作目录（任务会话为 worktree 路径）
  permission: PermissionMode;
  sessionAllowList: AllowRule[]; // 「本会话总是允许」累积的规则
  roomId?: string;
  taskId?: string;
  status: "idle" | "running" | "waiting_approval" | "interrupted" | "closed";
  usage: { inputTokens: number; outputTokens: number; costUsd?: number };
  createdAt: string; updatedAt: string;
}
```

单聊就是 `kind: "chat"` 的 Session。侧栏「需要你 / 进行中 / 已完成」三个分组由 `status` 和待审批数推出来。

### 4.3 Room（群聊 / 圆桌 / 会议室）

```ts
type RoomMode = "group" | "roundtable" | "meeting";

interface Room {
  id: string;
  title: string;
  mode: RoomMode;
  participants: { roleId: string; sessionId: string }[];
  moderatorRoleId?: string;     // 圆桌和会议室必填，通常是助手
  workdir?: string;             // 会议讨论的项目目录
  agenda?: AgendaItem[];        // 会议室用
  minutes: string;              // 滚动纪要，由主持人维护
  round: number;                // 圆桌当前轮次
  maxRounds?: number;
  planId?: string;              // 会议产出的任务单
  status: "open" | "discussing" | "planning" | "dispatched" | "closed";
}

interface AgendaItem { id: string; title: string; done: boolean; conclusion?: string }
```

### 4.4 Plan 与 Task（任务单与任务）

```ts
interface Plan {
  id: string;
  roomId?: string;              // 来自会议；单聊里由助手派遣时为空
  createdBySessionId: string;
  summary: string;
  tasks: Task[];
  status: "draft" | "awaiting_approval" | "approved" | "running" | "done" | "partially_failed";
}

type Isolation = "worktree" | "output-dir" | "shared-readonly";

type TaskStatus =
  | "pending" | "ready" | "running" | "waiting_approval"
  | "verifying" | "reviewing" | "merging"
  | "done" | "failed" | "blocked" | "cancelled" | "interrupted";

interface Task {
  id: string;
  planId: string;
  title: string;
  brief: string;                // 给执行角色的完整任务说明
  roleId: string;
  workdir: string;              // 原始项目目录
  isolation: Isolation;
  dependsOn: string[];          // 依赖的 task id（构成 DAG）
  acceptance: {
    checks: string[];           // 自动验收命令，如 ["pnpm test", "pnpm check"]
    criteria: string;           // 给审查角色看的验收标准
    reviewerRoleId?: string;
  };
  permission: PermissionMode;
  budget: { maxTokens?: number; maxMinutes?: number; maxSteps?: number };
  priority: number;
  attempts: number;             // 已尝试次数（含返工）
  maxAttempts: number;          // 默认 3（首次 + 2 次返工）
  // 运行时字段
  status: TaskStatus;
  sessionId?: string;
  worktreePath?: string;
  branch?: string;              // airoom/<task-id>
  baseCommit?: string;
  result?: { summary: string; artifacts: string[]; diffStat?: string };
  failureReason?: string;
}
```

### 4.5 AgentEvent（统一事件流）

```ts
type AgentEvent =
  | { type: "text.delta"; text: string }
  | { type: "text.done"; text: string }
  | { type: "thinking.delta"; text: string }
  | { type: "tool.start"; callId: string; tool: string; title: string; input: unknown }
  | { type: "tool.output"; callId: string; chunk: string }           // bash 输出实时滚动
  | { type: "tool.end"; callId: string; ok: boolean; summary?: string }
  | { type: "file.diff"; path: string; before?: string; after: string; applied: boolean }
  | { type: "permission.request"; approvalId: string }
  | { type: "plan.update"; items: { title: string; status: string }[] } // 引擎自己的待办
  | { type: "usage"; inputTokens: number; outputTokens: number; contextUsed?: number; contextMax?: number }
  | { type: "status"; status: Session["status"] }
  | { type: "error"; message: string; retryable: boolean }
  | { type: "done"; stopReason: "end_turn" | "cancelled" | "budget" | "error" };

interface EventEnvelope {
  seq: number;                  // 全局自增，界面断线重连按 seq 续读
  sessionId: string;
  taskId?: string;
  roomId?: string;
  ts: string;
  event: AgentEvent;
}
```

### 4.6 Approval（审批）

```ts
interface Approval {
  id: string;
  sessionId: string;
  taskId?: string;
  kind: "command" | "file-write" | "file-delete" | "network" | "plan-dispatch" | "merge" | "other";
  title: string;                // 审批卡上的一句话，如「运行 pnpm test」
  detail: unknown;              // 命令 / diff / 任务单
  options: ("allow-once" | "allow-session" | "deny" | "deny-with-reason")[];
  status: "pending" | "allowed" | "denied" | "expired";
  decidedBy?: "user" | "rule";
  createdAt: string; decidedAt?: string;
}
```

### 4.7 Checkpoint（检查点，用于撤销）

```ts
interface Checkpoint {
  id: string;
  sessionId: string;
  turn: number;                 // 第几轮对话之后
  gitRef: string;               // worktree 里的提交，或 stash 引用
  createdAt: string;
}
```

每一轮有文件改动的对话结束时自动打一个检查点。「撤销」就是回到上一个检查点。

---

## 5. 引擎层

### 5.1 AgentRunner 接口（草案）

现有接口是一次性的：`run(params): AsyncIterable<RunnerEvent>`，外加 `healthCheck()`，事件为 `tool_call_start / tool_call_end / tool_call_denied` 等。新接口改为**有状态的会话句柄**（start / prompt / cancel / resume）。迁移时先给 `VercelAIRunner` 写一层适配，让它在新接口下继续可用；契约测试先行。

```ts
interface RunnerCapabilities {
  resume: boolean;              // 能否恢复会话
  cancel: boolean;
  streamingToolOutput: boolean;
  nativeHarnessTools: boolean;  // true = 原生注册；false = 走 MCP
  reportsContext: boolean;      // 能否报告上下文用量
}

interface StartOptions {
  session: Session;
  role: Role;
  cwd: string;
  systemPrompt: string;         // 角色提示词 + 任务说明 / 会议上下文
  harnessTools: HarnessToolName[];
  permissionGate: PermissionGate;   // 所有写文件、跑命令都调用它
  budget?: Task["budget"];
  emit: (e: AgentEvent) => void;
}

type PermissionGate = (req: PermissionRequest) => Promise<"allow" | "deny">;

interface PermissionRequest {
  kind: Approval["kind"];
  tool: string;
  command?: string;             // bash
  paths?: string[];             // 涉及的文件
  diff?: { path: string; before?: string; after: string }[];
}

interface RunHandle {
  prompt(input: { text: string; attachments?: Attachment[] }): Promise<void>;
  cancel(): Promise<void>;      // 中断当前这一轮，会话保留
  dispose(): Promise<void>;
  engineSessionRef(): string | undefined;
}

interface AgentRunner {
  kind: EngineKind;
  capabilities(): RunnerCapabilities;
  start(opts: StartOptions): Promise<RunHandle>;
  resume?(opts: StartOptions, ref: string): Promise<RunHandle>;
}
```

### 5.2 PiRunner（默认引擎）

**接入方式**：使用 `@earendil-works/pi-coding-agent` 的 SDK，在 Runtime 守护进程内为每个 Session 创建一个 Pi 会话。具体 API 以锁定版本的官方文档为准，下面是要点：

1. **模型提供方**：注册一个 `magpie` 提供方，`baseUrl` 为 `http://127.0.0.1:3425/v1`。接口格式先用 `openai-responses`（Magpie 的 `/v1/responses` 已验证可用），`openai-completions` 第 1 周再测。模型列表在启动时从 Magpie 的 `/v1/models` 动态拉取（复用现有 `listProviderModels()` / `provider.models` RPC），不再依赖 Pi 内置模型目录。示意：

   ```ts
   pi.registerProvider("magpie", {
     name: "Magpie",
     baseUrl: "http://127.0.0.1:3425/v1",
     apiKey: fromVault("magpie"),
     api: "openai-responses",            // completions 待实测
     models: await fetchMagpieModels(),  // 需补 contextWindow / maxTokens，未知时给保守默认值
   });
   ```

2. **按会话传 `cwd`**：Pi SDK 的 `cwd` 是按会话指定的。每个会话（尤其是并行任务）都显式传自己的 `cwd`（任务的 worktree），第 1 周写并行测试确认工具不会串目录。

3. **权限拦截**：Pi 没有权限弹窗，但扩展可以监听 `tool_call` 事件，在工具执行前 `block` 并附原因。AI ROOM 注册一个扩展，所有工具调用（内置工具和 MCP 工具）都先经 `permissionGate` → Broker；拒绝时原因交回模型，让它换个做法，不让会话报错退出。不再自己逐个包装工具。

4. **harness 工具**：`dispatch_task`、`complete_task` 等直接注册为 Pi 原生工具（见第 9 节）。

5. **事件转换**：把 Pi 的消息流、工具开始和结束、bash 输出转成 `AgentEvent`（对照表见 5.5）。

6. **上下文与预算**：取消「4 次调用」上限，改为按 token、时间、步数设预算（见第 11 节）。上下文压缩先用 Pi 自带的，不够再改。

7. **隔离兜底**：先在同一进程里跑多个会话。如果出现一个会话卡死、拖垮整个守护进程，就把派出去的任务改成每个任务一个 `pi --mode rpc` 子进程，`AgentRunner` 接口不变。

8. **版本锁定**：Pi 更新很快，`package.json` 锁精确版本，升级前跑一遍基准任务。
   `pi-coding-agent`、`pi-agent-core`、`pi-ai` 三个包必须锁同一个版本：仓库现在是 1.9.0，`pi-coding-agent` 1.9.1 依赖 1.9.1，接入时一起升级。

9. **配置隔离**：Pi 默认会读 `~/.pi/` 和项目里的 `.pi/`（设置、扩展、技能）。SDK 会话传入 AI ROOM 自己的 SettingsManager 和 ResourceLoader，只加载 AI ROOM 指定的内容；第 1 周写测试确认不会加载用户本机的扩展。

10. **MCP**：Pi 1.9.1 自带 MCP 支持，但 SDK 会话不会自动加载，需要显式加 `createMcpExtension()`。不需要自己写 MCP 桥接。

### 5.3 AcpRunner（外接 CLI）

**接入方式**：以子进程启动 ACP agent，通过 stdio 走 JSON-RPC 2.0。AI ROOM 是 ACP 的**客户端**一方。

| 步骤 | ACP 方法 | AI ROOM 侧做的事 |
| --- | --- | --- |
| 握手 | `initialize` | 声明客户端能力：文件读写、终端；记录 agent 能力（是否支持 `session/load`） |
| 新建会话 | `session/new` | 传入 `cwd`（任务的 worktree）和 `mcpServers`（AI ROOM 的 harness MCP 服务，见第 9 节） |
| 恢复会话 | `session/load` | agent 支持时，用保存的 `engineSessionRef` 恢复 |
| 发送消息 | `session/prompt` | 角色提示词放在首条消息的前面（ACP 没有统一的系统提示词字段） |
| 接收进度 | `session/update` 通知 | 消息片段、工具调用、工具调用更新、计划 → 转成 `AgentEvent` |
| 权限请求 | `session/request_permission` | 交给 `permissionGate`，再把选项映射回 agent 给的选项 |
| 中断 | `session/cancel` | 「停止」按钮 |
| 文件和终端 | `fs/*`、`terminal/*`（客户端能力） | agent 通过客户端读写文件、跑命令时，AI ROOM 可以在这里再过一次 Broker |

各引擎的接入情况（第 1 周实测后更新）：

| 引擎 | 接入方式 | 模型和鉴权 | 待实测 |
| --- | --- | --- | --- |
| Gemini CLI | 原生 ACP | 自带 Google 鉴权 | 权限请求粒度 |
| Claude Code | Zed 提供的 ACP 适配器 | 自带订阅或 API key | 权限请求是否全部经过 ACP；能否注入 MCP |
| Codex | Zed 提供的 ACP 适配器 | 自带鉴权；也可走 Magpie 的 `/v1/responses` | 事件粒度；以后可能改为直连 app-server |
| OpenCode | ACP 模式 | 可配 Magpie | 自带权限与 Broker 的叠加效果 |
| 其他 | `acp:custom`，填命令行 | 各自 | — |

**注意**：订阅制 CLI 用的是它们自己的账号和额度，不走 Magpie；AI ROOM 只负责调度并统计时长和步数，token 用量以 agent 上报为准，没有就留空。

### 5.4 ReadonlyRunner 与 VercelAIRunner

- `ReadonlyRunner`：现有引擎 + 只授权 4 个工具（`list_workspace_files`、`read_workspace_file`、`propose_file_change`、`git_readonly`），工具仍在 `packages/tools`，经 Broker 执行。界面上叫「只读安全模式」，会议讨论员默认用它。调用预算（现在是 `service.ts` 里的 `budgetCalls` / `defaultSoloBudget`）改为可配置，默认提到 8。
- `VercelAIRunner`：保持现状，作为 Pi 出问题时的备用。

### 5.5 事件对照表

| 引擎侧 | `AgentEvent` | 界面 |
| --- | --- | --- |
| Pi 文字流 / ACP `agent_message_chunk` | `text.delta` | 消息正文（流式中按节流渲染 Markdown） |
| Pi 思考 / ACP `agent_thought_chunk` | `thinking.delta` | 可折叠的「思考」行 |
| Pi 工具开始 / ACP `tool_call` | `tool.start` | 折叠的活动行 |
| Pi bash 输出 / ACP 终端输出 | `tool.output` | 活动行展开后实时滚动 |
| Pi 工具结束 / ACP `tool_call_update`（完成或失败） | `tool.end` | 活动行打勾或标红，失败时显示原因和重试按钮 |
| 写或编辑工具的参数 / ACP diff 内容 | `file.diff` | 右侧文件变更面板 |
| 权限拦截 / ACP `request_permission` | `permission.request` | 输入框上方的审批卡 |
| ACP `plan` | `plan.update` | 检视面板「协作步骤」 |
| 用量回报 | `usage` | 状态行：上下文、token、预算 |
| 一轮结束 | `done` | 会话状态更新，必要时发系统通知 |

---

## 6. 权限与 Broker

### 6.1 三种权限模式

在输入框下方一键切换，每个 Session 和 Task 各自记录。

| 动作 | ask（每次询问，默认） | auto-edit（本会话允许编辑） | full-auto（全自动） |
| --- | --- | --- | --- |
| 读工作区内文件 | 放行 | 放行 | 放行 |
| 写或编辑工作区内文件 | 审批卡 | 放行 | 放行 |
| 删除工作区内文件 | 审批卡 | 审批卡 | 放行 |
| 运行白名单命令（如 `pnpm test`、`ls`、`git status`） | 审批卡 | 放行 | 放行 |
| 运行其他命令 | 审批卡 | 审批卡 | 放行 |
| 联网（curl、包安装等） | 审批卡 | 审批卡 | 审批卡 |
| 工作区外路径、敏感文件、危险命令 | **硬拒绝** | **硬拒绝** | **硬拒绝** |

`full-auto` 的前提：工作区在 worktree 里，或者有检查点可以撤销。不满足就不允许切到这个模式。

### 6.2 判断顺序

```
请求到达 permissionGate
  1. 硬拒绝规则命中？                   → deny（并告诉模型原因）
  2. 命中本会话的「总是允许」规则？      → allow
  3. 按权限模式表判断为「放行」？        → allow
  4. 其余                               → 创建 Approval，弹审批卡，等待用户
```

### 6.3 硬拒绝规则（初版）

- 路径：任务 `cwd` 以外的写入；`~/.ai-room/`（SQLite 和 `vault.enc.json`）；`~/.ssh`、`~/.aws`、`.env*`、钥匙串相关。
- 命令：`rm -rf` 一类的递归删除、`sudo`、`git push --force`、`git reset --hard`（主仓库上）、`curl … | sh`、修改 shell 配置文件。
- 规则写在一个可编辑的配置文件里，界面上可以查看。

### 6.4 审批卡

- 选项：**允许一次 / 本会话总是允许 / 拒绝 / 拒绝并说明原因**，对应快捷键 1–4（沿用现有 1–9 快捷键逻辑）。
- 「本会话总是允许」会生成一条规则，比如「允许 `pnpm *`」，存进 `sessionAllowList`。
- 后台任务的审批卡标明来源：「[编码 · 任务 #3] 运行 `pnpm test`」。一个任务等审批时，其他任务照常跑。
- 侧栏「需要你」分组 = 有待审批的会话和任务；办公室看板上对应角色显示「等你批」。

---

## 7. 对话与 Room

### 7.1 单聊

一个 Session 对应一个 Role。在单聊里可以随时切换模型（`pi` 引擎换 `model` 立即生效）或切换引擎（新建一个 Session，把最近的对话摘要带过去）。

### 7.2 三种 Room 模式

所有 Room 共用一个模型，只是发言规则不同。

| 模式 | 谁发言 | 何时结束一轮 | 产出 |
| --- | --- | --- | --- |
| 群聊 `group` | 用户发言；被 @ 的角色回复；没有 @ 时只有助手回复 | 每条消息 | 消息；可以随时「把这个派给 @编码」 |
| 圆桌 `roundtable` | 按参会顺序依次发言，每轮结束后主持人做小结 | 所有人发言一次 | 每轮小结；最后给出观点汇总，可转成任务单 |
| 会议室 `meeting` | 主持人按议程点名发言，可以追问 | 每个议程项得出结论 | **结构化任务单（Plan）** |

### 7.3 发言调度

- 每次轮到某个角色，Runtime 给它对应的参会 Session 发一条消息，等它的 `done` 事件后再推进。
- 每个发言设单独的预算（默认 token 上限 + 60 秒超时），超时就跳过并在纪要里记一笔。
- 用户随时可以插话；插话会打断当前的轮转，由主持人决定接下来谁发言。
- 圆桌默认最多 3 轮，会议室按议程项数控制。

### 7.4 参会者的上下文

为了控制成本，参会角色**不拿完整的会议记录**，每次发言时拿到的是：

```
角色设定
+ 会议简介（主题、项目目录、议程）
+ 滚动纪要（由主持人维护，控制在约 1–2k token）
+ 最近 N 条发言（默认 6）
+ 点名或 @ 给它的问题
```

讨论员默认用 `readonly` 引擎，可以读项目文件但不能改，这样讨论有依据又不会误改。

### 7.5 从会议到任务单

1. 议程走完，或用户点「结束并派遣」，主持人调用 harness 工具 `submit_plan`，按 4.4 的格式提交任务单。
2. Runtime 校验任务单：角色存在、依赖没有环、`workdir` 在允许范围内、需要 worktree 的目录是 git 仓库。校验不通过就把错误交回主持人修改。
3. 弹出一张**总闸审批卡**：「批准派遣 4 个任务」。卡片可以展开逐条修改负责角色、权限模式和预算，也可以删掉某条。
4. 用户批准后，Plan 状态改为 `approved`，任务交给调度器。
5. 设置里可以对某个 Room 打开「会后自动派遣」，跳过总闸。默认关闭。

---

## 8. 调度与并行执行

### 8.1 任务状态机

```
pending ──依赖全部 done──▶ ready ──调度器选中──▶ running ⇄ waiting_approval
                                                   │
                                        complete_task
                                                   ▼
                                              verifying（跑 checks）
                                         失败 │      │ 通过
                                              ▼      ▼
                          attempts < max ◀── 返工   reviewing（审查角色）
                          → ready（带反馈）          失败 │   │ 通过
                          attempts = max                 ▼   ▼
                          → blocked（交给用户）    返工     merging
                                                               │ 无冲突 / 冲突处理完
                                                               ▼
                                                             done

任意阶段：用户取消 → cancelled；守护进程重启 → interrupted；预算耗尽 → blocked
依赖任务失败或被取消 → 下游任务 blocked
```

### 8.2 并发限制

| 限制 | 默认值 | 原因 |
| --- | --- | --- |
| 全局并发 | 3 | 机器负载、审批卡别太多 |
| 每个引擎 | Claude 2 / Codex 2 / Gemini 2 / Pi 3 | 订阅制 CLI 有频率限制 |
| 每个角色 | `role.maxConcurrent`，默认 1 | 保证同一角色的任务顺序可预期 |
| 同一仓库、未隔离的写任务 | 1（写锁） | `output-dir` 以外不隔离就只能串行 |
| Magpie 网关 | 按网关能力配置 | 避免把本机网关压垮 |

全部可在设置里改。

### 8.3 调度算法

```
on 任务状态变化 / 并发槽释放 / 定时 5 秒:
  for task in plan.tasks where status == "pending":
      if 所有 dependsOn 都是 done: task.status = "ready"
      if 有 dependsOn 是 failed/cancelled/blocked: task.status = "blocked"

  ready = 按 (priority desc, createdAt asc) 排序的 ready 任务
  for task in ready:
      if 全局槽满: break
      if 引擎槽满 / 角色槽满 / 写锁被占: continue
      prepareIsolation(task)        // 8.4
      startTaskSession(task)        // 8.5
      task.status = "running"
```

调度器在守护进程里运行，状态全部落在 SQLite，重启后从数据库恢复。

### 8.4 隔离

| 方式 | 适用 | 做法 |
| --- | --- | --- |
| `worktree` | 改代码 | `git worktree add .airoom/wt/<task-id> -b airoom/<task-id> <baseCommit>`；`baseCommit` 取派遣时主分支的 HEAD；有依赖时取依赖任务合并后的提交 |
| `output-dir` | 文档、数据、报告 | 创建 `<workdir>/.airoom/out/<task-id>/`，任务只能写这个目录，源文件只读 |
| `shared-readonly` | 只读分析 | 直接用原目录，禁止一切写入 |

- 目录不是 git 仓库时，不能用 `worktree`，只能用 `output-dir` 或串行执行。界面提示用户先 `git init`。
- `.airoom/` 自动加进 `.git/info/exclude`，不污染项目。
- 清理用 `git worktree remove` 和 `git worktree prune`，不用 `rm -rf`（本机代理环境也会拒绝）。

### 8.5 启动任务会话

1. 新建 `kind: "task"` 的 Session，`cwd` = worktree 或原目录。
2. 拼系统提示词：角色设定 + 任务说明模板：
   ```
   你在 AI ROOM 中执行任务「{title}」，来自会议「{room.title}」。
   目标：{brief}
   工作目录：{cwd}（只在此目录内修改）
   验收标准：{acceptance.criteria}；完成后会自动运行：{acceptance.checks}
   依赖任务的结果：{依赖任务的 result.summary}
   遇到需要决策的问题，用 ask_room 提问；完成后必须调用 complete_task。
   ```
3. 注入 harness 工具：`report_progress`、`ask_room`、`complete_task`（Pi 原生注册；ACP 通过 MCP）。
4. 用户在办公室看板或会议室里点任务，就能打开它的会话，像单聊一样看过程、插话、中断。

### 8.6 验收与返工

1. agent 调用 `complete_task(summary, artifacts)` 后，任务进入 `verifying`。没调用就结束了一轮，Runtime 提醒它一次，再不调用就按失败处理。
2. **自动检查**：在任务的 worktree 里依次运行 `acceptance.checks`（经过 Broker，白名单命令自动放行）。
3. **审查**：检查通过后，派一个审查角色（默认和执行角色用不同的模型）看 diff、任务说明和验收标准，用 `review_result(pass, feedback)` 给结论。审查角色只读。
4. 不通过：`attempts + 1`，把失败的检查输出或审查意见附加到任务说明里，回到 `ready`，原 worktree 保留，在原会话里接着改。
5. 超过 `maxAttempts` → `blocked`，在「需要你」里出现，附上失败原因。

### 8.7 合并

1. 通过审查的任务进入 `merging`。按依赖的拓扑顺序**一次只合并一个**。
2. 默认先弹「合并」审批卡（检视面板里按任务看 diff），设置里可改为自动合并。
3. 合并方式：在主工作区执行 `git merge --no-ff airoom/<task-id>`，提交信息带任务标题和 ID。
4. 有冲突：先中止合并，然后由用户选择：派一个合并任务（在新 worktree 里 rebase 并解决冲突），或者自己处理。
5. 合并成功后清理 worktree 和分支，下游任务以新的 HEAD 为基础开工。

### 8.8 结果回写

- 每个任务结束时，在原 Room 发一条结果消息（摘要、改动文件数、链接到会话）。
- Plan 全部结束后，助手对照会议结论做一次汇总：做完了什么、哪些 `blocked`、接下来建议做什么。
- 同时发系统通知。

### 8.9 中断与恢复

- **用户中断**：任务的「停止」= `RunHandle.cancel()`，会话保留，状态改为 `interrupted`，可以补充说明后继续。
- **守护进程重启**：启动时扫描 `running` 和 `waiting_approval` 的任务。
  - 引擎支持恢复（Pi 会话文件、ACP `session/load`）→ 恢复会话，发一条「你被中断了，请检查当前状态后继续」；
  - 不支持 → 标记为 `interrupted`，给「继续」按钮，用新会话加任务说明和 `git diff` 摘要接着做。
- 待审批的 Approval 存在 SQLite 里，重启不会丢（与现在一致）。worktree 里的改动也都在。

---

## 9. 助手 Agent 与 harness 工具

助手不是一个单独开发的东西，它就是一个 `canDispatch: true` 的角色，挂上下面这组工具。单聊里的「把这三件事分给 Codex 和 Gemini」和会议后的自动派遣，最后都进同一个调度器。

### 9.1 工具清单

| 工具 | 参数（简） | 谁能用 | 作用 |
| --- | --- | --- | --- |
| `list_roles` | — | 助手 | 看有哪些角色、各自擅长什么 |
| `dispatch_task` | `title, brief, roleId, workdir, isolation, dependsOn, acceptance, permission, budget` | 助手 | 单个任务派遣；多个任务时自动组成一个 Plan，同样经过总闸 |
| `submit_plan` | `summary, tasks[]` | 主持人 | 会议结束时提交任务单 |
| `list_tasks` | `planId?, status?` | 助手 | 查任务状态 |
| `get_task` | `taskId` | 助手 | 查任务详情、结果、失败原因 |
| `cancel_task` | `taskId` | 助手 | 取消任务（需用户确认） |
| `post_to_room` | `roomId, text` | 助手、主持人 | 在 Room 里发言或发汇总 |
| `create_room` | `mode, title, roleIds, workdir, agenda?` | 助手 | 主动拉一个会议 |
| `report_progress` | `text, percent?` | 执行角色 | 汇报进度，显示在看板上 |
| `ask_room` | `question` | 执行角色 | 卡住时回原 Room 提问，任务暂停等答复 |
| `complete_task` | `summary, artifacts[]` | 执行角色 | 提交结果，进入验收 |
| `review_result` | `taskId, pass, feedback` | 审查角色 | 给出审查结论 |

### 9.2 提供方式

- **Pi 引擎**：在创建会话时按 `role.harnessTools` 注册为原生工具，工具实现直接调用 Runtime 内部函数。
- **ACP 引擎**：Runtime 在本机起一个 MCP 服务（只监听 `127.0.0.1`，每个会话一个 token，token 决定这个会话能用哪些工具），在 `session/new` 时通过 `mcpServers` 传给 agent。
- 两种方式背后是同一份工具实现。

### 9.3 防失控

- 执行角色默认 `canDispatch: false`，不能再派任务。
- 派遣深度上限 2（助手派出的任务里，如果角色允许，最多再派一层）。
- 单个 Plan 的任务数上限默认 10；单日 token 总预算可配置，超了就暂停调度并提醒。
- `cancel_task`、合并、联网等操作仍然要经过用户审批。

---

## 10. 存储（SQLite）

**在现有表上演进，写迁移脚本，不另起一套。** 现有数据库（`packages/storage/src/index.ts`）已有：`workspaces`、`tasks`、`subtasks`、`runs`、`handoffs`、`changesets`、`events`、`messages`、`command_approvals`、`settings`。对应关系：

| 本文概念 | 现有表 | 做法 |
| --- | --- | --- |
| Session（一次连续对话） | `tasks`（现有 `task` 指一个对话） | 改名为 `sessions`，加 `engine_session_ref`、`cwd`、`permission` |
| Task（任务单里的任务） | `subtasks`、`handoffs`、`depends_on` 字段 | 在此基础上扩展为新 `tasks`（改名后不再冲突） |
| AgentEvent | `events`（已带 `seq`） | 加 `task_id`、`room_id`、`event_json` 和索引 |
| 消息 | `messages` | 沿用 |
| Approval | `changesets` + `command_approvals` | 统一为 `approvals`，扩展 `kind`；或保留两表加视图 |
| 会话白名单 | `command_approvals` 里的 `session_allowlist` 策略 | 沿用 |
| 运行记录 | `runs` | 沿用，挂到 session / task 上 |

需要新增或调整的表（字段与第 4 节类型一一对应）：

| 表 | 内容 |
| --- | --- |
| `roles` | 角色配置 |
| `sessions` | 会话，含 `engine_session_ref`、`cwd`、`permission`、`allow_list` |
| `events` | 统一事件流：`seq`（自增主键）、`session_id`、`task_id`、`room_id`、`ts`、`event_json`；按 `session_id, seq` 和 `task_id, seq` 建索引 |
| `rooms` | Room 与纪要 |
| `room_messages` | Room 里的发言（也可以从 `events` 推导，单独存便于渲染） |
| `plans` | 任务单 |
| `tasks` | 任务与运行时字段 |
| `approvals` | 审批（由 `changesets` + `command_approvals` 演进，扩展 `kind`） |
| `checkpoints` | 检查点 |
| `usage_daily` | 按日、角色、模型汇总的用量，用于预算和成本 |

- 大块输出（长 bash 日志、大 diff）超过阈值时写到 `~/.ai-room/blobs/`，事件里只存引用。
- `events` 定期归档旧会话，防止数据库无限增长。

---

## 11. 预算、上下文与成本

- **预算单位**：token（Pi 引擎准确；ACP 引擎以 agent 上报为准）、时间、步数（工具调用次数）。任务、会话、Plan、单日四级，取最先触达的。
- **触达预算**：先提醒 agent 收尾，宽限一步；仍未完成则停止，任务标为 `blocked`，原因写「预算用完」，用户可以一键加预算继续。
- **状态行**：输入框下方显示 `模型 · 目录 · 上下文 62% · 本轮 12.3k token · 预算 40%`。
- **上下文**：Pi 引擎用自带压缩；上下文超过 80% 时状态行变色并提示，可手动「压缩」或「新开会话并带摘要」。
- **成本**：Magpie 模型按模型价格表估算；订阅制 CLI 只统计时长和步数。

---

## 12. 跨端

### 12.1 在其他设备上控制 AI ROOM（第 7–8 周）

- 守护进程现有 HTTP 接口加一层鉴权：配对时生成长期 token，手机扫码保存。
- 默认只监听 `127.0.0.1`；用户打开「远程访问」后才监听局域网或 Tailscale 地址。不建议直接暴露到公网。
- 事件推送用 WebSocket，按 `seq` 断线续读。
- 移动端页面只做三件事：看任务和会议进度、**处理审批卡**、在单聊或 Room 里发消息。
- 有新的待审批时推送通知（先做 macOS 系统通知，手机推送后做）。

### 12.2 调用另一台机器上的 CLI（排在最后）

- 新增 `RemoteAcpRunner`：在对方机器上跑一个很薄的代理，把 ACP 的 stdio 转成 WebSocket；本机 AI ROOM 当客户端。
- 权限照样经过本机 Broker；对方机器上的文件路径规则单独配置。

---

## 13. 界面与数据的对应

| 界面 | 数据来源 |
| --- | --- |
| 侧栏「需要你 / 进行中 / 已完成」 | `sessions.status` + 待审批数 + `tasks.status` |
| 单聊消息流 | 该 Session 的 `events` |
| 活动行、展开的命令输出 | `tool.start / tool.output / tool.end` |
| 审批卡 | `approvals`（`pending`） |
| 右侧文件变更面板 | `file.diff`；任务会话按 worktree 的 `git diff` |
| 检视面板「协作步骤」 | `plan.update`；任务会话显示所属 Plan 的任务列表 |
| 状态行 | `usage` + 预算 |
| 群聊、圆桌、会议室 | `rooms` + `room_messages` + 纪要 |
| 办公室看板 | `tasks`（按角色分组：忙 / 等审批 / 空闲 / 卡住） |
| 角色卡馆 | `roles`（卡片即角色配置入口） |

---

## 14. 实施分期（与 ROADMAP 对应）

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| 第 0 周 | `git init` 与基线提交；`pnpm release:local`；定改名方案（`task` → `session`）和新 `AgentRunner` 接口；5 个基准任务 + 1 个多 agent 任务 | 基线可回滚；一键安装可用 |
| 第 1 周 | Pi SDK 与 ACP 实测（第 15 节清单）；写 `docs/engine-selection.md` | 默认引擎裸跑完成 3/5 基准任务 |
| 第 2–3 周 | 改名迁移；`AgentEvent` 在现有 `events` 表上扩展；新 `AgentRunner` 接口 + 新 PiRunner（Vercel 走适配层）；AcpRunner 先接 Claude Code 一家（可顺延到第 4 周）；Broker 三种模式与审批卡；Role 绑定引擎和模型 | AI ROOM 内完成 4/5 基准任务，命令和写文件都经过审批卡 |
| 第 3–4 周 | 路线图「能干活」8 项：中断、过程可见、权限模式、会话恢复、检查点撤销、输入效率、模型切换、长任务；harness 工具 + 助手角色（单聊里派遣单个任务） | 连续 3 天每天完成 3 件真实工作 |
| 第 5–6 周 | 第一批：会议室 → 任务单（`submit_plan`）→ 总闸 → 调度 → worktree 隔离 → 自动检查 → 合并 → 回写；第二批：群聊（@）、圆桌、审查角色、冲突自动处理 | 多 agent 基准任务端到端跑通：会议 → 派遣 → 两个角色并行 → 合并；中途重启能恢复 |
| 第 7–8 周 | 办公室看板接任务状态；远程访问与手机审批；界面打磨（深色模式、Diff 分栏等） | 日常默认打开 AI ROOM |

---

## 15. 第 1 周实测清单

### Pi（默认引擎）

- [ ] 通过自定义提供方连上 Magpie（`http://127.0.0.1:3425/v1`），`group/cheap-first` 和一个强模型都能跑通工具调用。
- [ ] 两个会话分别用不同 `cwd` 同时运行，确认工具不会串目录。
- [ ] 在写、编辑、bash 执行前拦截，拒绝后模型能换做法继续，不崩会话。
- [ ] 事件粒度：文字流、工具开始和结束、bash 输出能否实时拿到。
- [ ] 中断当前一轮后能接着说；会话能保存并在进程重启后恢复。
- [ ] 上下文快满时的压缩效果（用便宜模型时）。
- [ ] 注册一个自定义工具（如 `complete_task`）并被模型正确调用。
- [ ] 打进 Electron 后体积和启动时间。

### ACP（外接）

- [ ] Gemini CLI 原生 ACP：新建会话、发消息、权限请求、中断。
- [ ] Claude Code 适配器：权限请求是否都经过 `request_permission`；`mcpServers` 注入是否生效。
- [ ] Codex 适配器：同上，另测能否走 Magpie。
- [ ] 每家是否支持 `session/load`（会话恢复）。

### 编排

- [ ] 非 git 目录和 git 目录下分别创建、清理 worktree / output-dir。
- [ ] 两个任务并行改同一仓库的不同文件，逐个合并无冲突；人为制造一次冲突，走一遍处理流程。

---

## 16. 未决问题

1. **ACP 引擎的权限双层叠加**：Claude Code 等自带权限设置，和 Broker 叠加时以谁为准？初步方案：把 agent 侧设为「全部询问」，所有请求都上抛给 AI ROOM 统一判断。需要实测是否每家都支持。
2. **ACP 引擎绕过客户端直接写盘**：如果 agent 不走 `fs/*` 而是自己写文件，Broker 只能在事后通过 worktree 的 diff 看到。对策：这类引擎默认必须在 worktree 里跑，靠合并前的审批把关。
3. **会议纪要由谁维护**：主持人每轮更新会增加成本，是否改为每 N 条更新一次或用便宜模型专门做纪要。
4. **任务之间的产物传递**：除了 `result.summary`，是否需要一个共享的产物目录（如 `.airoom/shared/<plan-id>/`）。
5. **多个 Plan 同时运行时的优先级**：先到先得，还是按 Room 设优先级。
6. **非代码任务（合同汇总等）的审查标准**：自动检查只能做格式校验，主要靠审查角色。

---

## 17. 与现有代码的对应（已核对）

| 现有 | 改动 |
| --- | --- |
| `packages/contracts` 里的 `AgentRunner`（一次性 `run()` + `healthCheck()`）、`RunnerEngineKind`（`builtin-pi` / `builtin-vercel` / `builtin-demo` / `external-cli-isolated`） | 按第 5.1 节改为有状态句柄；`external-cli-isolated` 改为 `acp:*` |
| `packages/runners/src/pi.ts`（`pi-agent-core` + `getModel`） | 删除，新 PiRunner 用 Pi SDK 会话（D5） |
| `packages/tools`（4 个工具）+ `packages/broker` | 保留，作为 `ReadonlyRunner` 的工具白名单（D4）；Broker 加三种权限模式 |
| `packages/runners` 里的 VercelAIRunner | 保留为备用 |
| `packages/runners/src/demo.ts` | 保留，仅用于演示模式 |
| `packages/runtime/src/service.ts` | 新增 Scheduler、Room 服务、harness 工具、MCP 服务；`listProviderModels()` 复用给 Pi 的 Magpie 提供方；`budgetCalls` / `defaultSoloBudget` 改为可配置的 token、时间、步数预算 |
| `packages/runtime/src/ipc.ts` | 新增 `room.*`、`plan.*`、`task.*`、`approval.*`、`role.*`、`events.subscribe` |
| `CommandApprovalRecord`、`commandApprovalPolicy: 'always_ask' \| 'session_allowlist'` | 沿用，扩展为三种权限模式 |
| SQLite（`packages/storage/src/index.ts`） | 按第 10 节在现有表上演进，写迁移脚本 |
| `apps/studio/app.js` | `renderApprovalCard` 扩展 `kind`；`renderActivityLine` 支持实时输出；新增 Room 视图、Plan 总闸卡、办公室看板接任务状态 |
| `apps/desktop/main.mjs` | RPC 白名单加入新方法 |

---

## 18. 与代码核对结论（2026-12-11）

依据：现有代码（`packages/*`）和本地解包的 Pi 1.9.1 文档（`docs/sdk.md`、`extensions.md`、`models-configuration.md`）。

1. **4 工具内核不在 PiRunner 里。** 4 个工具在 `packages/tools`，经 Broker 执行；`pi.ts` 和 `vercel.ts` 都通过 `params.tools` / `callTool` 使用它们。所以「只读安全模式」= 现有引擎 + 4 工具授权，旧 `pi.ts` 可以直接删除（D4、D5）。
2. **「4 次调用」是 Runtime 的预算，不是引擎限制。** 来自 `service.ts` 的 `budgetCalls`（auto 模式 2）和 `defaultSoloBudget`（solo 模式 4）。
3. **数据库已有一半结构。** `events`（带 `seq`）、`command_approvals` + `session_allowlist`、`subtasks` / `handoffs` / `depends_on`、`changesets` 都已存在，第 10 节改为演进。
4. **命名冲突。** 现有 `task` 指一个对话，与本文的 Task（任务单里的任务）冲突。建议把现有 `task` 改名为 `session`，在第 0 周定方案、在迁移脚本里一次改完（表名、contracts 类型、RPC 方法名、`app.js`）。
5. **`AgentRunner` 要改形状。** 现有是一次性 `run()`；中断、续聊、恢复需要有状态的 start / prompt / cancel / resume（第 5.1 节）。
6. **Pi 自带 MCP。** SDK 会话加 `createMcpExtension()` 即可，不需要自写桥接；ACP 引擎仍通过 `session/new` 的 `mcpServers` 注入。
7. **权限拦截用扩展钩子。** Pi 扩展的 `tool_call` 事件可以 `block` 并附原因，覆盖内置工具和 MCP 工具。
8. **配置隔离。** 必须传入自定义 SettingsManager / ResourceLoader，不读 `~/.pi` 和项目 `.pi/`。
9. **接口格式。** `openai-responses` 已确认 Magpie 支持；`openai-completions` 待测。
10. **版本。** 仓库锁的是 `pi-agent-core` / `pi-ai` 1.9.0，`pi-coding-agent` 1.9.1 依赖 1.9.1，三个包一起升级并锁定。
11. **仍需实测（第 15 节）**：并行会话的 `cwd` 隔离、`tool_call` 拦截后会话是否继续、Electron 打包体积、ACP 各家权限粒度。
