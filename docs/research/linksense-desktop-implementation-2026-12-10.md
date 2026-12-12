# LinkSense Desktop：实现记录（2026-12-10）

## 结论

- 桌面应用派生自上游 **OpenYak**（Apache-2.0），产品、代码标识和运行时均收敛为 LinkSense；本地任务使用原生 Codex App Server，LinkSense 云任务继续走现有 API/Runner。
- **AionUi 只作为 UI guide**，没有引入 AionCore，也没有把 LinkSense Web 装进 iframe。
- PR #132 把 Codex/Pi/DSH 的选择与执行放在 LinkSense Runner，不改变本地桌面的 Codex 边界。它让桌面端的价值更集中：桌面壳、本地 Codex、云 API 客户端，而不是第二套多 harness 后端。
- 当前实现位于 `codex/desktop-openyak` 分支的 `apps/desktop-next`。旧 `apps/desktop` 未删除、未修改。

## PR #132 再评估

核对对象：head `081d4ca394f9bac9552850668348419700d188de`，draft。

- 改动集中在 `packages/ai-adapter`、`apps/runner/src/harness`、API system/conversation 投影、部署和依赖；没有修改 `apps/desktop`。
- `packages/shared/src/ai-harness.ts` 只定义 `codex | pi | dsh`、实例级选择、可用列表和 `selection_required`，没有 `textOnly` 字段。
- 云端 harness 由 Runner 执行；桌面只读 bootstrap 的 `ai_harness`、`available_ai_harnesses`、`selection_required`，不能把 `@linksense/ai-adapter` 放进 Electron main 直接运行。
- PR 当前 CI 失败，包括 `verify` 和多个安装脚本任务。失败日志包含 `scripts/installer-image-pull.test.mjs` 断言，因此不能把该 PR 当作“已稳定可合并”的基础。

## 已实现

### 桌面壳与运行时

- 上游 Electron + React + Rust core 导入为 `apps/desktop-next`，保留 Apache-2.0 `LICENSE` / `NOTICE`。
- 根目录增加 `desktop-next:dev/build/check/test`。
- `CODEX_HOME`、运行时 `HOME/USERPROFILE` 隔离到应用 userData，避免复用用户 `~/.codex` 和 `~/.agents/skills`。
- 窗口、托盘、侧边栏、设置、本地存储键、协议 scheme、MCP 服务名和 Codex clientInfo 全部使用 LinkSense 标识；上游归属只保留在 `NOTICE`、`LICENSE` 与研究记录中。
- 默认只启动 Codex / Claude native runtime worker；不再打包 ACP adapter 及其旧版 Codex `0.153.2`，避免同一 Codex 二进制出现两份。
- 不再打包 `@anthropic-ai/claude-agent-sdk-*` 平台二进制（约 191 MB）；Claude Code 改为按需解析用户已安装的可执行文件：`LINKSENSE_CLAUDE_BIN` → 登录 shell `PATH` → `~/.local/bin`、`~/.claude/local` 等安装位置。未解析到时设置页显示“未安装”，使用时给出明确错误，而不是加载缺失的捆绑二进制。

### 模型提供商与应用内更新

- 设置页新增 **Model provider**：填写名称、服务器地址（OpenAI-compatible 网关，如 `http://10.168.1.172:3425/v1`）和 API key，调用 `GET {base_url}/models` 发现服务器上配置的模型，选定默认模型并设为 active。
- API key 仅保存在主进程的 `model-providers.json`（`0600`），renderer 只读 `apiKeyConfigured`；发现模型时如未重新输入 key，则复用已存 key。
- 本地 Codex 不改写 `config.toml`，而是在每个会话启动 `codex app-server` 时用原生 `-c` 覆盖注入：`model_provider`、`model_providers.<id>={name,base_url,wire_api="responses",requires_openai_auth=false,env_key="LINKSENSE_MODEL_API_KEY"}`、`model`；key 通过 `LINKSENSE_MODEL_API_KEY` 环境变量传入。`model/list` 会直接返回该网关上的模型，模型选择器无需改动。
- 提供商与模型在 **新会话** 生效；已打开的会话保持原配置。`wire_api="chat"` 在 Codex 0.172 已不支持，统一使用 `responses`。
- 设置页新增 **Updates**：读取应用版本，调用 GitHub `releases/latest` 比较语义版本；有新版时显示版本号并提供 Download（打开 release 页面）。当前为“检查 + 下载”，真正的静默自动安装仍需 Developer ID 签名与 electron-updater。

