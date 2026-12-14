# task → session 改名方案

- 状态：已定稿（用户 2026-12-11 确认：UI 文案不动只改代码内部命名；data-action 动作名不改；真库迁移留到第 2–3 周接新引擎时先备份一次性执行）
- 依据：[architecture.md](./architecture.md) 第 18 节第 4 条、第 10 节；[ROADMAP.md](./ROADMAP.md) 第 0 周「架构定稿」
- 背景：现有代码里的 `task` 实际指「一个对话」，架构里的 `Task` 指「被派出去执行的任务」。为给真正的 Task 腾出名字，把现有 `task` 全部改名为 `session`。本阶段**只出方案，不改代码**。

---

## 0. 一句话结论

**一次性全量改名，不做双写兼容。** 因为：数据库是本地 SQLite（单机、可控）、没有外部消费者、不是 git 仓库的对外 API、改名方案在第 0 周就定、第 2–3 周才真正接新引擎写新代码。做法是：**先写 SQLite 迁移脚本把表迁到新名 + 新增 Session 需要的列，再用「整词替换 + 人工复核」一次性改代码并跑全量测试**。迁移脚本只做数据搬运，代码改动一次提交完成。

> 注意：`apps/studio/app.js` 是浏览器端 `<script>`，没有构建期类型检查来兜底，改错只会在运行时暴露；所以对它的替换必须逐条人工核对（见第 5 节风险）。

---

## 1. 现状盘点（已核对现有代码）

### 1.1 数据库表（`packages/storage/src/index.ts` 第 70–213 行）

| 现有表 | 说明 | 与 target 数据模型的关系 |
| --- | --- | --- |
| `tasks` | **现有 `task` = 一次对话** | → 改名为 `sessions`，并按 Session 加列（见 1.4） |
| `subtasks` | 父任务下的子任务，`parent_task_id → tasks(id)` | 保留，`parent_task_id` 改指向 `sessions(id)`；后续演进为架构里的 Task 基础 |
| `runs` | 一次运行记录，`task_id → tasks(id)` | 保留，`task_id → session_id`（指向 `sessions`） |
| `handoffs` | 子任务交接，`task_id → tasks(id)` | 保留，`task_id → session_id` |
| `changesets` | 先提案后审批的文件变更，`task_id → tasks(id)` | 保留，`task_id → session_id` |
| `events` | 事件流（`seq` 自增），`task_id → tasks(id)` | 保留，`task_id → session_id` |
| `messages` | 对话消息，`task_id → tasks(id)` | 保留，`task_id → session_id` |
| `command_approvals` | 命令审批，`task_id → tasks(id)` | 保留，`task_id → session_id` |
| `workspaces` | 工作区 | 不动 |
| `settings` | 键值设置 | 不动 |

**关键：8 张表里有 7 张通过 `task_id` / `parent_task_id` 外键指向 `tasks`。** 改 `tasks` 表名时，所有指向它的外键列名和引用必须同步迁移，否则 `REFERENCES tasks(id)` 全部失效。

### 1.2 contracts 类型（`packages/contracts/src/index.ts`，27 处 `task`）

改名清单（左侧现有 → 右侧目标）：

| 现有 | 目标 | 备注 |
| --- | --- | --- |
| `TaskRecord` | `SessionRecord` | 现有 `TaskRecord` 描述的是一个对话 |
| `TaskStatus` | `SessionStatus` | 现有状态值 `'ready' \| 'planned' \| 'waiting' \| 'running' \| 'paused' \| 'pending_approval' \| 'done' \| 'failed' \| 'cancelling' \| 'cancelled' \| 'needs_check'` 整体迁移到 Session 语义；架构 TaskStatus 另建 |
| `TaskSource` | `SessionSource` | `'desktop' \| 'meeting' ...` 语义仍是会话来源，改名即可 |
| `TaskDetailSnapshot` | `SessionDetailSnapshot` | 其字段 `task: TaskRecord` → `session: SessionRecord` |
| `TrashStateSnapshot.archived/deleted: TaskRecord[]` | `SessionRecord[]` | 只换元素类型 |
| `SubtaskRecord.parentTaskId` | `SubtaskRecord.parentSessionId` | 字段改名 |
| `HandoffRecord.taskId` | `HandoffRecord.sessionId` | 字段改名 |
| `ChangeSetRecord.taskId` | `ChangeSetRecord.sessionId` | 字段改名 |
| `PersistedRunRecord.taskId` | `PersistedRunRecord.sessionId` | 字段改名 |
| `PersistedEventRecord.taskId` | `PersistedEventRecord.sessionId` | 字段改名 |
| `PersistedMessageRecord.taskId` | `PersistedMessageRecord.sessionId` | 字段改名 |
| `CommandApprovalRecord.taskId` | `CommandApprovalRecord.sessionId` | 字段改名 |
| 各 `task.*` RPC 的入参键 `taskId` | `sessionId` | 见 1.3 |

