# AIROOM R1 · Revolution One

在 Mac 上为不同的 AI 成员安排独立工位。可以单独交谈、请另一位成员复核，也可以把会议结论送回原话题。

**R1.11 · macOS Apple Silicon 源码预览**　[使用指南](R1.md) · [工位与项目页设计](docs/R1/desk.md) · [Mac Beta 主分支](https://github.com/xiaoouj/offAice-mac/tree/main)

![AIROOM R1 团队主页，示例配置](docs/R1/home.webp)

## 试一次跨工位协作

1. 在「设置与连接」配置执行程序或 API，创建并关联人物卡。首页只显示已关联且可见的成员。
2. 在一个成员的工位开话题，输入 `@` 并选择另一位成员。选择「咨询」征求意见，「传话」只存入对方收件箱，「监督复核」对文字做一次检查。
3. 发送前核对引用范围。咨询与复核可能产生费用，意见返回原话题，由你决定是否带入下一轮。跨工位不会自动共享整个文件夹。

项目讨论阶段默认收起空看板。圆桌支持独立评审和分发，茶歇室支持自由讨论。可以按任务选择负责人。

## 从源码运行

在 Apple Silicon Mac 上使用 Node.js 24 或打包所需的官方 Node.js 26.15.0。依赖安装和模型调用需要网络。

```sh
git clone --branch r1 --single-branch https://github.com/xiaoouj/offAice-mac.git
cd offAice-mac
npm ci
npm ci --prefix scripts/portrait-engine --ignore-scripts
npm run typecheck
npm test
npm run dev
```

生成 Mac 包请使用官方 Node.js 26.15.0 darwin-arm64 发行包并运行 `npm run package:mac`。本分支提供源码，仓库此前的 Mac Beta 安装包对应旧版本。部分集成测试需要另行配置本机 CLI。

## 数据与工具权限

R1 使用独立的 `~/.airoom-r1/data` 目录。请自行配置账号和 API 密钥，不要将凭据、工作区或数据库上传到仓库。工具调用可能读写文件、执行命令并将结果发给模型服务。建议先在临时目录验证权限。

OpenAI 兼容连接默认使用 DeepSeek Harness。Claude Code 和 Codex 的协议转换处于实验阶段，需要相应 CLI 和支持函数调用的服务。AIROOM Files 可逐次确认读取和新建文本文件。

## 来源与致谢

- 基于 [tonyAmadeus/offAice](https://github.com/tonyAmadeus/offAice) 的 [Mac Beta 代码基线](https://github.com/xiaoouj/offAice-mac/commit/282d85da2c3551d12935c73cbc44b5dedf807070)。参阅 [上游与 Beta 说明](README-UPSTREAM.md)。
- R1 将 [Codex Prism](https://github.com/XiGuaOhh/codex-prism) 移植到 AIROOM，原作来自 RMvdesi 的 [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism)。保留 [GPL-3.0-only](vendor/prism/LICENSE)、[修改与署名](vendor/prism/NOTICE) 和 [第三方说明](vendor/prism/THIRD_PARTY_NOTICES.md)。
- [人物素材来源与作者](public/ai-girls/NOTICE.md) · [深度模型与运行库](scripts/portrait-engine/NOTICES.txt) · [其他依赖](public/third-party-licenses.txt)。第三方素材各有使用条件。
