<p align="center"> <picture> <source media="(prefers-color-scheme: dark)" srcset="./docs/brand/linksense-lockup-dark.png"> <img src="./docs/brand/linksense-lockup-light.png" alt="LinkSense" width="280"> </picture> </p>

<h3 align="center">The open-source alternative to WorkBuddy / ChatGPT Enterprise.</h3>

<p align="center">For organizations that want to build and own their AI capabilities without compromising data security or governance.</p>

<hr>

<p align="center"> English | <a href="./README.zh-CN.md">简体中文</a> </p>

<p align="center"> <a href="https://linksense.org/doc/">Documentation</a> · <a href="#quick-start">Quick start</a> · <a href="https://explore.linksense.org/">Live demo</a> · <a href="mailto:hello@linksense.org">Contact</a> </p>

<p align="center"><a href="https://github.com/LingX-AI/LinkSense/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/LingX-AI/LinkSense?style=flat-square&color=FFD700&logo=github&logoColor=white&label=Stars"></a> <!-- <a href="https://linksense.org/stats/?lang=en"><img alt="Registrations" src="https://linksense.org/stats/badges/installations.svg"></a> <a href="https://linksense.org/stats/?lang=en"><img alt="Registered deployments running in the last 30 days" src="https://linksense.org/stats/badges/running.svg"></a> --> <a href="./package.json"><img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white"></a> <a href="./package.json"><img alt="pnpm 12" src="https://img.shields.io/badge/pnpm-12-F69220?style=flat-square&logo=pnpm&logoColor=white"></a> <a href="./apps/web/package.json"><img alt="TypeScript 7" src="https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript&logoColor=white"></a> <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/License-CPAL--1.0-E3B341?style=flat-square"></a></p>

<p align="center"> <a href="https://x.com/LinkSense_OSS"><img alt="Follow @LinkSense_OSS on X" src="https://img.shields.io/badge/Follow%20%40LinkSense__OSS-000000?style=for-the-badge&logo=x&logoColor=white"></a> <a href="https://discord.gg/NBQYnaDWuD"><img alt="Join our Discord" src="https://img.shields.io/badge/Join%20our%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white"></a> </p>

<p align="center">⭐ <em>Help more people find LinkSense and grow the community. Star this repo!</em></p>

LinkSense is an open-source AI workspace for organizations, empowering teams with advanced AI agent capabilities while maintaining control over their technology, data, security, and governance.

https://github.com/user-attachments/assets/a9f5f817-146f-4272-9b5f-4d7bc3b5ad6f

