# Agent Harness 与开发者桌面工作台能力版图

- 研究日期：2026-12-20
- 范围：OpenAI Codex app、Claude Code/Claude desktop、Cursor、Windsurf、Cline、Roo Code、Zed、VS Code Copilot，以及 Raycast/Linear 类桌面交互
- 目的：为 LinkSense Desktop 的多 Agent 工作台提供可核验的产品能力参考
- 证据规则：`已确认` 只记录官方产品页、官方文档、官方仓库或官方 changelog 中明确描述的能力。`候选建议` 是面向 LinkSense 的设计判断，不代表这些产品全部已实现或 LinkSense 已支持。

## 结论摘要

1. **P0：把 Agent 选择、模型/Provider、权限模式、工作区和会话恢复拆成独立维度。** Zed 明确区分 agent path 与 LLM provider，VS Code Chat 也把 session target、agent、language model、permissions 分成独立控件。这个边界最适合保留 LinkSense 现有公用 Provider 与服务器 Provider 的优先级，切换 Agent 时只改变 harness。
2. **P0：会话必须是可恢复的工作单元。** Claude Code、Cline、Codex app 都把历史、工具调用、结果或检查点保存下来。LinkSense 至少需要持久化会话标识、Agent 类型、Provider 来源、工作目录/项目、最后状态和恢复入口。
3. **P0：所有工具调用都要可见并有一致的审批/中断语义。** VS Code 明示展示工具调用并支持撤销，Zed 默认工具权限为确认，Claude Chrome 在未允许站点前暂停询问。LinkSense 不应把不同 Agent 的审批状态混成一个全局开关。
4. **P1：并行线程与隔离工作树值得优先于“一个大聊天”。** Codex app、Zed、Cursor、Claude Projects 都强调并行任务，Codex、Zed 和 Windsurf Arena 还用 worktree 或独立环境隔离变更。
5. **P1：把计划、队列、后台运行和结果审查作为工作台的一等状态。** Windsurf 有 Plan/Code/Ask、队列消息和 checkpoints，Cursor 有 queued/steer、checkpoints、side chat，Codex app 有 automations review queue，Claude Projects 有 waiting-on-you 与 PR review 概览。
6. **P2：Raycast/Linear 式交互应服务于高频导航和动作执行。** 一键唤起、可搜索命令面板、键盘优先、上下文动作菜单和可组合扩展，比额外增加复杂设置页更值得投入。

## 横向能力矩阵

| 能力 | 官方产品证据 | 对 LinkSense 的候选含义 | 优先级 |
| --- | --- | --- | --- |
| 多 Agent 并行 | Codex app 的独立 threads/projects/worktrees；Zed 的 Parallel Agents；Claude Projects 的 parallel threads；Cursor Background/Cloud Agents | 工作区列表显示运行、等待输入、已完成、失败。每个任务有独立 Agent 和隔离目录 | P0 |
| 会话恢复 | Claude Code 保存 transcript，可 `--continue`、`--resume`、branch；Cline task history 可跨会话恢复；Codex app 复用 CLI/IDE history | 恢复必须保留原 Agent、Provider 来源、权限和工作目录。不得因切换 Agent 串用凭据 | P0 |
| Provider 与 Agent 分离 | Zed 直接区分 agent path 与 LLM provider；VS Code 分离 Session Target、Agent、Model、Permissions | LinkSense 现有 Provider 逻辑继续作为凭据/模型边界，Agent 仅选择运行时 | P0 |
| 工具审批与中断 | VS Code 显示每次 tool invocation、terminal approval 和 Undo；Zed `confirm/allow/deny`；Claude Chrome site permission | 每个工具调用显示状态和输入，支持 stop、等待审批、失败重试，且不伪造额外 turn | P0 |
| 检查点/撤销 | Cursor checkpoints；Cline Git-based checkpoints；Windsurf named checkpoints；Codex app review diff | 提供“查看差异/恢复到检查点”，将临时撤销与 Git 提交分开 | P1 |
| 计划与任务清单 | Windsurf Plan mode 与 conversation task list；Cursor Projects/Plan；Claude Projects coordinator | 长任务显示可编辑计划、子任务状态和阻塞原因 | P1 |
| 消息队列/即时 steer | Windsurf queued messages；Cursor queue、Send now、side chat | 运行中允许排队下一条，另提供在安全边界发送的 steer。中断需要明确区分 stop 与新 turn | P1 |
| Browser/桌面验证 | Claude Code Chrome visible automation；Cursor Cloud Agents remote desktop；VS Code agent tools | 浏览器或桌面能力必须显式授权，结果带截图/日志/录屏等证据 | P1 |
| 记忆与项目规则 | Claude `CLAUDE.md`/`AGENTS.md` + auto memory；Windsurf Memories & Rules；Zed Skills/Instructions | 项目指令、用户偏好、自动总结分层存储，显示来源和作用域 | P1 |
| MCP/外部工具 | Zed MCP；Roo project/global MCP precedence；Cursor Cloud MCP；Windsurf MCP | MCP server 配置按用户/项目隔离，并在每个 Agent 线程中可见 | P1 |
| 快捷命令与命令面板 | Raycast Search Bar/Action Panel/Hotkeys；Linear `Cmd/Ctrl+K` command menu 与快捷键 | 用全局 command palette 统一新会话、切换项目、暂停、恢复、重试、打开设置 | P2 |
| 结果审查/交付 | Codex review diff/open editor；Claude Projects overview/PR review；Cursor artifacts/PR | 线程结束页汇总改动、测试、日志和待人工确认项 | P1 |
| 共享/协作 | Codex projects/worktrees；Claude Projects；Cursor multiplayer surfaces | 后续可支持分享 thread/结果，但先保证本地和服务器凭据边界 | P2 |

