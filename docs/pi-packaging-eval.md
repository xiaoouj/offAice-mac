# Pi 引擎打进 Electron 的体积与启动评估

- 状态：评估完成（1.9.1 实测数据，非估算）
- 依据：[architecture.md](./architecture.md) 第 15 节「打进 Electron 后体积和启动时间」、第 11 节；[ROADMAP.md](./ROADMAP.md) 第 1 周
- 被测版本：`@earendil-works/pi-coding-agent` `1.9.1`、`@earendil-works/pi-agent-core` `1.9.1`、`@earendil-works/pi-ai` `1.9.1`（三包同版，npm 当前最新）
- 现状对比：仓库 `packages/runners` 目前只装了 `pi-ai` `1.9.0` + `pi-agent-core` `1.9.0`，**还没有 `pi-coding-agent`**；已安装的 `AI ROOM.app` 里已经有这两个 1.9.0（`Resources/app/node_modules/.pnpm/@earendil-works+pi-*@1.9.0`）。
- 方法：在 `/tmp` 下建两个干净项目做差分 —— A = 三包全装，B = 只装 `pi-ai` + `pi-agent-core`（等同现状基线），逐项对比。所有数字是实际跑出来的，脚本见文末。

---

## 0. 一句话结论

**可以放心打进 Electron，增量约 +48 MB、+4700 个文件，冷启动一次性 +0.27 s（惰性加载可摊到首次会话），无需编译、无需改签名流程；唯一硬约束是引擎必须跑在守护进程（Node 24）而不是 Electron 主进程（内嵌 Node 22.16，低于包声明的 >=22.19）。**

---

## 1. 体积增量（实测）

| 项 | 数值 |
| --- | --- |
| 三包全装（含完整依赖树） | **126.2 MB / 16,220 个文件 / 121 个 npm 包**（`du` 按块计为 166 MB） |
| 基线：只装 `pi-ai` + `pi-agent-core` | 78.1 MB / 11,506 个文件 |
| **增量：加 `pi-coding-agent`** | **+48.1 MB / +4,714 个文件 / +34 个包** |
| 去掉 `*.map` 后（三包全装） | 90.9 MB（省 35.3 MB，28%） |
| 再去掉 `pi-coding-agent` 的 `docs/`、`examples/` | 86.9 MB（再省 4.0 MB） |
| 基线去 `*.map` | 54.9 MB |

增量里最大的几块（`A − B`）：

| 包 | 增量 | 说明 |
| --- | --- | --- |
| `@earendil-works/pi-coding-agent` | 25.4 MB | 自身 27 MB，其中 `dist` 20.4 MB（含 5.8 MB `.map`）、`docs` 3.0 MB、`examples` 1.3 MB、`CHANGELOG` 0.76 MB |
| `lru-cache` | 3.9 MB | `@earendil-works/pi-ai` 之外的传递依赖 |
| `@earendil-works/pi-tui` | 2.5 MB | 终端 UI，含全平台预编译 `.node` |
| `@silvia-odwyer/photon-node` | 2.3 MB | 图片缩放，wasm |
| `undici` | 2.2 MB | HTTP |
| `jiti` | 1.8 MB | 运行时 TS 加载（扩展加载器用） |
| `highlight.js` / `quickjs-wasi` / `typebox` | 各 1.5–1.7 MB | 语法高亮 / 沙箱 / schema |
| `lovely-mermaid`、`pi-mcp`、`yaml`、`pi-codemode`、`diff`、`minimatch` | 各 0.5–0.8 MB | |

对成品包的影响（实测当前机器）：

| 位置 | 现在 | 加上 Pi 全量后（估算） |
| --- | --- | --- |
| `AI ROOM.app` 整包 | 609 MB（`du`） | ≈ +48 MB，约 **+8%** |
| `Contents/Resources/app` | 227 MB（`du`）/ 198 MB 实际字节 | 实际字节约 **+24%** |

> 注意：`pi-ai` 的依赖（`openai` 34 MB、`@anthropic-ai/sdk` 14 MB、`@aws-sdk/*` 7 MB、`@smithy/*` 13 MB、`@google/genai` 13 MB）**已经算在基线里**，本项目已经在付这笔钱。`pi-coding-agent` 不重复拉这些大 SDK。

---

## 2. 启动时间增量（实测，Node 24.22.0）

冷启动单个进程、只做一次 `await import(...)` 的耗时（5 次，含首次冷盘）：