### 双执行模式外壳（第 1 期）

- 新增共享 `ExecutionModeSwitch`：本地 Sidebar 与云端 Sidebar 都显示 `Local | Cloud` 段控，当前模式带 `aria-pressed`，切换不整窗重载。
- 本地标题栏显示 `Local` 徽标，云端标题显示 `Cloud` 徽标；云端不再使用单独的“Local workspace”返回按钮。
- 第 1 期只统一外壳与模式标识，暂不合并本地/云端数据源；混合列表、`TaskBackend` 适配器与新建任务模式选择放在后续阶段。

### 混合任务列表（第 2 期）

- 本地 Sidebar 在已登录时新增 **Cloud tasks** 段，列出云端会话并带 `Cloud` 徽标；侧栏最多显示 8 条，完整列表仍在云端工作区。
- 点击云端任务直接打开 CloudWorkspace 并选中对应会话（`initialConversationId`），不再只能落到“新云端任务”。
- 返回本地或登录态变化时自动刷新云端列表；云端不可用时不影响本地 Sidebar。
- 完整 `TaskBackend` 适配器仍未抽出：当前 App 同时持有本地任务与云端会话摘要；先通过“双后端常驻”消除切换卸载，再评估统一主区。

### 双后端常驻（`TaskBackend` 第 1 步）

- 本地工作区与云端工作区不再互斥卸载：首次进入 Cloud 后 CloudWorkspace 常驻，切到 Local 只隐藏；本地 App 同样常驻，因此本地草稿、滚动位置、云端草稿、选中的云任务和 SSE 流状态都能保留。
- 两个工作区各自保留独立 Sidebar 与标题栏；本地 Sidebar 继续承载混合任务列表，云端 Sidebar 继续承载完整云任务搜索/分页。隐藏层使用 `is-hidden` + `aria-hidden`，不会被键盘聚焦。
- `initialConversationId` 仍会在从 Sidebar 选择云任务时切换会话；模式切换按钮只负责显示/隐藏，不再触发整棵组件树重挂载。
- 验收：在本地输入草稿并打 DOM 标记，切到 Cloud 输入云端草稿并打标记，再切回 Local，再切回 Cloud；两边的值、DOM 节点标记和状态全部保留。

### 共享 ChatSurface（`TaskBackend` 第 2 步）

- 新增 `ChatSurface`：统一 `chat-workspace → chat-view → chat-stage + composer` 的结构，父组件仍分别持有本地/云端的消息、流式、审批和发送逻辑。
- 本地 App 与 CloudWorkspace 都改为传入 `titlebar`、`thread`、`composer` 三个插槽；云端额外使用 `cloud-chat-surface` 填满主区。这样后续迁移发送/审批时可以直接替换插槽，而不必再复制布局。
- 本次不改 Codex app-server、LinkSense Cloud API、审批协议或 composer 行为；只收敛布局契约。
- 回归验收覆盖本地输入焦点、双后端草稿保留、Websites/Automations/Knowledge 三个原生页空态；页面布局与改前一致。

### 共享 composer 基础件（`TaskBackend` 第 3 步）

- 新增 `useComposer.ts`：`useComposerDrop` 统一拖拽进入/离开/放下与 files 过滤；`useComposerSubmission` 统一单飞提交、`submitting` 状态和发送后回调；`composerCanSend` 统一“不可用/忙碌/上传中/提交中/无内容”的发送条件。
- 本地 Composer 与 CloudComposer 都改用这三块基础件；差异仍保留在各自 UI 和发送实现中：本地在流式时允许 interrupt-and-send，云端同一时刻只允许一个 turn，上传中的附件会阻止发送。
- 失败发送恢复本地草稿的逻辑保持原样；云端发送后恢复 textarea 焦点。
- 新增纯函数单测覆盖本地流式中断发送、云端忙碌禁止发送、空内容/实例不可用/上传中/提交中禁止发送。

### 本地任务跟随服务器模型