## 产品证据与可借鉴点

### 1. OpenAI Codex app

#### 已确认

- Codex app 面向多任务和长时间运行工作，Agent 在按项目组织的独立 thread 中并行运行。用户可以在 thread 中检查改动、评论 diff，并在编辑器中打开继续手工修改。内置 worktree 支持让多个 Agent 在同一仓库的隔离副本中工作。来源：[Introducing the Codex app](https://openai.com/index/introducing-the-codex-app/)。
- Codex app 复用 Codex CLI 与 IDE extension 的会话历史和配置。来源：[Introducing the Codex app](https://openai.com/index/introducing-the-codex-app/)。
- Skills 用于把重复的研究、文档、Linear 管理或部署流程固化为可复用工作流。Automations 把 instructions 与可选 skills 按计划运行，完成后进入 review queue。来源：[Introducing the Codex app](https://openai.com/index/introducing-the-codex-app/)。

#### 候选建议

- **P0** 保留 LinkSense 的项目/线程层级，把 worktree 与会话状态放在 Agent harness 之下，避免以 Provider 或模型作为线程主键。
- **P1** 增加“已完成但待审查”队列，展示 diff、测试结果和 Agent 输出，而不是自动把后台结果视为已交付。
- **P2** Skills/Automations 可作为后续扩展点。当前多 Agent 基线不需要先实现调度平台。

### 2. Claude Code 与 Claude desktop

#### 已确认

- Claude Code 是可读代码库、编辑文件、运行命令并连接开发工具的 Agent，运行表面包括 terminal、IDE、desktop app 和 web。来源：[Claude Code overview](https://code.claude.com/docs/en/overview)。
- Claude Code 的 Projects 是一个持续对话，能为相关任务创建并行 threads。线程可以是 cloud session，也可以要求在线程自己的电脑上运行。Overview 显示完成、待审查 PR 和等待用户回答的线程。云线程在关闭笔记本后仍可继续。来源：[Projects](https://code.claude.com/docs/en/claude-projects)。
- Claude Code 用 `CLAUDE.md` 或 `AGENTS.md` 保存项目指令，并提供自动记忆。官方说明区分了人工编写的 instructions 与 Claude 写入的 learnings，且记忆按 repository/worktree 作用域工作。来源：[How Claude remembers your project](https://code.claude.com/docs/en/memory)。
- Session 会持续写入本地 transcript，可继续、恢复、命名、分支或切换。恢复会带回历史、工具调用和结果、模型、权限模式及活动目标。桌面 app 可以恢复 CLI session。来源：[Manage sessions](https://code.claude.com/docs/en/sessions)。
- Claude in Chrome 让 Agent 在可见浏览器窗口中执行测试、调试、表单填写、数据提取和文件上传。未授权站点或登录/CAPTCHA 会暂停并请求人工处理。来源：[Use Claude Code with Chrome](https://code.claude.com/docs/en/chrome)。

#### 候选建议

- **P0** 采用“Project/Thread + 可恢复 transcript”的数据模型。恢复时强制沿用原 Agent、Provider 来源和 permission mode。
- **P1** 把 `AGENTS.md`/项目规则和用户偏好显示为线程上下文来源，并对自动记忆提供查看和删除入口。
- **P1** 浏览器工具统一为“可见动作 + 逐站点授权 + 可中断”，结果支持截图和 DOM/console 摘要。不要默认把登录态复制到另一 Provider。

### 3. Cursor

#### 已确认

- Cursor 0.50 changelog 记录了 Background Agent 预览。Agent 可以在远程环境后台运行，支持并行多个 Agent，用户可查看状态、发送 follow-up 或 take over。来源：[Cursor 0.50 changelog](https://cursor.com/changelog/0-50)。
- 同一 changelog 记录了 `@folders` 全代码库上下文、多根 workspace、聊天导出和 chat duplication。来源：[Cursor 0.50 changelog](https://cursor.com/changelog/0-50)。
- Cursor 的官方 Cloud Agents 文档描述了隔离 VM、并行 Agent、MCP、独立分支、远程桌面控制，以及截图、视频和日志 artifacts。来源：[Cloud Agents](https://cursor.com/docs/background-agent)。
- Cursor Agent 文档描述了 checkpoints、queued messages、立即 steer、side chats 和本地 conversation search。来源：[Agent overview](https://cursor.com/docs/agent/overview)。

#### 候选建议

- **P0** 将“运行位置”建模为 local/server/remote sandbox 的独立字段，避免把远程 Agent 当成普通本地进程。
- **P1** 为每个运行显示环境、分支、工具调用、产物和接管入口。对于 LinkSense，先只记录可审计的元数据，不复制不必要的仓库内容。
- **P1** 支持复制会话探索另一条路径。复制必须创建新会话标识，不能复用原会话的执行状态或凭据。

### 4. Windsurf Cascade

#### 已确认

- Cascade 支持 Code/Chat 或 Code/Plan/Ask 等模式。官方文档描述 Code 可编辑文件、运行终端、安装依赖并完成多步任务，Plan 先探索并生成外部 Markdown 计划，Ask 只使用搜索类工具。来源：[Cascade overview](https://docs.windsurf.com/windsurf/cascade/cascade)、[Cascade modes](https://docs.windsurf.com/de/windsurf/cascade/modes)。
- Cascade 支持 Memories & Rules、MCP、terminal、Workflows、App Deploys、模型选择、内置计划清单和 queued messages。来源：[Cascade overview](https://docs.windsurf.com/pt-BR/windsurf/cascade/cascade)。
- Cascade 提供 named checkpoints 和回滚，也支持多个 Cascade 实例并行运行。官方提示同时编辑同一文件可能产生竞争，建议用 worktrees 隔离。来源：[Cascade overview](https://docs.windsurf.com/pt-BR/windsurf/cascade/cascade)。
- Windsurf 的 Arena 可以用多个模型在独立 session/worktree 中并行回答同一 prompt，并在选定答案后收敛。来源：[Arena](https://docs.windsurf.com/ro/windsurf/cascade/arena)。

#### 候选建议

- **P1** 在 LinkSense 中先落地 Plan/Execute 两个最小模式，模式决定工具集合和权限，而不是切换 Provider。
- **P1** 允许运行中排队下一条指令，并给出发送/删除/立即中断的明确动作。
- **P2** 模型 Arena 是高成本功能，只有当单 Agent 流程稳定后再评估。可复用 worktree 机制，避免并行编辑互相覆盖。

### 5. Cline

#### 已确认

- Cline 把每次交互组织为独立 task，task 保存完整对话、代码变更、命令执行和决策，并创建 Git-based checkpoints。任务可中断、跨会话恢复。来源：[Tasks](https://docs.cline.bot/core-workflows/task-management)。
- Cline 的 task history 支持搜索、排序、收藏和恢复。恢复时会检查文件状态与 checkpoints。来源：[Tasks](https://docs.cline.bot/core-workflows/task-management)。
- 官方文档说明 Cline 可运行在本机桌面、VS Code、JetBrains 和 CLI，并连接用户选择的模型 Provider。来源：[Cline joining Replit](https://docs.cline.bot/joining-replit)。

#### 候选建议

- **P0** 采用 task 级别的 checkpoint/恢复语义，尤其要保存“恢复前文件状态检查”结果。
- **P1** 提供历史搜索与收藏，先按项目、Agent、状态和最近更新时间筛选，避免先做复杂全文索引。
- **风险**：Cline 官方页面当前包含服务变更说明。实现时应把 Cline harness 当可替换外部 Agent，不能把其账户或云服务当作 LinkSense 基础设施。

### 6. Roo Code

#### 已确认

- Roo Code 官方仓库曾描述 Code、Architect、Ask、Debug 和 Custom Modes，用不同模式分别处理编辑、架构规划、问答、调试和团队工作流。来源：[Roo Code repository](https://github.com/RooCodeInc/Roo-Code)。
- Roo Code 文档支持全局 MCP 配置和项目级 `.roo/mcp.json`。项目级配置优先于同名全局配置，支持 stdio、Streamable HTTP 和 SSE。来源：[Using MCP in Roo Code](https://docs.roocode.com/features/mcp/using-mcp-in-roo)。
- Roo Code 官方仓库当前声明 Roo Code extension 已于 2026-05-15 关闭。来源：[Roo Code repository](https://github.com/RooCodeInc/Roo-Code)。

#### 候选建议

- **P1** 可借鉴“模式 = 工具集合 + 指令 + 目标”的抽象，但不要直接依赖 Roo Code 运行时。
- **P1** MCP 应支持用户级与项目级配置，并明确优先级、传输类型和单线程启用状态。
- **风险**：由于官方仓库声明项目关闭，Roo Code 只适合作为历史设计参考，不应列为 LinkSense 的稳定发布 Agent。

### 7. Zed

#### 已确认

- Zed 提供三种 Agent path：Zed Agent、External Agents 和 Terminal Threads。官方明确将 Agent path 与 LLM Provider 分开，External Agent 可使用自己的 auth/config。来源：[Agents](https://zed.dev/docs/ai/agents)。
- Zed Agent 在 Agent Panel 和 Threads Sidebar 中运行，可读/搜索项目、编辑文件、执行终端命令、使用 MCP、Skills、Instructions，并在 review UI 显示变更。来源：[Zed Agent](https://zed.dev/docs/ai/zed-agent)。
- Threads Sidebar 按项目组织线程，支持每线程选择 Agent、跨项目工作、worktree 隔离、停止和归档。来源：[Parallel Agents](https://zed.dev/blog/parallel-agents)。
- Zed 设置中提供默认 tool permission `allow/deny/confirm`、profile、自动 compact、MCP 和 external agent server 配置。来源：[All Settings](https://zed.dev/docs/reference/all-settings)、[Agent Settings](https://zed.dev/docs/ai/agent-settings)。

#### 候选建议

- **P0** 直接采用 Zed 的概念边界：`agentType`、`providerSource`、`model`、`permissionMode`、`project/thread` 分字段持久化。
- **P0** Agent 切换只更新 `agentType`，Provider 和凭据引用保持原值，除非用户在 Provider 设置中显式改变。
- **P1** 线程侧栏提供停止、归档、恢复和按项目过滤。每个线程显示当前 Agent path 与 Provider 来源，减少凭据串用风险。

### 8. VS Code GitHub Copilot

#### 已确认

- VS Code Chat view 将 Agent 放在代码旁边，并保留 editor、debugger、tests、terminal 和 notebooks。每个 session 是当前 workspace 的保存会话，可离开后返回。来源：[Use the Chat view](https://code.visualstudio.com/docs/agents/run/chat-view)。
- Chat 输入控件把 Session Target、Agent、Language model 和 Permissions 分开。运行中可附加上下文、steer、stop，并通过 Review and revert inspect/undo 变更。来源：[Use the Chat view](https://code.visualstudio.com/docs/agents/run/chat-view)。
- Copilot agent mode 会自主选择上下文和文件，提出编辑与终端命令，监视编译/测试输出并迭代修复。工具调用透明显示，终端需要批准，支持 Undo Last Edit。来源：[Introducing GitHub Copilot agent mode](https://code.visualstudio.com/blogs/2025/02/24/introducing-copilot-agent-mode)。
- VS Code 的 Workspace Trust 会影响 Agent 能否运行工具或编辑文件，Restricted Mode 会阻止 Agent 工具。来源：[Set up GitHub Copilot in VS Code](https://code.visualstudio.com/docs/setup/copilot)。

#### 候选建议

- **P0** LinkSense 的输入区可以借鉴四个独立选择器，但在桌面端优先将 Agent 与 Model/Provider 分组，避免用户误以为换模型就换凭据。
- **P0** 对终端、文件写入、浏览器等工具显示逐次审批和撤销入口。保留 LinkSense Server Provider 的服务端授权边界，客户端只显示可用能力。
- **P1** 将 workspace trust/项目可信状态作为工具策略前置条件，而不是在首次危险调用时才报错。

### 9. Raycast 类桌面工作台交互

#### 已确认

- Raycast 的核心定位是让 apps、files、extensions、AI 和 dictation 一键可用，Manual 将 Search Bar、Action Panel、Command Aliases & Hotkeys、Keyboard Shortcuts、Quicklinks、Automations、MCP、Skills 和 Projects 作为独立能力。来源：[Raycast Manual](https://manual.raycast.com/)。
- Raycast Extension API 用 React、Node.js 和 TypeScript 构建扩展，并提供内置 UI 组件、类型化 API、热重载和发布 Store。来源：[Raycast developer docs](https://developers.raycast.com/)。

#### 候选建议

- **P2** 提供一个全局 command palette，支持“新建会话、切换 Agent、切换项目、恢复最近会话、暂停/停止、打开 Provider 设置”等动作。
- **P2** 每个命令显示快捷键、当前上下文和是否需要审批。快捷键只触发可逆 UI 操作，危险工具仍需正常权限检查。
- **P2** 可评估轻量扩展边界，但不应因为借鉴 Raycast 而新增插件市场或脚本运行时。

### 10. Linear 类项目工作台交互

#### 已确认

- Linear 文档说明多数视图支持键盘和 command menu 操作，board/list 可以快捷切换，选中、批量选中、移动和创建 issue 都有快捷键。来源：[Board layout](https://linear.app/docs/board-layout)。
- Linear 的 issue editor 支持 Markdown、slash commands、附件和 `Cmd/Ctrl+K` command menu。来源：[Editor](https://linear.app/docs/editor)。
- Linear changelog 记录了可搜索的 keyboard shortcuts help，并强调 command menu 用于替代大量下拉菜单和执行上下文动作。来源：[Keyboard shortcuts help](https://linear.app/changelog/page/18)、[New version of Linear desktop application](https://linear.app/changelog/2019-06-20-international-keyboard-shortcut-improvements)。

#### 候选建议

- **P2** 对线程、项目和 Agent 运行提供上下文命令菜单，优先覆盖少量高频动作，不复制 Linear 的完整项目管理能力。
- **P2** 提供可搜索快捷键帮助页，并在命令菜单中展示当前对象可用动作。移动端/触控场景仍保留可见按钮。

## LinkSense 推荐的最小落地顺序

### P0：稳定的多 Agent 会话内核

1. 将 Agent、Provider source、model、permission mode、project/worktree、thread/session id 分离持久化。
2. Agent 切换不覆写 Provider 或凭据。恢复旧会话时沿用会话保存的 Agent 和 Provider 边界，发现配置不可用时给出显式修复入口。
3. 统一事件模型覆盖 token 流、tool call、approval required、running、stopped、completed、failed 和 resumable。
4. 将所有工具调用显示在时间线中，支持停止、等待批准和查看输入/输出摘要。

### P1：可审查的并行工作

1. 项目线程侧栏显示运行中、等待输入、完成、失败和可恢复状态。
2. 本地 worktree 或服务器隔离环境与 thread 一一对应，避免并行 Agent 写入同一工作树。
3. 计划、排队消息、检查点、diff、测试结果和日志作为线程附属物展示。
4. 浏览器/桌面验证产出截图、日志或录屏，并沿用显式授权。

### P2：桌面效率层

1. 全局 command palette 与可搜索快捷键帮助。
2. 线程级上下文命令菜单和最近会话快速恢复。
3. 轻量 skills/automations 入口，先复用现有 LinkSense 任务能力，再评估扩展生态。

## 未确认与风险

- 本文是产品能力研究，不验证 LinkSense 当前代码是否已实现这些能力，也不构成发布承诺。
- 各产品计划、账户层级和实验功能会变化。Cursor Background Agent、Claude Projects、Windsurf Arena 等页面包含预览或分阶段发布描述，落地时应重新核对官方文档。
- Roo Code 官方仓库声明项目关闭，因此只保留模式/MCP 设计参考，不建议把 Roo Code 作为稳定外部依赖。
- 本文没有比较价格、模型质量或数据保留政策。若要做 Provider 选择器或企业采购评估，应另行进行安全、合规和成本研究。
