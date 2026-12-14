# AI ROOM · Mac 工作台

![AI ROOM 天空之城](apps/studio/assets/skyline.png)

这个分支从 [offAice-mac Beta.5](https://github.com/xiaoouj/offAice-mac/commit/9d281c20542144dbf67dab178266d25725d44809) 分出，包含 AI ROOM 的桌面应用、运行时、角色资源和测试。旧版及其 [offAice 上游记录](https://github.com/xiaoouj/offAice-mac/blob/9d281c20542144dbf67dab178266d25725d44809/UPSTREAM.json) 保留在原提交中。主分支的 Beta 安装包对应旧版。

## 从哪里开始

- **助手**　直接对话，或选择本地项目。点击对话中的双环，查看上下文占用和本轮 Token 预算。
- **办公区**　按项目查看分工、成员工位与进度。点击成员进入对应任务，或打开像素办公室。
- **仪表盘**　筛选进行中、待处理和已完成的会话。办公区按项目任务统计，一项多人任务可能包含多个会话。
- **设置 → 引擎配置**　配置内置引擎或本机 CLI，再选择可用型号。第三方模型服务需要自行配置凭据，调用可能产生费用。

## 在 Apple 芯片 Mac 上启动

需要 Git、Node.js 24、pnpm 11.25.0 和 npm。桌面壳的 Electron 依赖单独安装。

```sh
git clone --branch ai-room/sky-workbench --single-branch https://github.com/xiaoouj/offAice-mac.git
cd offAice-mac
pnpm install --frozen-lockfile
npm --prefix apps/desktop ci
pnpm desktop
```

## 检查与本机安装

```sh
pnpm check
pnpm check:repo
pnpm test
```

在已安装 Python 3 和 Xcode Command Line Tools 的 Mac 上，可运行 `pnpm release:local`。它将检查代码、打包、备份并替换 `/Applications/AI ROOM.app`，然后启动本地签名版。先结束运行中的任务。此分支只发布源码，未附带公证安装包。

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/desktop` | Electron 主进程和预加载脚本 |
| `apps/studio`、`apps/workbench` | 桌面界面、角色卡和 React 工作台 |
| `packages/runtime`、`packages/storage` | AI ROOM Harness、任务编排、会话和事件 |
| `packages/broker`、`packages/tools`、`packages/runners` | 工具授权、文件审批、模型和 CLI 适配 |
| `tests/contract` | 契约测试和本地模拟服务 |

运行数据保存在用户目录下的 `~/.ai-room`。请勿提交本机数据库、凭据、会话记录或个人项目。设计文档记录了不同阶段的方案，当前行为以源码和测试为准。

## 角色美术

角色图来自 [meow-ai-arena](https://github.com/chen-006/meow-ai-arena/tree/main/art)。角色形象设计参考小叶子XIYZ，美术和制作由喵了个猫了个咪了个猫完成。参见[型号与素材对应关系](apps/studio/assets/characters/EDITIONS.md)、[Astra 来源](apps/studio/assets/characters/codex/SOURCE.md)和[素材 MIT 许可证](apps/studio/assets/characters/codex/LICENSE.txt)。