> `AgentRunner` 相关（`RunStartParams` / `RunnerEvent` / `AgentRunner` 等）里的 `task` 与此无关，**本次不动**，由 `agent-runner-interface.md` 单独处理。

### 1.3 RPC 方法名（`packages/runtime/src/ipc.ts` 第 99–190 行 + `apps/desktop/main.mjs` 白名单第 60–65 行）

| 现有 RPC | 目标 RPC | service 方法 |
| --- | --- | --- |
| `task.list` | `session.list` | `listTasks` → `listSessions` |
| `task.projectBoard` | `session.projectBoard` | `getProjectBoard`（内部字段改名） |
| `task.get` | `session.get` | `getTaskDetail` → `getSessionDetail` |
| `task.create` | `session.create` | `createTask` → `createSession` |
| `task.approvePlan` | `session.approvePlan` | `approveAutoPlan` |
| `task.subtask.create` | `session.subtask.create` | `createSubtask` |
| `task.subtask.run` | `session.subtask.run` | `runSubtasks` |
| `task.pause` | `session.pause` | `pauseTask` → `pauseSession` |
| `task.resume` | `session.resume` | `resumeTask` → `resumeSession` |
| `task.cancel` | `session.cancel` | `cancelTask` → `cancelSession` |
| `task.rename` | `session.rename` | `renameTask` → `renameSession` |
| `task.pin` | `session.pin` | `pinTask` → `pinSession` |
| `task.move` | `session.move` | `moveTask` → `moveSession` |
| `task.archive` | `session.archive` | `archiveTask` → `archiveSession` |
| `task.delete` | `session.delete` | `deleteTask` → `deleteSession` |
| `task.restore` | `session.restore` | `restoreTask` → `restoreSession` |
| `task.purge` | `session.purge` | `purgeTask` → `purgeSession` |
| `task.note` | `session.note` | `appendTaskNote` → `appendSessionNote` |
| `task.attachWorkspace` | `session.attachWorkspace` | `attachWorkspace`（参数 `taskId` → `sessionId`） |
| `task.sendMessage` | `session.sendMessage` | `sendChatMessage`（参数 `taskId` → `sessionId`） |
| `trash.list` / `trash.clear` | 保持（作用于 session 回收站） | `getTrashState` / `clearTrash` |

`handoff.*` / `changeset.*` / `command.*` / `room.*` / `settings.*` / `character.*` / `provider.*` / `workspace.*` / `daemon.*` **方法名不变**，但其中涉及 `taskId` 参数键的改为 `sessionId`（`changeset.list`、`room.*` 内引用的会话 id 等）。

### 1.4 `tasks` 表 → `sessions` 表的列变化（对齐 architecture.md 4.2 / 第 10 节）

现有 `tasks` 列（`create`：`id, workspace_id, title, prompt, mode, source, origin, lead_role_id, engine, provider, model_id, status, budget_calls, spent_calls, output_text, notes_json, evidence_json, created_at, updated_at`；迁移期追加过 `pinned / archived_at / deleted_at`）。

迁移到 `sessions` 时：

- 保留全部现有列（语义：一次对话的元数据）。
- **新增**（Session 需要的）：`kind TEXT NOT NULL DEFAULT 'chat'`（`chat \| room-participant \| task`）、`engine_session_ref TEXT`（引擎侧会话 ID，用于恢复）、`cwd TEXT`、`permission TEXT NOT NULL DEFAULT 'ask'`、`session_allowlist_json TEXT NOT NULL DEFAULT '[]'`、`room_id TEXT`、`task_id TEXT`（指向未来的新 `tasks`，本阶段先留空）、`usage_json TEXT NOT NULL DEFAULT '{"inputTokens":0,"outputTokens":0}'`。
- 未来真正的 `tasks` 表（新名，装架构里「任务单里的任务」）本阶段**先不建**，只在迁移里把 `subtasks` 明确为它的雏形，第 2–3 周再新增。迁移脚本给 `sessions` 预置 `task_id` 空列，避免第 2 周再加列。

### 1.5 前端 `apps/studio/app.js`（384 处 `task`）

必须逐项核对的前端标识符（已 grep 统计）：