> [!TIP]
> **Try LinkSense without installing it.** [Register for the hosted demo](https://explore.linksense.org/register) and use it as a regular member. Demo accounts have no administrator permissions; to explore the administrator experience, [deploy your own instance](#quick-start).

## Core and Full

Both editions run the same product code and differ in whether built-in Knowledge services are deployed. They are deployment profiles, not separate free and paid editions; see [Choose a deployment](https://linksense.org/doc/deploy/).

| Edition | Includes | Suggested starting resources |
| --- | --- | --- |
| [Core](https://linksense.org/doc/deploy/core/) | Agent workspace, tasks, skills, plugins, MCP, applications, and organization management | 4 vCPU · 8 GiB Docker memory · 60 GiB SSD |
| [Full](https://linksense.org/doc/deploy/full/) | Everything in Core, plus built-in Knowledge parsing, indexing, and retrieval (Elasticsearch + Docling) | 8 vCPU · 10 GiB Docker memory (24 GiB recommended) · 120 GiB SSD |

## Quick start

On Linux or macOS with Docker, run this command to open the [terminal installer](deploy/release/MANAGER.md) and choose Core or Full. On Linux, you may be prompted for your sudo password.

```sh
curl -fsSL https://linksense.org/manager/install.sh | sh
```

To install with a coding agent, give it this prompt.

```text
Help me install and start LinkSense Core by following https://linksense.org/raw/LingX-AI/linksense/main/Install.md
```

For a manual installation, choose [Core](https://linksense.org/doc/deploy/core/) or [Full](https://linksense.org/doc/deploy/full/). The site covers host checks, Docker requirements, installation commands, and [first-time setup](https://linksense.org/doc/deploy/first-setup/).
After installation, durable harness sessions are enabled by default: the release installer provisions the managed Postgres World on both fresh installs and upgrades, and new installations preselect Codex as the default Agent. The first administrator still [completes initial setup](./Install.md#choose-the-default-agent-after-installation) by configuring and testing a default chat model (or switching to Pi, DeepSeek Harness, Claude Agent, or AI SDK). Upgrades preserve an explicitly saved Agent choice and enable durable harness World during system initialization when none was saved. See the [World setup and session diagnostics guide](./docs/development/ai-agent-durable-sessions-operations.md) for configuration and opt-out.

## Key features

- 🤖 **Advanced AI capabilities** — The five agents available through Multi-Harness are Codex, Pi, DeepSeek Harness (DSH), Claude Agent (Claude Code), and AI SDK. Connect a cloud or self-hosted model to run code, process files, analyze data, generate images, and create documents, spreadsheets, presentations, and interactive apps. Start tasks from the web workspace, through messaging channels, or on a schedule.

- 🔗 **Organizational knowledge and business systems** — Search internal documents through Knowledge, extend tooling with Plugins and MCP, and connect documents, email, ERP, and CRM within granted permissions.

- 🧩 **Captured and shared organizational capabilities** — Turn knowledge and working methods into reusable capabilities, shared with specific users and groups. The open-source code can also be customized to fit:
  - **Knowledge:** internal documents and business material, searchable by the AI.
  - **Skills:** working methods and procedures captured as reusable task guidance.
  - **Plugins:** packaged tools and integrations that extend what the AI can call.
  - **Applications:** business needs built into interactive, reusable applications published through the organization application center.

- 🛡️ **Data protection, execution, and access control** — Per-user execution isolation, credential protection, and access control for resources and tools; members use authorized connections without holding credentials. Sensitive-data detection and smart routing keep public work on cloud models while sensitive requests can use local models.

- 🏢 **Unified administration of organizational AI** — Members, model credentials, permissions, tool access, and app publishing in one console, with usage statistics, quotas, resource limits, and audit records.

- 🚀 **Self-hosting with a low starting bar** — Fully open source, enterprise governance included, on existing servers or private cloud. Start small and grow; no GPU purchase is required, and cloud and local models can be combined per task.

## Documentation

| I want to… | Read |
| --- | --- |
| Operate, repair, or upgrade a deployment | [Operations](https://linksense.org/doc/deploy/operations/) |
| Run tasks and use shared resources | [User guide](https://linksense.org/doc/user-guide/overview/) |
| Manage members, models, permissions, and usage | [Administrator guide](https://linksense.org/doc/admin-guide/overview/) |
| Build applications or connect external systems | [Interactive application guide](https://linksense.org/doc/developer-guide/interactive-application/) |
| Work from source or understand the runtime | [Source development](https://linksense.org/doc/deploy/development/) · [Architecture](https://linksense.org/doc/deploy/architecture/) |

For private deployment or business system integration, email [hello@linksense.org](mailto:hello@linksense.org) with your environment, expected usage, and the systems you want to connect.

## Contributing

Read the [contribution guide](./.github/CONTRIBUTING.md) and [repository instructions](./AGENTS.md)
before opening a pull request. Code contributions require a [Contributor License Agreement](./docs/legal/CLA.md).

Questions and feature ideas belong in [GitHub Discussions](../../discussions). Organizations can opt in to the [adopters list](./docs/community/ADOPTERS.md).

## Community & contact

Choose the channel that best fits your question:

- [GitHub Discussions](../../discussions): Get help, share feedback, and propose ideas.
- [GitHub Issues](https://github.com/LingX-AI/LinkSense/issues): Report reproducible bugs and track engineering work. Read the [contribution guide](./.github/CONTRIBUTING.md) before opening one.
- [Discord](https://discord.gg/NBQYnaDWuD): Chat in real time, share your apps, and connect with other LinkSense users.
- [X](https://x.com/LinkSense_OSS): Follow LinkSense for release news and project updates.
- [WeChat group](./docs/brand/wechat-group.jpg): Scan the QR code in WeChat to join the LinkSense user group. If you have trouble joining, email [hello@linksense.org](mailto:hello@linksense.org).

## Security

The isolation boundary is the user Worker; tasks owned by the same user can access their shared files. Normal execution allows outbound internet access without per-command approval, and configured external services receive the data sent to them. Read the [security policy](./.github/SECURITY.md) before exposing a deployment. Report vulnerabilities privately to [security@linksense.org](mailto:security@linksense.org).

## License

LinkSense-owned code is licensed under [CPAL-1.0](./LICENSE). See the
[internal deployment exception](./LICENSE-EXCEPTIONS.md), [attribution requirements](./ATTRIBUTION.md), and [trademark policy](./TRADEMARK.md).
Licensing questions: [licensing@linksense.org](mailto:licensing@linksense.org).

The upstream Codex runtime is licensed under Apache-2.0. LinkSense is an independent project; see the [third-party notices](./THIRD-PARTY-NOTICES.md).

## Star the Repository

<p align="center"><img src="./docs/brand/star-guide.zh-CN.gif" alt="Star LinkSense on GitHub" width="100%"></p>

If you find LinkSense useful or interesting, a GitHub Star ⭐️ would be greatly appreciated.

## Star History

<a href="https://www.star-history.com/?repos=lingx-ai%2Flinksense&type=date&legend=bottom-right"><picture><source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=lingx-ai/linksense&type=date&theme=dark&legend=bottom-right&v=2" /><source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=lingx-ai/linksense&type=date&legend=bottom-right&v=2" /><img alt="Star History Chart" src="https://api.star-history.com/chart?repos=lingx-ai/linksense&type=date&legend=bottom-right&v=2" /></picture></a>

## Acknowledgements

Thanks to the [Linux.do](https://linux.do) community for its support.

Thanks to all the developers who contribute to LinkSense.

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