- 登录/恢复会话/刷新 bootstrap 后读取 `GET /api/v1/me/model-preference`，把 `selected_model ?? default_model` 缓存到 `server-model.json`（`0600`，仅主进程可读）；退出登录或服务端未配置模型时清除缓存。
- 本地 Codex 启动时：`followServerModel=true` 且缓存存在时优先使用服务器模型；若当前 provider 的模型列表非空且不包含该模型，则回退到 provider 自己的默认模型。`followServerModel=false` 时完全使用 provider 模型。
- 没有配置本地 provider 时，仍然只注入 `model=<server model>`，让 Codex 使用自己的默认 provider；配置 provider 时继续注入 OpenAI-compatible provider、base URL、API key 和 model。
- 设置页新增 **LinkSense server model** 开关（默认开启），并显示当前服务器模型；本地 provider 的说明改为“服务器模型不可用时的回退”。登录状态变化会自动刷新该区域。
- 新增 `LinkSenseModelsClient`、`server-model.ts` 缓存和模型解析单测，覆盖 selected/default、禁用模型过滤、404 降级、provider 回退与关闭跟随。

### Capabilities（Apps/Tools/Skills）

- 侧栏新增 **Apps & tools** 原生页：已安装列表走 `GET /api/v1/capabilities?view=managed`，市场走 `GET /api/v1/marketplace`。
- 支持类型筛选（Apps & tools / Skills）、搜索、安装与更新（`POST /marketplace/:id/install|update`）、启停（`PATCH /capabilities/:id/preference`）、卸载（`DELETE /capabilities/:id`）。
- 未登录显示登录门；会话与请求都留在主进程，renderer 不接触 token。
- 内置能力标记为 built-in，不提供启停/卸载；本地验收实例当前 9 个已安装能力、市场为空。

### Websites（第 3 期）

- 侧栏新增 **Websites** 原生页：列表走 `GET /api/v1/web-sites?search=&status=published|disabled&limit=`，支持状态筛选、搜索、Open、Publish/Disable 和二次确认删除。
- 发布状态通过 `PATCH /api/v1/web-sites/:id` 更新，删除走 `DELETE /api/v1/web-sites/:id`；请求仍由主进程携带会话完成。
- 网站公开 URL 由服务端返回；本地实例的 HTTP 地址只在等于当前已登录 LinkSense origin 时允许打开，其他外部链接继续要求 HTTPS。
- 当前本地验收实例的网站列表为空，因此 UI 验收覆盖空态、筛选和搜索；真实站点打开与删除需要在有网站的实例上复验。

### Automations（第 4 期）

- 侧栏新增 **Automations** 原生页：列表走 `GET /api/v1/automations`，展示状态、所属任务、周期、时区、下次运行、最近运行结果和错误码。
- 支持 Run now（`POST /api/v1/automations/:id/run`，每次生成新的 `request_id`）、Pause/Resume（`PATCH /api/v1/automations/:id`）和二次确认删除（`DELETE /api/v1/automations/:id`）。
- 周期文案在主进程之外的纯函数中生成并单测，覆盖 hourly/daily/weekly/monthly/yearly；时间展示使用自动化自身的时区，非法时区回退到系统时区。
- 第一版按既定决策只做原生列表与运行控制，创建和复杂编辑仍走 LinkSense Web；当前验收实例没有自动化数据，空态已覆盖。

### Knowledge（第 5 期）

- 侧栏新增 **Knowledge** 原生页：列表走 `GET /api/v1/knowledge-bases`，支持 All/Mine/Shared 范围、Active/Archived/All 生命周期、搜索和分页参数。
- 行内展示所有者、文档就绪数、存储占用/配额、可用状态和更新时间；操作按服务端 permissions 渲染：Archive、Restore、二次确认 Delete。
- 归档/恢复走 `POST /:id/archive|restore`，删除走 `DELETE /:id`；请求由主进程会话执行，renderer 不持有 token。
- 当实例未注册 knowledge 服务（`/api/v1/knowledge-bases` 返回 404）时，页面显示“Knowledge is not available”，不暴露原始 Route not found；当前本地验收实例就是这种情况。
- 创建、上传文档、授权和完整详情仍走 LinkSense Web；桌面端只做列表与生命周期操作。

### 六语言 i18n（第 6 期）