| 现有标识符 | 次数 | 目标 |
| --- | --- | --- |
| `ui.activeTaskId` | 28 | `ui.activeSessionId` |
| `ui.activeDetail` | 24 | 保留名（语义仍是当前会话详情），或 `ui.activeSessionDetail`，二选一全局统一 |
| `ui.tasks` | 17 | `ui.sessions` |
| `ui.trashState` | 11 | 保留名（回收站），元素类型换成 `SessionRecord` |
| `ui.lastTaskStatuses` | 1 | `ui.lastSessionStatuses` |
| `activeDetail?.task`（详情对象里的 `task` 字段） | 多处 | `activeDetail?.session` |
| 所有 `rpc('task.*', {taskId})` 调用 | 见 1.3 | `rpc('session.*', {sessionId})` |
| DOM `data-action="pause-task"` 等 | 若干 | 动作名保持（UI 语义），或统一改 `pause-session`，需与事件绑定同步改，**建议本次保持 data-action 字符串不变，只改 RPC 与状态变量**，缩小风险面 |
| 文案「任务」→ 是否改「会话」 | — | **UI 文案是否把「任务」改「会话」需用户拍板**（用户可见措辞，见第 6 节待确认） |

`apps/desktop/main.mjs`（23 处）：主要是 `rendererMethods` 白名单里的 `'task.*'` 字符串（第 60–65 行），按 1.3 全部换成 `'session.*'`。

### 1.6 runtime 内部（`packages/runtime/src/service.ts`，709 处）

全部 `*Task*` 方法、局部变量、`this.#storage.*Task*` 调用、`CreateTaskInput` 类型、`LiveUpdateEvent.taskId`、`#activeControllers` 的键语义都跟随改名。`LiveUpdateEvent` 里 `taskId` → `sessionId` 会影响 `apps/desktop/main.mjs` 转发与 `app.js` 订阅处理（`update.taskId`），需同批改。

---

## 2. 受影响文件总表

| 层 | 文件 | `task` 出现 | 改法 |
| --- | --- | --- | --- |
| contracts | `packages/contracts/src/index.ts` | 27 | 类型/字段改名（1.2） |
| storage | `packages/storage/src/index.ts` | 219 | 表名、外键列、映射函数、方法名、SQL 字符串（1.1/1.4） |
| runtime | `packages/runtime/src/service.ts` | 709 | 方法名、变量、类型引用、存储调用（1.6） |
| runtime | `packages/runtime/src/ipc.ts` | 71 | RPC case 分支与参数键（1.3） |
| runtime | `packages/runtime/src/index.ts` | — | `export type { CreateTaskInput }` → `CreateSessionInput` |
| frontend | `apps/studio/app.js` | 384 | 状态变量、RPC 调用、详情字段（1.5） |
| desktop | `apps/desktop/main.mjs` | 23 | RPC 白名单、事件转发字段（1.5/1.6） |
| tests | `tests/**`、`packages/**/__tests__` | 视实际 | 跟着新命名改；迁移脚本单测新增 |

> `packages/runtime/src/daemon.ts`、`packages/runners/*`、`packages/tools/*`、`packages/broker/*` 基本不含领域 `task`（`AgentRunner` 里的 `task` 语义除外），改动很小或不改。

---

## 3. SQLite 迁移脚本策略

### 3.1 顺序（先库后码，库里只搬数据不改行为）

1. **建迁移器**：在 `packages/storage/src/index.ts` 的 `#migrate()` 里，用 `PRAGMA user_version` 做版本闸。当前库 `user_version` 视为 0；本迁移升到 1。
2. **旧库升级路径（幂等、可重入）**：
   - 事务内执行：
     - `ALTER TABLE tasks RENAME TO sessions;`
     - 对 7 张引用表：`ALTER TABLE <t> RENAME COLUMN task_id TO session_id;`（`subtasks` 是 `parent_task_id → parent_session_id`）。
     - `ALTER TABLE sessions ADD COLUMN ...`（1.4 新增列，逐列 `ADD COLUMN`，因 SQLite 老版本不支持一次加多列）。
   - SQLite 的 `ALTER TABLE ... RENAME TO` 会**自动更新其他表里 `REFERENCES tasks(id)` 的外键引用**（3.25+ 且 `PRAGMA legacy_alter_table=OFF`，默认即如此）。迁移脚本要先 `PRAGMA foreign_keys=OFF`、迁完 `PRAGMA foreign_keys=ON`，并做一次 `PRAGMA foreign_key_check` 确认无悬挂引用。
   - 完成后 `PRAGMA user_version = 1`。
3. **全新库路径**：`#migrate()` 直接按新名（`sessions`）建表 + 建 `task_id` 等新列，不经过 rename，最后同样置 `user_version=1`。两条路径最终 schema 必须一致（用一处 `ensureColumns()` 收敛）。
4. **不在迁移里删旧数据、不改状态值。** 已有行的 `status` 值原样保留（`'ready'/'planned'/...` 仍是合法 `SessionStatus`），避免行为变化。

### 3.2 注意点

