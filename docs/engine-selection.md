# 引擎选型结论（AI ROOM 第 1 周实测）

- **日期**：2026-12-11
- **状态**：定稿，待用户审阅
- **依据**：docs/pi-probe-notes.md（本地记录）（Pi SDK 1.9.1 八项实测）、docs/acp-probe-notes.md（本地记录）（ACP 三家实测）、[docs/pi-packaging-eval.md](./pi-packaging-eval.md)（Electron 打包评估）、[ROADMAP.md](./ROADMAP.md) v2.1、[architecture.md](./architecture.md) 第 15 节

---

## 0. 一句话结论

**按 ROADMAP v2.1 原方案推进，不需要启用退路：Pi coding agent SDK 做默认引擎（嵌守护进程，走 Magpie），外接 CLI 走 ACP（Gemini CLI / Claude Code / Codex 三家全部实测可用），现有 4 工具内核保留为 ReadonlyRunner，VercelAIRunner 备用。**

---

## 1. 决策表

| 引擎 | 角色 | 实测结论 | 关键约束 |
| --- | --- | --- | --- |
| **Pi coding agent SDK 1.9.1** | **默认引擎**（嵌入守护进程） | ✅ 八项全过 | 必须跑 Node ≥ 22.19 的守护进程（不打进 Electron 主进程）；Magpie 两种接口格式都通 |
| **Gemini CLI（原生 ACP）** | 外接引擎 | ✅ 四项全通 + MCP 注入 + session/load | **必须走网关**：Google 已停用个人 OAuth 通道；`GOOGLE_GEMINI_BASE_URL` + `gemini-api-key` 认证 |
| **Claude Code（claude-code-acp 适配器）** | 外接引擎 | ✅ 四项全通 + MCP 注入 + session/load | 走 Magpie 需 `ANTHROPIC_DEFAULT_SONNET/OPUS/HAIKU_MODEL` 别名映射，否则默认模型名 404；用户自己的 Claude 订阅亦可原生使用 |
| **Codex（codex-acp 适配器）** | 外接引擎 | ✅ CLI 与适配器均走通 Magpie | 必须随包 codex CLI + 注入 `CODEX_HOME`/`PATH`；`wire_api` 只支持 `responses` |
| **OpenCode** | 外接候选 / 退路 | ⏸ 本轮未测 | 不需要启用退路，接入期按需补测 |
| **现有 4 工具内核** | ReadonlyRunner（只读安全模式） | 保留 | 不加新工具 |
| **VercelAIRunner** | 备用 | 保留 | 经适配层包成新接口 |

---

## 2. Pi 实测证据摘要（docs/pi-probe-notes.md）

八项全 ✅（版本锁 `@earendil-works/pi-coding-agent / pi-agent-core / pi-ai` 同 `1.9.1`）：

| 项 | 结论 | 要点 |
| --- | --- | --- |
| a1 Magpie `openai-responses` | ✅ | `group/cheap-first` 3.4s / `auto/claude-sonnet-5-5` 16.5s，工具调用+流式事件齐 |
| a2 Magpie `openai-completions` | ✅ | 同样两模型全通 |
| b 配置隔离 | ✅ | `SettingsManager.inMemory` + 隔离 `agentDir` + ResourceLoader 全禁，屏蔽 `~/.pi`/`.pi` 哨兵 |
| c tool_call 拦截 | ✅ | `{block:true}` 拒绝后会话不崩，模型换工具继续 |
| d 双 cwd 并行 | ✅ | 零串目录 |
| e 中断续聊 | ✅ | abort 7ms 内返回，后续 prompt 正常 |
| f 重启恢复 | ✅ | `SessionManager.open` 跨进程恢复并召回上下文 |
| g 自定义工具 | ✅ | typebox schema 注册，模型正确传参 |
| h createMcpExtension | ✅ | 本地 stdio MCP 工具可用，且受同一 tool_call 拦截 |

**接入期必须避开的 5 个坑**（详见 pi-probe-notes 末节）：提供方须在 `createAgentSession` 前注册；`dispose()` 不触发 MCP 关闭（先 emit `session_shutdown`）；`DefaultResourceLoader` 的 `agentDir` 必填；MCP 默认 `exposure:"codemode"`，harness 工具要显式 `direct`；bash 流式输出是累积快照需前缀裁剪。

**Electron 打包**（docs/pi-packaging-eval.md）：+48 MB / +4700 文件、冷加载 +0.27 s（建议动态 `import()` 摊平）、签名流程不变；硬约束——引擎跑 Node 24 守护进程，不进 Electron 主进程（其内嵌 Node 22 低于要求）。瘦身可压到约 +9 MB（排 sourcemap/docs）。

## 3. ACP 实测证据摘要（docs/acp-probe-notes.md）

| 项 | Gemini | Claude Code | Codex |
| --- | --- | --- | --- |
| init / newSession / 流式+工具 / cancel | ✅ | ✅ | ✅ |
| request_permission | ✅（3 选项） | ✅（MCP 工具触发） | ✅ |
| mcpServers 注入 | ✅（stdio 须 `env:[]`） | ✅ | —（http 能力声明） |
| session/load 恢复 | ✅ 召回密钥 | ✅ 召回密钥 | ⚠️ 仅能力声明未实跑 |
| 走 Magpie | ✅ 必须走（OAuth 已停用） | ✅ 需别名映射 | ✅ 需随包 CLI + CODEX_HOME |

**统一接入建议**：客户端 SDK 用新名 `@agentclientprotocol/sdk` ≥ 0.14.x 并对未知字段宽松解析（适配器间存在协议代次 skew）；`request_permission` 统一转 AI ROOM 审批卡。

## 4. 对 ROADMAP 风险的销项

| ROADMAP 风险 | 实测结果 |
| --- | --- |
| Pi 接不上 Magpie | **销项**：两种接口格式都通 |
| Pi 权限拦截漏网 | **销项**：`tool_call` 钩子覆盖内置与 MCP 工具，拒绝不崩 |
| Pi 读用户 `~/.pi` 配置 | **销项**：隔离方案验证有效 |
| 并行串目录 | **销项**：双 cwd 零干扰 |
| 接口改造牵动面大 | 不变：契约测试先行 + VercelAIRunner 适配层兜底（agent-runner-interface.md 已定稿） |
| Pi 版本更新快 | 不变：三包锁同一精确版，探针用 1.9.1 全绿 |

## 5. 结论与下一步

1. **默认引擎 Pi 定案**，第 2–3 周按 `docs/agent-runner-interface.md` 落地：契约测试先行 → 新接口入 contracts → Harness/service 改会话句柄 → VercelAIRunner/DemoRunner 适配 → 新 PiRunner → AcpRunner。
2. **ACP 外接三家定案**：Gemini/Claude/Codex 均可用；接入优先级建议 Claude Code → Gemini → Codex（Codex 多一个随包 CLI 的成本）。
3. **OpenCode 补测**留到接入期按需进行（非阻塞项）。
4. 未验边界如实保留：Codex session/load 实跑、原生各家账号、Windows/Intel 平台。