- 使用 `i18next` + `react-i18next`，资源固定为 `zh-CN`、`en-US`、`es-ES`、`pt-BR`、`fr-FR`、`ja-JP` 六份；`zh-CN` 是仓库默认与回退语言，系统语言只决定首次启动的界面语言。
- 设置中的语言选择支持“跟随系统”或显式选择；选择写入 `linksense.language`，应用内切换即时生效，完全退出并重启后保持。
- 已迁移的范围包括 Sidebar、本地/云端执行模式、页面标题栏、完整 Settings（General、LinkSense 登录、Computer Use、Model provider、Appearance、Defaults、Local providers、Codex host capabilities、Updates）、Apps & tools、Websites、Automations、Knowledge、聊天主路径（空态、标题、消息时间与摘要、Composer、模型/项目选择器、Runtime Activity）、本地审批卡与问题卡、Browser/Workbench 面板、文件预览/云文件面板、图片全屏预览与 Markdown/Mermaid 操作层，以及 CloudWorkspace/CloudComposer/CloudAttention。
- 本地审批/问题请求新增 `presentation: 'linksense'` 标记：LinkSense 生成的标题、选项、命令前缀/网络授权范围与 Computer Use/Browser 友好分类由 renderer 按当前语言渲染；ACP 请求不带该标记，provider 自带的标题与选项文案保持原样。
- Automation 周期文案改为通过 i18next 生成，覆盖小时/日/周/月/年、复数、星期和月份；日期与时间按当前界面语言格式化。
- 新增语言解析单测与资源一致性测试：六份资源的 key 集合一致、翻译非空、插值参数一致；旧 `en-US` 硬回退改为 `zh-CN`。
- 桌面端 LinkSense 自有 UI 文案已完成六语言覆盖；品牌名、provider 模型/工具名、文件路径、用户输入和 agent 输出保持原样。
- 第 6 期验证：`pnpm --filter @linksense/desktop-next test` 共 185 个用例全部通过；`package:dir` 产物约 761 MB，`codesign --verify --deep --strict` 通过；packaged GUI 验收覆盖中英文 Settings、四个原生页、聊天空态、Composer、项目选择器，以及切回中文后完全重启仍保持中文。

### LinkSense 实例与登录

- 只接受干净的 HTTP/HTTPS origin；拒绝凭据、path、query、fragment。
- 校验 `/api/v1/system/desktop-instance` 的 JSON、大小、超时、重定向和实例描述符。
- 新增最低桌面版本校验，登录和设置页都使用应用版本。
- 系统浏览器 PKCE S256、随机 state、常量时间比较、`linksense-desktop://auth/callback` 单实例回调。
- refresh token 使用 AES-256-GCM 加密保存，密钥与密文文件 `0600`；access/refresh token 不进入 renderer。
- 支持 `/api/v1/auth/desktop/exchange`、`/api/v1/auth/refresh`、`/api/v1/auth/logout` 和 `/api/v1/system/bootstrap`。

### 云任务

- 主进程新增 LinkSense Cloud 客户端：
  - `GET/POST /api/v1/conversations`
  - `GET /api/v1/conversations/:id`
  - `POST /api/v1/conversations/:id/turns`
  - `POST /api/v1/conversations/:id/turns/:turnId/interrupt`
  - `GET /api/v1/conversations/:id/events`（SSE，含 `Last-Event-ID`、重连、取消）
- renderer 只通过类型化 IPC 拿会话、消息、事件和流状态。
- 云端事件按 animation frame 批量合并，token 不逐条触发 React 提交。
- 云端任务完成后重读一次 detail，纠正流式临时 transcript；不会在每个 token 上重放全量历史。
- 云会话列表支持搜索、分页、运行/失败/停止状态和断线提示。
- 本地与云端是两个独立工作区：本地任务走 LinkSense Core/SQLite，云任务不写本地 transcript。
- 云端 `request_user_form` 问题、审批表单和 Plan review 由原生注意力卡渲染；桌面支持填写/提交、取消，以及 Implement/Revise/Skip/Exit。
- 修复原生 `turn/started` 事件把 Codex 内部 turn ID 覆盖到 LinkSense 公开 `turn_id` 的问题。Stop 现在使用 API 要求的 LinkSense turn ID，并有回归测试。

### 真实实例验收

