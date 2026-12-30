<p align="center"> <picture> <source media="(prefers-color-scheme: dark)" srcset="./docs/brand/linksense-lockup-dark.png"> <img src="./docs/brand/linksense-lockup-light.png" alt="LinkSense" width="280"> </picture> </p>

<h2 align="center">WorkBuddy / ChatGPT Enterprise 的开源替代方案</h2>

<p align="center"> <a href="./README.md">English</a> | 简体中文 </p>

<p align="center"> <a href="https://linksense.org/doc/zh-CN/">官方文档</a> · <a href="#快速开始">快速开始</a> · <a href="https://explore.linksense.org/">在线体验</a> · <a href="mailto:hello@linksense.org">联系我们</a> </p>

<p align="center"><a href="https://github.com/LingX-AI/LinkSense/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/LingX-AI/LinkSense?style=flat-square&color=FFD700&logo=github&logoColor=white&label=Stars"></a> <a href="https://linksense.org/stats/?lang=zh"><img alt="累计自愿登记实例" src="https://linksense.org/stats/badges/installations.svg"></a> <a href="https://linksense.org/stats/?lang=zh"><img alt="近 30 天运行的自愿登记实例" src="https://linksense.org/stats/badges/running.svg"></a> <a href="./package.json"><img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white"></a> <a href="./package.json"><img alt="pnpm 12.25.1" src="https://img.shields.io/badge/pnpm-12.25.1-F69220?style=flat-square&logo=pnpm&logoColor=white"></a> <a href="./apps/web/package.json"><img alt="TypeScript 7" src="https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript&logoColor=white"></a> <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/License-CPAL--1.0-E3B341?style=flat-square"></a></p>

<p align="center"> <a href="https://x.com/LinkSense_OSS"><img alt="关注 X 上的 @LinkSense_OSS" src="https://img.shields.io/badge/Follow%20%40LinkSense__OSS-000000?style=for-the-badge&logo=x&logoColor=white"></a> <a href="https://discord.gg/NBQYnaDWuD"><img alt="加入 Discord 社区" src="https://img.shields.io/badge/Join%20our%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white"></a> </p>

<p align="center">⭐ <em>帮助更多人发现 LinkSense，一起壮大社区。欢迎为仓库点亮 Star！</em></p>

LinkSense 是面向组织的开源 AI 工作空间，让团队充分利用先进的 AI Agent 能力，同时掌握技术、数据、安全与治理的控制权。

https://github.com/user-attachments/assets/c4d21f22-05d8-4fb8-9df3-71e56d05437b

