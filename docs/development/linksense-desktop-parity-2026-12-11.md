# LinkSense Desktop：旧 Go 端删除记录与能力对齐审计（2026-12-11）

## 结论

`apps/desktop-next` 已经是独立的 Electron 桌面产品：原生窗口、本地 Codex 运行时、云任务、Browser Use、Computer Use、Capabilities/Sites/Automations/Knowledge 和六语言都由桌面端自己承载，不是 LinkSense Web 的 WebView 包装。

2026-12-11 清理决策：本地任务保持设备级，旧远控功能随 Go 桌面端一起移除。

2026-12-12 桌面新增按设备授权的 [Web 接力](../../apps/desktop-next/README.md#implemented-slice)。同实例同账号可以查看已同步的本机会话，在原电脑在线时发文本续聊，离线时查看上次同步的历史。审批和本机文件留在原电脑。下方对齐矩阵记录的是旧端删除时的状态。

本轮在隔离 PostgreSQL 与 Redis 上验证了新增迁移、设备授权和撤销、Web 续聊去重、离线历史及账号归属。macOS Electron 与 Chrome 联调覆盖新建任务、连续两条 Web 续聊、原机审批、关窗重开、进程退出后恢复原 Codex thread、草稿及预览保留，以及 1440×900 与 390×844 的 Web 只读状态。回合使用确定性运行时测试夹具，打包版关窗测试使用隔离钥匙串夹具。macOS ARM64 的临时本地包通过 ad-hoc 签名校验。正式签名、公证及实际更新通道仍按发布阶段验收。

2026-12-11 已删除旧端。`apps/desktop`（MyGo/Go 应用）、`apps/web` 中的旧宿主适配与内嵌工作台、服务端远程控制路由与契约、以及 `desktop:*` 根脚本均已移除，分四个提交落地：

- `758e7c7c` refactor(api): remove the desktop remote control routes and contracts
- `33a8d7ae` refactor(web): remove the Go desktop host integration
- `5e577cb5` chore(scripts): remove the Go desktop build and release scripts
- `d84e0b88` chore(desktop): remove the Go desktop app

下文的对齐矩阵保留为删除依据；“前置条件”记录删除时各项的状态。仍未被新端承接的两类能力不再是删除阻塞项，而是后续工作：

1. **系统级桌面能力**：审批/完成通知、电源保持、诊断导出已在本地任务上落地；云端任务通知、锁屏/休眠撤销 Computer Use 仍未完成。
2. **分发与企业能力**：固定实例/托管配置、Developer ID 公证与静默更新、Windows 安装器仍未完成；按首发范围取舍。

本地任务范围已定为设备级：`CODEX_HOME` 和 core SQLite 归这台电脑，不随账号隔离，纯本地任务不随登录/退出/切换实例重启。旧端的账号级 `CODEX_HOME` 派生不再保留。

本次已补齐服务器模型代理：新端登录 LinkSense 后，本地 Codex 可以通过主进程回环代理使用服务器上配置的模型，不再只是把模型名注入 Codex。该链路已用真实 Codex 子进程跑通一个完整回合（见“验证”）。

## 对齐矩阵（删除前的对比）

“旧端”一列描述的是已删除的 `apps/desktop` 在删除前的行为，保留作为取舍依据，不再对应仓库中的代码。

状态说明：

- **已覆盖**：新端有可用的等价实现。
- **部分覆盖**：主路径可用，但边界、隔离或运维能力不足。
- **必须移植**：删除旧端前必须完成，否则会造成明确的功能/安全回退。
- **待拍板**：新旧端产品模型不同，必须先由产品确认是否保留旧行为。
- **有意调整**：新端的产品模型不同，旧行为不再适用，但需要记录为已接受的产品决策。
- **延后**：不阻塞内部使用，但正式发布前应完成。

| 能力 | 旧 `apps/desktop` | 新 `apps/desktop-next` | 状态 | 处理建议 |
| --- | --- | --- | --- | --- |
| 独立桌面壳 | Go + MyGo + WKWebView，承载 `apps/web` | Electron + React + Rust core，自带原生页面 | 已覆盖 | 保留新端 |
| 本地 Codex 任务 | App Server、历史、续聊、审批、问题、stop/steer、文件变更 | 原生 Codex runtime worker，支持 thread/turn、审批、问题、计划、文件事件 | 已覆盖 | 保留新端；继续用真实 Codex 回归 |
| 云任务 | 现有 LinkSense API/Runner、SSE、附件、工件 | 原生云工作区、SSE 重连、附件、工件、Stop、表单、Plan review | 已覆盖 | 保留新端 |
| 本地/云端切换 | 早期为互斥页面；后期有混合列表 | Local/Cloud 段控、双工作区常驻、混合任务列表 | 已覆盖 | 保留新端 |
| LinkSense 登录 | PKCE、加密刷新会话、实例校验、最低版本 | 同等 PKCE、AES-256-GCM 会话、实例校验、最低版本 | 已覆盖 | 保留新端 |
| 服务器地址切换 | 原生连接窗口、固定实例、托管配置、切换时停本地运行时 | 设置页校验并登录新 origin；服务器模型代理使用时，登录/退出/切换实例会重启 local core 并重载渲染器 | 部分覆盖 | 固定/托管配置仍缺；纯本地任务不随账号重启（已接受，见下） |
| `CODEX_HOME` 隔离 | 按 instance + origin + account 隔离 | 设备级 `userData/codex`；core SQLite 也是设备级 | 有意调整（已拍板） | 本地任务设备级：历史与运行时归这台电脑，不按账号隔离；不实现 per-account core DB + Codex home |
| 本地模型 | 通过服务器 `/desktop/local-model` 代理，provider 凭据留在服务器 | 支持本地 OpenAI-compatible provider；本次新增登录后服务器模型回环代理 | 已覆盖（本次补齐） | 保留两条路径：服务器模型优先，本地 provider 作为覆盖/回退 |
| 服务器模型 | 旧端只走代理，不在本地保存 provider key | 本次新增 `local-model-relay.ts`，主进程持有 relay token，Codex 通过 127.0.0.1 回环调用 | 已覆盖（本次补齐） | 用真实实例复核计费、隐私保护和模型切换 |
| 本地 provider 自定义 | 不支持（凭据在服务器） | 设置页支持 base URL、API key、模型发现和 active provider | 有意调整 | 符合用户“也可以加自己的模型提供商”的要求；文档说明 key 存在本机 |
| 浏览器控制（Agent） | 有 Browser Use/扩展相关能力 | 独立 Chromium + Playwright MCP、快照/点击/输入/接管/多标签 | 已覆盖 | 保留新端 |
| 远程控制（手机/浏览器控制本机任务） | 目录授权、二维码、Web 控制页、start/continue/stop | 未实现 | 不做（已拍板，v1） | 不移植；后续如需要，再作为 opt-in 能力单独设计 |
| Computer Use | `agent-desktop`、权限引导、审批、暂停/停止 | `agent-desktop 1.4.0`、权限状态、审批卡、Computer Use MCP | 已覆盖 | 保留新端；继续做真实 TCC/打包验收 |
| 审批与问题卡 | 原生审批、问题、命令/文件/Computer Use 分类 | 原生审批、问题、Plan review、命令/网络/Computer Use 分类 | 已覆盖 | 保留新端 |
| 系统通知 | 审批等待、任务完成、点击回到对应任务 | 审批等待、任务完成两类静默通知；点击聚焦并打开对应本地任务 | 已覆盖（本地任务） | 正文不含任务内容；云端任务通知仍未做 |
| 电源/锁屏生命周期 | 活跃 turn 保持运行；锁屏/休眠撤销 Computer Use | 活跃本地 task 持有 `prevent-app-suspension`；锁屏/休眠停止浏览器画面采集；Computer Use 未显式撤销 | 部分覆盖 | 已覆盖基础电源保持；若要完全对齐，补锁屏/休眠时撤销 Computer Use target |
| 诊断导出 | 固定字段 JSON，无路径/内容/凭据 | Help 菜单导出固定字段 JSON：版本/平台/架构/Codex/登录状态/模型代理/Computer Use/通知/更新源；无路径、ID、URL、内容、凭据 | 部分覆盖 | 基础已覆盖；可选补稳定错误码和无内容性能计数器 |
| 离线只读历史 | 24 小时离线证明，只读本地历史 | 本地任务本身不依赖登录，离线可继续使用本地 Codex | 有意调整（已拍板） | 新端本地优先，旧“离线证明”不再是必需；本地历史为设备级 |
| 托盘/菜单栏 | 有 | Electron Tray，打开/退出 | 已覆盖 | 可补“Stop Computer Use”等菜单项 |
| 单实例/深链 | `linksense-desktop://connect`、`auth/callback` | `linksense-desktop://auth/callback`、单实例、`open-url` | 部分覆盖 | 补 `connect?origin=` 预填和固定实例深链 |
| 固定实例/托管配置 | 编译期 `--server-url`、托管 profile、恢复页 | 设置页手填 origin；无编译期固定和托管源 | 延后（企业分发前） | 若继续支持内部/企业包，删除旧端前必须补 |
| 应用内更新 | 签名 manifest、stable/beta、下载/暂存/安装/重启 | GitHub latest 检查 + 打开 release 页 | 部分覆盖（按决策延后） | 正式发布再接 electron-updater；签名材料未就绪前不阻塞内部使用 |
| macOS 签名/公证 | Developer ID、notarization、staple 流程 | ad-hoc hardened runtime | 延后 | 用户已明确“签名先不急”；正式外部分发前完成 |
| Windows | Go 端支持 Windows 本地任务/安装器 | Electron 有 win32 代码路径，但未打包/验收 | 延后（首发 macOS ARM64） | 若首发范围仍只有 macOS，可先不阻塞删除；否则必须补 Windows 安装与 sandbox 验收 |
| Intel Mac | 旧端有 x64 构建路径 | 当前只验证 ARM64 | 延后 | 按首发范围决定 |
| 文件浏览/预览 | 任务文件夹、最近文件、Markdown/源码预览 | 任务文件解析、文本/文档预览、系统打开/定位 | 已覆盖（预览范围） | 保留 |
| 文件内容搜索/编辑 | `⌘⇧F` 内容搜索、UTF-8 编辑、保存冲突处理 | 只读预览 + 系统编辑器打开 | 部分覆盖 | 若产品要求内置编辑，删除旧端前补；否则记录为“用系统编辑器” |
| 图片输入 | 4 张/5 MiB/合计 8 MiB、裁剪/缩放 | 附件、10 MB 限制、图片预览；无裁剪 | 部分覆盖 | 至少确认新限制可接受；裁剪可作为后续增强 |
| Capabilities/Apps/Tools/Skills | 旧端通过 Web 工作台 | 原生 Apps & tools 页，安装/更新/启停/卸载 | 已覆盖 | 保留 |
| Websites | 旧端通过 Web 工作台 | 原生 Websites 列表、发布/停用/删除 | 已覆盖 | 保留 |
| Automations | 旧端通过 Web 工作台 | 原生列表、Run now、Pause/Resume、删除 | 已覆盖 | 保留 |
| Knowledge | 旧端通过 Web 工作台 | 原生列表、范围/生命周期/搜索、归档/恢复/删除 | 已覆盖 | 保留 |
| 六语言 | Web + Go locale | 桌面 renderer 六语言，`zh-CN` 默认/回退 | 已覆盖 | 保留 |
| 主题/窗口外观 | 沉浸式标题栏、原生控件避让 | 原生标题栏、侧栏、Orca 风格、light/dark/system | 已覆盖 | 保留 |

## 删除旧端的前置条件（删除时的状态）

### P0：删除前必须完成（已全部满足）

1. **本地任务范围**：已拍板为设备级，保留现状，不再需要 per-account core DB + Codex home。
2. **服务器切换语义**：服务器模型代理的切换安全已覆盖（relay 使用中会重启 core，旧回合不能继续使用新账号的服务器模型）。
3. **远程控制**：已拍板 v1 不做，不移植。
4. **系统通知**：本地任务的审批/完成通知与点击定位已覆盖；云端任务通知按产品需要再补。
5. **根脚本/文档/CI 切换**：已删除 `desktop:*` 脚本，入口统一为 `desktop-next:*`；CI 未引用任何 `desktop:*` 脚本，无需改动。带日期的旧方案稿与发布手册保留为历史记录并在文首标注已取代。

### 删除时的已知遗留

`scripts/deployment/deployment.test.mjs` 的 “workspace image installs receive every manifest” 用例要求 api/runner/web 三个 Dockerfile 在 `pnpm install` 前 COPY workspace 内每个 `package.json`。`apps/desktop-next/package.json` 自 `15a80598` 起进入 workspace 后该用例即为红。实测补上 COPY 会让三个服务端镜像的依赖层多装约 0.9 GB（`node_modules` 2.0 GB → 2.9 GB），并引入 electron、codex 原生二进制下载；不补 COPY 时 `pnpm install --frozen-lockfile` 退出码为 0，镜像构建不受影响。是否为服务端镜像引入桌面端依赖，待产品决定。

### P1：正式外部分发前完成

1. 诊断导出基础已覆盖；可选补稳定错误码和无内容性能计数器。
2. 电源保持已覆盖；锁屏/休眠撤销 Computer Use target 仍需补。
3. 云端任务完成通知（如果产品需要）。
4. Developer ID 签名、公证、Gatekeeper、TCC、安装/升级验收。
5. 更新通道与失败恢复；若继续用“检查 + 下载页”，明确不使用静默安装。
6. 固定实例/托管配置，如果企业分发仍在产品范围内。
7. Windows/Intel 按实际首发范围决定。

### P2：可以后续增强（按需重新评估）

1. 文件内容搜索与内置编辑。
2. 图片裁剪/缩放与更细的附件限制。
3. 托盘菜单的 Computer Use 快捷停止。
4. 远程控制之外的其他旧 Web 工作台快捷操作。

## 本次已落地的服务器模型代理

- 新增 `apps/desktop-next/src/main/local-model-relay.ts`：主进程启动仅监听 `127.0.0.1` 的 HTTP relay，使用每进程随机 bearer token；只接受 `POST /v1/responses`，限制 16 MiB，校验 JSON/model，代理 LinkSense `/api/v1/desktop/local-model/grant` 与 `/responses`，支持 SSE 流式转发。
- `LinkSenseAuthClient.requestWithBearer()` 用于代理请求，避免把账号 access token 覆盖成 grant token。
- `resolveCodexModelConfig()` 在 `followServerModel` 开启、存在服务器模型缓存且 relay 可用时，优先注入 `linksense_server` provider；否则继续使用本地 provider 或 Codex 默认 provider。
- relay 模式显式设置 `web_search="disabled"`：LinkSense 本地 relay 只转发 Responses 工具调用，不支持 Codex 原生 provider 托管 web search；不禁用会让每个本地回合都携带 `web_search` 并被 relay 拒绝。
- `CodexHostClient` 在 relay 环境变化时可以安全重启 inventory Codex host，并通过 generation 忽略旧进程的迟到退出，避免登录/退出时出现 “Cannot change Codex host environment while it is running”。
- `index.ts` 在启动 core 前创建 relay，把 URL/token 放进 runtime worker 环境；退出时关闭。
- 测试覆盖：grant/proxy、SSE、错误 token、未登录、非法 model/content-type，以及**真实 Codex 子进程完成一个 `relay-ok` 回合**。

## 验证

已执行：

- `pnpm --filter @linksense/desktop-next typecheck`
- `pnpm --filter @linksense/desktop-next test`：207/207 通过
- `pnpm --filter @linksense/desktop-next build`
- `pnpm --filter @linksense/desktop-next package:dir`：macOS ARM64 `.app` 约 762 MB，`codesign --verify --deep --strict` 通过
- 真实 Codex 子进程回合：`linkSense` relay provider + `server-model` + 合成 Responses SSE，返回 `relay-ok`
- 系统通知单测：六语言文案、前台抑制、审批/完成通知、点击聚焦并打开任务、关闭与替换
- 服务器模型 relay 切换：`relayTransitionRequiresCoreRestart` 单测覆盖“纯本地不重启、进入/退出 relay 均重启”
- 诊断导出单测：固定字段、无 URL/ID/路径/凭据、六语言菜单文案
- 电源生命周期单测：并发任务共用一个 blocker、重复完成不误释放、core 退出统一释放
- 真实隔离实例云任务验收：独立 PostgreSQL 数据库、Redis DB 14、Web `127.0.0.1:15275`、API `:14020`、Runner `:14030`；模型 `codearts-token/deepseek-v4.1-flash-1017`；登录、首轮回复、附件、artifact、重启恢复、Stop、表单、Plan review 共 14 项检查全部通过。
- 真实本地任务 relay：Electron 本地任务返回 `local-relay-1796969930206`；`POST /api/v1/desktop/local-model/responses` 返回 200；`model_usage_records` 记录 `assistant_response / provider / 1`。
- 验收证据：`.data/desktop-accept/electron-20261211060754/acceptance-summary.json`、`cloud-acceptance-result.json` 和 `screenshots/`；隔离数据库、Redis DB 与临时服务已清理。

尚未验证：

- 真实 LinkSense 实例上的隐私保护、敏感数据保护和切换账号后的本地历史隔离。
- 删除旧端后的根脚本/CI/release runbook。
- Windows、Intel Mac、Developer ID、公证、静默更新。

## 关键文件

- `apps/desktop-next/src/main/local-model-relay.ts`
- `apps/desktop-next/src/main/linksense-auth.ts`
- `apps/desktop-next/src/main/model-providers.ts`
- `apps/desktop-next/src/main/index.ts`
- `apps/desktop-next/test/localModelRelay.test.ts`
- `apps/desktop-next/test/localModelRelayCodex.test.ts`