- 自启动隔离 Core 实例：独立 PostgreSQL 数据库、Redis DB 15、Web/API/Runner 独立端口，未复用或修改其他 worktree。
- 自建首个管理员，配置 OpenAI-compatible 模型渠道，连接探测成功。
- 真实 Electron 验收通过：
  - PKCE 授权码交换、refresh session 恢复
  - 云端发送与持久化完成回复
  - 完全退出并重启后恢复登录和云历史
  - Stop 将指定新会话的 turn 持久化为 `interrupted`
  - 真实 `request_user_form` 卡片提交后 request 变为 `answered`，turn 完成
  - 真实 Plan review 卡片点击 Skip 后 review 变为 `resolved` / `skip`
- 验收由 `apps/desktop-next/scripts/cloud-acceptance.mjs` 重复执行；系统浏览器打开动作在测试中被拦截，但桌面 PKCE state/verifier/callback/exchange 是真实链路。

### UI 与能力边界

- 侧边栏增加 “Cloud tasks”，桌面内切换本地/云端。
- 云工作区为原生 React UI，不是 LinkSense Web WebView。
- 未登录、云任务关闭、管理员未选择 harness、加载中都有独立状态；管理员选择提供 “Open LinkSense Web”。
- 显示当前 harness；非 Codex harness 标记为 text session，不暴露附件、Skills、MCP、Plans、Goals 等桌面控件。
- 1440px 与 390px 宽度做了布局检查；窄屏下导航变为覆盖层，消息和 composer 无横向溢出。

### Orca UI 参考