> [!TIP]
> **无需安装，先试用 LinkSense。** [注册在线体验账号](https://explore.linksense.org/register)，以普通成员身份体验。体验账号不具备管理员权限；如需体验管理员功能，请[自行部署](#快速开始)。

## Core 与 Full

两个版本使用同一套产品代码，区别在于是否随部署提供内置知识库服务。二者是不同的部署配置，不是免费版与付费版的区别，详见[选择部署方案](https://linksense.org/doc/zh-CN/deploy/)。

| 版本 | 包含能力 | 建议的评估起点 |
| --- | --- | --- |
| [Core](https://linksense.org/doc/zh-CN/deploy/core/) | Agent 工作空间、任务、技能、插件、MCP、应用与组织管理 | 4 vCPU · Docker 8 GiB 内存 · 60 GiB SSD |
| [Full](https://linksense.org/doc/zh-CN/deploy/full/) | Core 的全部能力，加上内置知识库解析、索引与检索（Elasticsearch + Docling） | 8 vCPU · Docker 10 GiB 内存（建议 24 GiB）· 120 GiB SSD |

## 快速开始

在已安装 Docker 的 Linux 或 macOS 上，运行以下命令打开[终端安装器](deploy/release/MANAGER.md)，选择 Core 或 Full。Linux 用户可能需要输入 sudo 密码。

```sh
curl -fsSL https://linksense.org/manager/install.sh | sh
```

也可以把以下提示词交给编程助手。

```text
Help me install and start LinkSense Core by following https://linksense.org/raw/LingX-AI/linksense/main/Install.md
```

手动安装可参考 [Core](https://linksense.org/doc/zh-CN/deploy/core/) 或 [Full](https://linksense.org/doc/zh-CN/deploy/full/) 的主机检查、Docker 要求和安装命令。安装、升级和系统初始化默认启用 durable harness 持久会话能力（受管 Postgres World 由发行版安装器自动配置），并默认预选 Codex 作为默认 Agent。首位管理员在[首次配置](https://linksense.org/doc/zh-CN/deploy/first-setup/)中完成[初始设置](./Install.md#choose-the-default-agent-after-installation)，配置并测试默认对话模型后才能开始任务（也可在初始设置中切换为 Pi、DeepSeek Harness、Claude Agent 或 AI SDK）。升级时若实例尚未显式保存默认 Agent，会在系统初始化时自动启用 Codex durable harness；已显式保存的选择保持不变。详细配置与关闭方式见 [World 运维与安装指南](./docs/development/ai-agent-durable-sessions-operations.md)。

## 核心能力

- 🤖 **强大、先进的 AI 能力** —— Multi-Harness 支持 Codex、Pi、DeepSeek Harness（DSH）、Claude Agent（Claude Code）和 AI SDK 五种 Agent。接入云端模型或兼容的本地模型后，可运行代码、处理文件、分析数据、生成图片，以及制作文档、电子表格、演示文稿和交互式应用。可从 Web 工作空间或消息渠道发起任务，也可设置定时任务。

- 🔗 **连接组织知识与业务系统** —— 通过知识库检索内部文档与业务资料，通过 Plugins 和 MCP 扩展工具，连接文档、邮件、ERP、CRM 等业务系统，在授权范围内结合组织上下文执行任务。

- 🧩 **沉淀并共享组织能力** —— 将知识与工作方法沉淀为可复用能力，按用户或用户组授权共享；也可基于开源代码自主定制：
  - **知识库（Knowledge）：** 汇集内部文档和业务资料，为 AI 提供可检索的组织知识。
  - **技能（Skills）：** 将工作方法与操作流程整理为可复用的任务指导。
  - **插件（Plugins）：** 封装工具与集成能力，扩展 AI 可调用的业务功能。
  - **应用（Applications）：** 将业务需求构建为可交互、可重复使用的应用，通过组织应用中心发布和复用。

- 🛡️ **保护数据，控制执行与访问** —— 用户级执行环境隔离、凭据保护，以及资源和工具的访问权限管理；成员无需持有底层凭据即可使用授权连接。敏感数据识别与智能路由让公开资料使用云端模型，敏感请求可转由本地模型处理。

- 🏢 **统一管理组织内的 AI 使用** —— 在一个管理后台管理成员、模型凭据、资源权限、工具访问和应用发布，并通过用量统计、成员额度、资源限制和审计记录管理使用、控制投入、追溯操作。

- 🚀 **自主部署，低门槛启动** —— 完整开源（含企业级治理），可部署在已有服务器或私有云上；从小规模试用开始，按需扩展。无需初期采购 GPU，可直接使用云端模型，也可按任务与数据要求让云端与本地模型协同。

## 文档导航

| 我想要…… | 阅读文档 |
| --- | --- |
| 运维、修复或升级现有部署 | [运维参考](https://linksense.org/doc/zh-CN/deploy/operations/) |
| 执行任务并使用组织共享资源 | [用户指南](https://linksense.org/doc/zh-CN/user-guide/overview/) |
| 管理成员、模型、权限与用量 | [管理员指南](https://linksense.org/doc/zh-CN/admin-guide/overview/) |
| 构建应用或连接外部系统 | [交互式应用指南](https://linksense.org/doc/zh-CN/developer-guide/interactive-application/) |
| 从源码开发或了解运行机制 | [源码开发](https://linksense.org/doc/zh-CN/deploy/development/) · [系统架构](https://linksense.org/doc/zh-CN/deploy/architecture/) |

如需私有化部署或业务系统集成，请发送邮件至 [hello@linksense.org](mailto:hello@linksense.org)，说明部署环境、预计使用规模和希望接入的系统。

## 参与贡献

提交 PR 前，请阅读[贡献指南](./.github/CONTRIBUTING.md)和[仓库开发规范](./AGENTS.md)。代码贡献需要签署[贡献者许可协议](./docs/legal/CLA.md)。

使用问题和功能建议请前往 [GitHub Discussions](../../discussions)。使用 LinkSense 的组织可自愿加入[使用组织列表](./docs/community/ADOPTERS.md)。

## 社区与联系

请根据问题类型选择合适的渠道：

- [GitHub Discussions](../../discussions)：提问求助、反馈建议和提出想法。
- [GitHub Issues](https://github.com/LingX-AI/LinkSense/issues)：报告可复现的缺陷、跟进工程事项。提交前请先阅读[贡献指南](./.github/CONTRIBUTING.md)。
- [Discord](https://discord.gg/NBQYnaDWuD)：实时交流，分享你的应用，与其他 LinkSense 用户沟通。
- [X](https://x.com/LinkSense_OSS)：关注 LinkSense，获取版本发布和项目动态。

## 安全

隔离边界是用户 Worker，同一用户的任务可以访问该用户共享的文件。普通执行允许互联网出站，不逐条审批命令；接入外部服务时，相关数据会按配置发送至对应服务。对外开放部署前，请阅读[安全策略](./.github/SECURITY.md)。安全问题请私下报告至 [security@linksense.org](mailto:security@linksense.org)。

## 开源协议

LinkSense 自有代码采用 [CPAL-1.0](./LICENSE) 许可。内部部署、署名和品牌使用分别参阅[内部部署例外](./LICENSE-EXCEPTIONS.md)、[署名要求](./ATTRIBUTION.md)和[商标政策](./TRADEMARK.md)。许可相关问题：[licensing@linksense.org](mailto:licensing@linksense.org)。

上游 Codex 运行时采用 Apache-2.0 许可。LinkSense 是独立项目，详情见[第三方声明](./THIRD-PARTY-NOTICES.md)。

## Star 支持

<p align="center"><img src="./docs/brand/star-guide.zh-CN.gif" alt="在 GitHub 为 LinkSense 点亮 Star" width="100%"></p>

如果 LinkSense 对你有帮助或让你感兴趣，欢迎点亮一个 GitHub Star ⭐️。

## Star 历史

<a href="https://www.star-history.com/?repos=lingx-ai%2Flinksense&type=date&legend=bottom-right"><picture><source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=lingx-ai/linksense&type=date&theme=dark&legend=bottom-right&v=2" /><source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=lingx-ai/linksense&type=date&legend=bottom-right&v=2" /><img alt="Star 增长曲线" src="https://api.star-history.com/chart?repos=lingx-ai/linksense&type=date&legend=bottom-right&v=2" /></picture></a>

## 加入用户群

用微信扫描下方二维码即可加入 LinkSense 用户群。

<img src="./docs/brand/wechat-group.jpg" alt="LinkSense 用户群二维码" width="396">

如无法入群，请发邮件至 [hello@linksense.org](mailto:hello@linksense.org)。

## 致谢

感谢 [Linux.do](https://linux.do) 社区的支持。

感谢所有为 LinkSense 做出贡献的开发者。

<!-- contributors:start -->
<table role="presentation">
  <tr>
    <td align="center"><a href="https://github.com/guygubaby"><img src="https://avatars.githubusercontent.com/u/21158055?s=128" width="64" height="64" alt="" /><br />@guygubaby</a></td>
    <td align="center"><a href="https://github.com/Metrolive"><img src="https://avatars.githubusercontent.com/u/44701445?s=128" width="64" height="64" alt="" /><br />@Metrolive</a></td>
    <td align="center"><a href="https://github.com/Bo-infocare"><img src="https://avatars.githubusercontent.com/u/146154905?s=128" width="64" height="64" alt="" /><br />@Bo-infocare</a></td>
    <td align="center"><a href="https://github.com/hoffmannlin"><img src="https://avatars.githubusercontent.com/u/12077388?s=128" width="64" height="64" alt="" /><br />@hoffmannlin</a></td>
    <td align="center"><a href="https://github.com/VitoCoooper"><img src="https://avatars.githubusercontent.com/u/17846776?s=128" width="64" height="64" alt="" /><br />@VitoCoooper</a></td>
    <td align="center"><a href="https://github.com/liuj23CD"><img src="https://avatars.githubusercontent.com/u/132553256?s=128" width="64" height="64" alt="" /><br />@liuj23CD</a></td>
  </tr>
  <tr>
    <td align="center"><a href="https://github.com/codezzzsleep"><img src="https://avatars.githubusercontent.com/u/98871471?s=128" width="64" height="64" alt="" /><br />@codezzzsleep</a></td>
  </tr>
</table>
<!-- contributors:end -->