| 模块 | 冷加载耗时 |
| --- | --- |
| `@earendil-works/pi-ai` | 14–23 ms |
| `@earendil-works/pi-agent-core` | 16–23 ms |
| `@earendil-works/pi-coding-agent` | **265–478 ms**（首次读盘 478 ms，热盘稳定 ~270 ms） |

内存（import 后的进程增量）：

| 模块 | RSS | heap |
| --- | --- | --- |
| `pi-ai` | 55.1 → 65.2 MB（+10 MB） | 7.4 → 9.2 MB |
| `pi-agent-core` | 54.7 → 64.9 MB（+10 MB） | 7.4 → 9.5 MB |
| `pi-coding-agent` | 55.2 → 145.2 MB（**+90 MB**） | 7.4 → 43.8 MB（**+36 MB**） |

对照现状：当前 CLI/守护进程冷启动（`node apps/cli/src/index.ts --help`）实测 **0.16–0.21 s**。也就是说，**如果 eager import `pi-coding-agent`，光模块解析就让守护进程启动时间翻倍**。

结论：`PiRunner` 里用 `await import('@earendil-works/pi-coding-agent')` 惰性加载。首次建会话多 ~0.3 s（用户可感知但可接受），之后复用模块缓存；守护进程启动不背这笔账。

---

## 3. 原生依赖 / 二进制（打包与签名相关）

| 项 | 实测结果 | 影响 |
| --- | --- | --- |
| 原生模块 | `@earendil-works/pi-tui/native/{darwin,linux,win32}/prebuilds/*/*.node`，**预编译**，darwin-arm64 仅 76 KB，全平台合计 ~200 KB | 装包不编译，不需要 Xcode/编译器 |
| ABI | `nm` 检查到 `_napi_register_module_v1` → **N-API**，Node 与 Electron 之间 ABI 稳定 | 不会因 Electron/Node 主版本不同而崩 |
| wasm | `quickjs-wasi/quickjs.wasm` + 4 个 `.so` 扩展（1.5 MB）；`photon_rs_bg.wasm`（2.3 MB） | 普通文件，放磁盘即可；**不能压进 asar**（见下） |
| postinstall | 只有 `protobufjs` 的 postinstall，内容是检查版本方案、几乎空操作；仓库 `pnpm-workspace.yaml` 已 `allowBuilds: protobufjs: false` | 无需审批构建脚本，不影响功能 |

**codesign 实测**：造了一个最小 `.app` 包（`Contents/MacOS/App` + `Info.plist` + `Resources/app/node_modules/@earendil-works/pi-tui`），执行 `codesign --force --deep --sign - App.app` 后 `codesign --verify --deep --strict` **通过**，嵌套 `.node` 带 CodeDirectory。`pi-tui` 自带的 `.node` 本身也是有效 adhoc 签名（`codesign --verify --strict` 通过）。

→ **现有 `scripts/package-mac.py` 的签名流程不用改**，`--deep` 已覆盖嵌套二进制。

---

## 4. asar 与动态加载风险

**当前打包根本没有 asar**：`package-mac.py` 删掉 `default_app.asar`，把 `Resources/app` 作为普通目录塞进去（实测 `find ... -name "*.asar*"` 为空）。所以这一节的风险**现在不成立**，只作为将来若改用 asar 的清单：

- `.node` 不能从 asar 里 `dlopen` → `**/*.node` 必须 unpack；
- `Worker` 不能从 asar 里加载脚本 → `dist/bundle/chunks/codemode-worker.js`、`image-resize-worker` 必须 unpack；
- `.wasm` 与 `quickjs-wasi/extensions/**/*.so` 必须 unpack；
- 按 `import.meta.url` 读的资源（`export-html/template.html|css|js`、`modes/interactive/theme/*.json`、`assets/*.png`）必须 unpack；
- 扩展加载器用 `createRequire` + `jiti` 做运行时加载，路径必须真实存在。

另外实测：**import `pi-coding-agent` 没有任何文件系统副作用**（隔离 `HOME=/tmp/emptyhome` 下 import 后目录仍然为空），不会在启动时偷偷往用户 `~/.pi` 写东西 —— 这为「配置隔离」那项实测提供了前提。

---

## 5. 版本与兼容性