- 参考对象：[stablyai/orca](https://github.com/stablyai/orca)，MIT，Electron + React 的 agent IDE。只参考视觉与交互，不复制其业务模型或代码。
- 采用点：
  - 原生系统字体、13.5px 基准字号、更紧凑的 30px 侧栏行高和 10.5px 大写分区标签。
  - 深色主题使用炭灰层级（`#1c1c1e` / `#151517`），而不是纯黑；边框为低对比 hairline。
  - 会话头部压缩为 46px，标题作为单行标签，正文列宽 780px。
  - Composer 使用 16px 圆角、内嵌工具栏、圆形发送按钮；焦点只改变中性边框，不出现蓝色 focus ring。
  - 保留 LinkSense 蓝 `#1866e1`（深色 `#6ea8ff`）作为品牌和发送按钮强调色。
- 未采用点：Orca 的多 bot 编排、右侧 Home/Connectors 面板、终端分栏和任务 fleet 不是 LinkSense 当前产品模型。
- 主题切换改成显式 `data-theme` + `prefers-color-scheme` 监听，解决 Electron 中 `nativeTheme` 未同步渲染进程媒体查询的问题；首屏由 `theme-init.ts` 在 React 挂载前设置，避免闪烁。

### 附件、Browser Use 与 Computer Use

- 云端附件使用流式上传；服务端已暂存但未绑定的附件在重新选择会话时恢复，删除失败会恢复本地 UI 状态。
- 云端附件和 Agent artifact 可以鉴权预览、下载，预览缓存有 7 天/100 项上限，响应体流式写盘。
- 任务 Browser 使用独立 Chromium 和 Playwright MCP，支持导航、快照、点击、输入、用户接管、多标签和真实像素截图；packaged app 内已真实完成一次 Agent 点击操作。
- 浏览器创建后直接处于 agent control；用户点击 “Take control” 才暂停 agent，点 “Resume agent” 恢复。避免打开浏览器后还要多点一次才能让 agent 执行。
- Computer Use 使用 checksum 固定的 `agent-desktop 1.4.0`，作为 `linksense_computer` stdio MCP 注入本地 Codex。Settings 读取真实 Accessibility / Screen Recording / Automation 状态，并提供 request 与 System Settings guide。
- MCP 写操作使用 LinkSense 原生审批卡；工具名和内部 MCP 名称不会直接成为用户主文案，批准前可展开查看参数。
- 打包包含 LinkSense Core、Codex 原生二进制、Playwright 依赖和 Computer Use runtime；macOS ARM64 `.app` 使用 ad-hoc hardened runtime 签名。

### macOS 权限身份

- macOS TCC 不接受应用自定义的 “permission GUID”。系统用 bundle identifier、代码签名和 bundle 路径识别应用，TCC 记录也绑定到这些身份。
- LinkSense 的稳定 bundle identifier 是 `org.linksense.desktop`，Settings 的 “Permission identity” 直接显示该值。
- ad-hoc 签名每次重建都会改变 CDHash，TCC 可能把它当成新的授权记录；正式发布必须使用稳定的 Developer ID 签名，不能把本地 ad-hoc 授权当成最终安装体验。

## 验证

已执行：

- `pnpm --filter @linksense/shared build`
- `pnpm --filter @linksense/desktop-next typecheck`
- `pnpm --filter @linksense/desktop-next test`：185/185 通过（新增审批/问题卡六语言、命令前缀/网络授权范围、Computer Use 分类与权限授予文案用例）
- `pnpm --filter @linksense/desktop-next build`
- `pnpm --filter @linksense/desktop-next package:dir`：macOS ARM64 `.app` 成功，`codesign --verify --deep --strict` 通过
- `pnpm desktop-next:package:mac`：`LinkSense-0.1.0-arm64.dmg` 与 zip 成功；DMG 经 `hdiutil` 挂载、应用签名校验、从挂载卷真实启动到主界面、再卸载通过
- 体积优化后：`.app` 当前重建后约 `761 MB`（此前约 `759 MB`）；较最初约 `951 MB` 已主要移除约 `191 MB` 的 Claude Code 平台二进制，DMG `289 MB`、zip `289 MB`；`app.asar` 保持约 `59 MB`
- 打包产物内确认不存在 `@anthropic-ai/claude-agent-sdk-darwin-*` 等平台目录，`@anthropic-ai/claude-agent-sdk` 的 JS 仍完整；packaged app 的 `agent.list` 通过本机 `~/.local/bin/claude` 判定 Claude 可用
- packaged app 内真实本地 Codex 回合通过（`packaged-gui-ok`）
- packaged app 内真实模型提供商回合通过：保存 Magpie 提供商后，本地 Codex 经 `-c` 覆盖使用 `workbuddy-ai/deepseek-v4.1-flash`，返回 `provider-ok`
- 设置页 UI 烟测通过：打开 Settings → Add provider → 发现模型 → 保存，列表显示 `Magpie · active`
- 应用内更新实测：`0.1.0` 对比 GitHub 最新 `v0.3.16`，判定有更新并返回 release 地址
- 双执行模式外壳 UI 烟测通过：Local → Cloud → Local，段控 `aria-pressed` 正确，无页面错误
- 混合任务列表 UI 验收通过：登录后本地 Sidebar 的 Cloud 段 8 条，点击第一条 → CloudWorkspace 选中同一会话，返回本地后段仍在
- Capabilities UI 验收通过：真实登录本地实例 → Apps & tools → Installed 9 → Marketplace 空态 → Apps & tools/Skills 筛选正常
- packaged app 内 Browser MCP 真实导航、快照、点击通过；面板 canvas 分辨率为 1132×1568（CSS 566×784，DPR 2）
- packaged app 内 Browser Use 写路径通过：导航 → snapshot → 用 snapshot ref 点击 Verify → 再 snapshot 读到 `VERIFIED`
- packaged app 内 `linksense_computer` 真实调用 `desktop_status` 返回 `1.4.0`；`desktop_snapshot` 触发并提交了原生审批卡
- packaged app 内 Computer Use 写路径通过：`desktop_snapshot` → `desktop_type` → `desktop_get`，TextEdit 实际收到 `computer-use-ok`，三次审批卡均显示友好文案
- 主题 light/dark/system 在 1440px 与 760px 实际切换成功；Settings 760px 的 Server instance 输入框不再被压成竖条
- packaged app 读取 Computer Use 权限：Accessibility granted、Screen Recording granted、Automation unknown
- i18n packaged GUI 验收通过：隔离实例 `15275/14020/14030`，首次系统语言为 `en-US`；在 Settings 切到英文后检查 Apps & tools、Websites、Automations、Knowledge 的页标题/空态/搜索与操作文案，切回 `zh-CN` 后复检四个页面，关闭并重启后语言选择与导航仍为中文。
- Settings packaged GUI 验收通过：英文下检查 General/LinkSense/Model provider/Appearance/Computer Use/Defaults/Local providers/Updates；切到中文后复检全部章节，确认 Server instance、Check instance、Default provider、Rescan providers、Desktop sign-in、Permission identity 等静态英文已消失，重启后仍保持中文。
- 隔离验收结束后已停止 `15275/14020/14030`，删除临时 env 与 user-data；未留下仓库 `.env` 或 dev process registry。
- 真实 LinkSense 云实例全链路通过：附件上传/绑定/预览、artifact 注册/预览、重启恢复、Stop、表单和 Plan review
- 真实 Electron 生产构建启动；Cloud tasks、连接门、设置往返和本地 composer 切换通过
- 浏览器视觉烟测：1440×900 与 390×844；`scrollWidth === clientWidth`，composer 宽度正常

未执行/未验证：

- 没有通过系统默认浏览器手动点击完成登录；自动验收覆盖了真实授权码与交换，但浏览器打开被测试拦截。
- Pi/DSH 的完整 capability gate 需要在 PR #132 的可运行版本上继续验证。
- 当前是 ad-hoc 签名，没有 Developer ID、notarization、自动更新、Windows 或 Intel Mac 实机验证；DMG 已完成挂载与启动验收。
- ad-hoc 重建会改变 CDHash；TCC 条目可能在每次本地重建后需要重新授权。正式发布需要稳定的 Developer ID 签名。
- PR #132 仍为 draft 且 CI 失败；不能据此宣称云端多 harness 已可交付。

## 关键文件

- `apps/desktop-next/src/main/linksense-auth.ts`
- `apps/desktop-next/src/main/linksense-cloud.ts`
- `apps/desktop-next/src/main/linksense-instance.ts`
- `apps/desktop-next/src/main/index.ts`
- `apps/desktop-next/src/main/claude-binary.ts`
- `apps/desktop-next/src/main/model-providers.ts`
- `apps/desktop-next/src/main/updates.ts`
- `apps/desktop-next/src/main/linksense-capabilities.ts`
- `apps/desktop-next/src/shared/model-providers.ts`
- `apps/desktop-next/src/shared/capabilities.ts`
- `apps/desktop-next/src/renderer/src/ModelProviderSettings.tsx`
- `apps/desktop-next/src/renderer/src/UpdateSettings.tsx`
- `apps/desktop-next/src/renderer/src/Settings.tsx`
- `apps/desktop-next/src/renderer/src/i18n.ts`
- `apps/desktop-next/src/renderer/src/i18n/language.ts`
- `apps/desktop-next/src/renderer/src/i18n/zh-CN.ts`
- `apps/desktop-next/src/renderer/src/i18n/en-US.ts`
- `apps/desktop-next/src/renderer/src/LanguageSetting.tsx`
- `apps/desktop-next/src/renderer/src/formatAutomationSchedule.ts`
- `apps/desktop-next/src/renderer/src/ExecutionModeSwitch.tsx`
- `apps/desktop-next/src/renderer/src/CapabilitiesPage.tsx`
- `apps/desktop-next/src/renderer/src/CloudWorkspace.tsx`
- `apps/desktop-next/src/renderer/src/cloudEvents.ts`
- `apps/desktop-next/test/linksenseAuth.test.ts`
- `apps/desktop-next/test/linksenseCloud.test.ts`
- `apps/desktop-next/test/cloudEvents.test.ts`
- `apps/desktop-next/test/i18n.test.ts`
- `apps/desktop-next/scripts/cloud-acceptance.mjs`

## 下一步边界

完整的旧端/新端对齐矩阵、删除前置条件和验证边界见
[Desktop parity 2026-12-11](../development/linksense-desktop-parity-2026-12-11.md)。

当前结论：新端已补齐服务器模型回环代理，并用真实 Codex 子进程完成回合；
审批/完成两类原生命名通知及点击定位本地任务也已覆盖。删除旧 `apps/desktop` 前仍需明确本地
运行时的设备级/账号级范围、远程控制能力取舍，
以及云端任务通知是否需要。诊断导出基础已补；Developer ID、公证、静默更新和
电源保持也已覆盖，锁屏/休眠撤销 Computer Use 仍待补。Windows 仍按首发范围延后。Pi/DSH 的 capability gate 需在 PR #132 可运行
版本上继续验证，不能硬编码不存在的 `textOnly` 字段。