- **外键引用自动改写要验证**：迁移后跑 `PRAGMA foreign_key_check`，输出必须为空。再抽查 `subtasks/runs/events` 的 `session_id` 是否都能 join 到 `sessions.id`。
- **索引重建**：现有 `events` 可能有按 `task_id` 的索引（当前代码未见显式 `CREATE INDEX`，以实际为准）。若有，改名为 `session_id` 后重建；同时按 architecture.md 第 10 节补 `(session_id, seq)` 索引。索引名不建议做 rename，直接 `DROP` 旧的 + `CREATE` 新的。
- **`ALTER TABLE RENAME COLUMN` 版本要求**：SQLite 3.25+。运行时是 Node 内置 `node:sqlite`/`better-sqlite3`，需确认随附 SQLite ≥ 3.25（Node 24 自带的 SQLite 满足）。迁移器启动时 `SELECT sqlite_version()` 断言。
- **备份**：迁移前把 `~/.ai-room` 的 db 复制一份到 `~/.ai-room/backup-pre-session-rename/`。**本阶段不改 `~/.ai-room` 真库**；迁移只在测试 `--data-dir /tmp/airoom-dev` 上验证。
- **回滚**：迁移是向前单向的。回滚靠「用备份 db 覆盖 + git 回退代码」，不写反向迁移。
- **迁移单测**（`packages/storage/__tests__` 新增）：造一个 user_version=0 的旧 schema + 若干行数据 → 跑迁移 → 断言：表名变 `sessions`、7 张表外键列变 `session_id`、新列存在、行数不变、`foreign_key_check` 为空、`user_version=1`；再跑一次迁移验证幂等。

---

## 4. 代码一次性替换的步骤（迁移脚本合并之后）

1. **先改 contracts**（类型源头）：`TaskRecord → SessionRecord` 等。此时 `tsc --noEmit` 会全线报错，借类型错误当「待改清单」。
2. **改 storage**：映射函数 `#mapTask → #mapSession`、方法名、SQL 列名同步（列名迁移已由脚本完成，代码里的 SQL 字符串跟着改）。
3. **改 runtime service / ipc**：方法名、变量、`this.#storage.*` 调用、`ipc.ts` 的 `case 'session.*'` 与 `params.sessionId`。
4. **改 desktop main.mjs**：白名单 `'session.*'`、`LiveUpdateEvent.sessionId` 转发键。
5. **改 app.js**：**最后改**，用 grep 逐条核对（无类型兜底），重点 `ui.activeTaskId / ui.tasks / activeDetail?.task / rpc('task.*')`。
6. **改 tests**：断言字符串、构造对象字段全跟随。
7. **跑：** `pnpm check && pnpm check:repo && pnpm test`，全绿；`pnpm desktop` 手测：新建会话、发消息、暂停/继续、重命名、归档、删除/恢复、回收站、切换工作区。
8. **一次 commit**：「refactor: rename task→session (db migration + contracts + rpc + studio)」。

> 第 2–3 周接新引擎时，再新增真正的 `tasks` 表（架构里的 Task）与 `plan.*/task.*/approval.*/role.*` 新 RPC；本次改名正是为它腾名。

---

## 5. 风险与注意点

- **app.js 无类型兜底**：唯一不可靠的类型安全点，替换必须人工 grep 全量核对，并用 `pnpm check:repo`（如含 JS lint）辅助。
- **外键自动改写依赖 SQLite 版本**：启动断言版本；迁移后 `foreign_key_check`。
- **RPC 方法名硬编码出现在三处**（`ipc.ts` case、`main.mjs` 白名单、`app.js` 调用字符串）。三处必须同批改，否则白名单不匹配直接 `403`。
- **`LiveUpdateEvent.taskId`** 被 runtime 发、main 转发、app 订阅消费，三处必须同改名。
- **不动的边界**：`AgentRunner`/`RunStartParams`/`RunnerEvent` 里的 `task` 语义、`apps/studio/app.js` 的 `data-action` DOM 字符串（除非用户要求连 UI 动作名一起改）、`room.*` 方法名。
- **UI 文案**：「任务」是否改成「会话」是用户可见措辞，需用户确认（第 6 节）。

---

## 6. 待用户确认的问题

1. **前端文案**：界面上的「任务/任务单」措辞是否一并改成「会话」？还是用户面对「聊天里的东西」仍叫「任务」、只改代码内部命名？（建议：代码内部全改 `session`；UI 文案保持现状或后续单独调整，避免本轮改动面过大。）
2. **`ui.activeDetail` 字段**：内部对象里 `detail.task` 是否改 `detail.session`（建议改，保持内部一致）。
3. **DOM `data-action`**：是否连 `pause-task` 等动作名一起改 `pause-session`（建议**不改**，缩小风险）。
4. **迁移真库时机**：本阶段只在 `/tmp/airoom-dev` 验证迁移；何时对你本机 `~/.ai-room` 真库执行迁移（建议第 2–3 周真正接新引擎、代码合入后一次性执行，且先备份）。