| 检查 | 结果 |
| --- | --- |
| npm 最新版 | 三包均 `1.9.1`（仓库现为 `1.9.0`，`pi-coding-agent` 未安装） |
| `engines` | 三包都要求 `node >= 22.19.0` |
| 守护进程 Node | 打包内 `Resources/node` = **v24.22.0** ✅ |
| Electron 内嵌 Node | Electron `35.7.5` → **Node 22.16.0**，低于声明 ⚠️ |
| Electron Node 下实测 import | `pi-ai` 17 ms、`pi-coding-agent` 365 ms，**能加载成功**（不是硬失败） |
| 模块格式 | 三包都是纯 ESM（`"type": "module"`），只能 `import`，不能在 CJS 里 `require` |
| `minimum-release-age` | `pnpm config get minimum-release-age` → `undefined`（未启用）；workspace 里的 1.9.0 排除条目不影响装 1.9.1。若以后启用该策略，需要补 `@earendil-works/pi-*@1.9.1` |

→ 建议把 `engines` 当作「不要在 Electron 主进程跑」的信号：引擎代码在守护进程（Node 24）里，Electron 只做 IPC 转发。这样既避开 22.16 < 22.19 的隐患，也避免把 +90 MB RSS 塞进 GUI 进程。

---

## 6. 建议（给实现阶段）

1. **锁版本**：`@earendil-works/pi-coding-agent`、`pi-agent-core`、`pi-ai` 同时钉 `1.9.1` 精确版本，加进 `packages/runners` 的生产依赖（现在只有后两个 1.9.0，要一起升）。
2. **惰性加载**：`PiRunner` 第一次用时 `await import('@earendil-works/pi-coding-agent')`，别在模块顶层 eager import —— 否则守护进程启动 +0.27 s 且常驻 +90 MB RSS。
3. **引擎只在守护进程**：`Resources/node`（24.22）跑引擎，Electron 主进程只转发。这条同时解决 Node 版本与内存两个问题。
4. **打包保持普通目录**（现状），不要引入 asar；真要上 asar 时按第 4 节清单 unpack。
5. **可选瘦身**（不影响运行，二选一即可）：
   - `package-mac.py` 复制时排除 `*.map`：整棵树省 35.3 MB；
   - 再排除 `pi-coding-agent` 的 `docs/`、`examples/`、`CHANGELOG.md`：再省 4 MB。
   两者合计把 +48 MB 压到约 +9 MB。
6. **签名不用动**：已验证 `--deep` 覆盖嵌套 `.node`。
7. **跨平台**：`pi-tui` 自带 linux/win32 预编译，Windows 打包不需要重新编译；只给 mac 裁掉其他平台预编译只能省 ~200 KB，不值得做。

---

## 7. 复现命令

```bash
# A：三包全装
D=/tmp/pi-eval-1.9.1 && mkdir -p $D && cd $D
cat > package.json <<'JSON'
{ "name": "pi-packaging-eval", "private": true, "type": "module",
  "dependencies": {
    "@earendil-works/pi-coding-agent": "1.9.1",
    "@earendil-works/pi-agent-core": "1.9.1",
    "@earendil-works/pi-ai": "1.9.1" } }
JSON
npm install --no-audit --no-fund          # added 121 packages in 35s

# B：基线（只装现状已有的两个包）
D=/tmp/pi-eval-baseline && mkdir -p $D && cd $D   # package.json 只写 pi-agent-core + pi-ai@1.9.1
npm install --no-audit --no-fund

# 字节级体积（du 受块大小影响，按字节统计更准）
python3 - <<'PY'
import os
t=n=0
for dp,_,fn in os.walk('node_modules'):
    for f in fn:
        t+=os.path.getsize(os.path.join(dp,f)); n+=1
print(f'{t/1e6:.1f} MB, {n} files')
PY

# 冷加载耗时（每次新进程）
node --input-type=module -e "const t=performance.now(); await import('@earendil-works/pi-coding-agent'); console.log((performance.now()-t).toFixed(0))"

# Electron 内嵌 Node 版本
ELECTRON_RUN_AS_NODE=1 apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  -p "process.versions.node"        # 22.16.0

# 签名 + 原生模块
codesign --force --deep --sign - App.app && codesign --verify --deep --strict App.app
```

> 说明：所有试验都在 `/tmp` 下的独立项目里做，**没有改动 `packages/` 业务代码、没有动 `~/.ai-room`**。临时目录：`/tmp/pi-eval-1.9.1`（三包）、`/tmp/pi-eval-baseline`（基线）、`/tmp/cs2`（签名试验）。
