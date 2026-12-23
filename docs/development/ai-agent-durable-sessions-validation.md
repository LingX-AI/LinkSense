# LinkSense 五种 Agent 自托管基础设施升级 · 实施验证记录

基线：`origin/main` `06c4c377`；工作区：`main-20261221`（分支 `main`）；日期：2026-12-21。
本记录只陈述本机实际执行结果；“未执行”项列出缺失环境或前置条件。

## T0–T6

| 工单 | 状态 | 证据 |
| --- | --- | --- |
| T0 基线 | 通过 | 原基线 22 文件 1,011 项（日志 `/tmp/t0-cmd*.log`） |
| T1 依赖与补丁 | 通过 | 4 个 V2 适配器与核心统一到 2.0.9；`pnpm install --frozen-lockfile --offline` 通过；补丁已更新并通过 typecheck/build |
| T2 Postgres World 独立验证 | 通过 | 独立脚本 10 场景通过（`/tmp/t2-run11.log`）；CI 新增 `world_postgres` job |
| T3 会话绑定与恢复授权 | 通过 | Prisma 校验/生成通过；绑定、路由及迁移测试通过；API 全量测试 390 文件 5,690 项通过 |
| T4 长驻 Supervisor + Worker 通道 | 通过（真实集成） | 真实 Postgres World + ModelGateway + Worker WS 通道 + Worker-local MCP 集成通过（`[t4-supervisor] PASSED`） |
| T5 事件投影与恢复幂等 | 通过 | 投影/outbox/sink 单测及真实集成通过（唯一 completed message、唯一终态、工具/用量幂等、delta 拼接一致） |
| T6 Codex / Claude / Pi + DSH | 通过（适配与单测 + DSH 真实 smoke） | ai-adapter 7 文件 48 项通过；runner 多 harness 分派 2 项通过；DSH bootstrap 安装与原生 smoke 通过；Codex/Claude/Pi 经真实 Postgres World 的完整 CLI 进程故障矩阵尚未执行 |

T6 实现要点：
- `createDurableCodexAgent` / `createDurableClaudeAgent` / `createDurablePiAgent` 使用固定 Agent 定义（`linksense-codex-v1` / `linksense-claude-v1` / `linksense-pi-v1`），从持久化 `sessionId` 逐轮解析网关租约、模型、MCP、附件策略、Plan 权限与沙箱。
- 官方适配器最小补丁：Claude 支持按会话解析 env（每会话独立 `CLAUDE_CONFIG_DIR`）；Codex 支持按会话解析 `codexConfig`；Pi 支持按会话解析 `providers`（每轮构造 Provider，隔离 A/B 网关、token、模型与上下文窗口）；HarnessAgent 支持 `prepareCall` 动态 `builtinToolApprovalPolicy`，用于 Plan 只读与附件只读围栏。
- DSH 继续走现有 journal 与非 World 路径，原生 bootstrap 安装和 DSH runtime smoke 实测通过。

## T7

| 检查/场景 | 状态 | 结果说明 |
| --- | --- | --- |
| `pnpm install --frozen-lockfile --offline` | 通过 | 依赖与补丁锁定一致 |
| `pnpm db:validate` / `pnpm db:generate` | 通过 | Prisma schema 合法，Client 生成成功 |
| `pnpm typecheck` | 通过 | 全部 workspace 包通过 |
| `pnpm lint`（逐包） | 通过 | runner/api/ai-adapter 等通过；web 仅既有 2 条 React Compiler warning，无 error |
| `pnpm build` | 通过 | 全部应用/包构建成功 |
| `packages/shared` 全量测试 | 通过 | 95 文件 995 项 |
| `packages/ai-adapter` 全量测试 | 通过 | 7 文件 48 项（含既有 Claude/Pi/AI SDK/Codex 测试与新增 durable 测试） |
| `apps/api` 全量测试 | 通过 | 390 文件 5,690 项 |
| `apps/runner` 全量测试 | 部分通过 | 108/109 文件通过，1,791 项通过，1 项因本机 `linksense-pnpm cannot find an executable pnpm command` 失败（`runtime-isolation.test.ts`，非本次改动） |
| T4/T5 真实集成复跑 | 通过 | 真实 Postgres + Worker + 网关 + MCP，退出码 0 |
| DSH 原生 smoke | 通过 | bootstrap 安装与原生测试全部通过 |
| T7 World 一次性初始化命令 | 通过 | `apps/runner/src/harness/world-init.ts` + `pnpm --filter @linksense/runner world:init`；本机隔离 PostgreSQL 连续执行两次，首次应用 39 个迁移、第二次 0 个；日志不含连接串/密钥（`/tmp/t7-world-init-cli.log`） |
| T7 World 配置与部署接线 | 通过（代码/静态） | 拒绝同主机同库不同角色、transaction pooling、部分配置；Compose 增加 `world-init` 服务与可选环境变量；发行版环境解析器允许三个 World 变量；验证 7 项 runner 单测、53 项 controller 测试、2 项新增部署静态测试、针对性发行版解析测试通过，Compose YAML 语法有效 |
| T7 运维与安装说明 | 通过（代码/文档） | 新增 `docs/development/ai-agent-durable-sessions-operations.md`：专用库/角色、`world-init`、密钥轮换、部署恢复顺序、安全边界与可观测性 |
| Docker 部署/隔离/Worker 镜像测试 | 未执行 | 本机无 Docker，`scripts/*.test.mjs` 多项依赖 Docker/Buildx；`world-init` 镜像构建与运行、Docker Worker 隔离需在专用 Docker 环境验证 |
| 性能对照 | 未执行 | 缺少旧版镜像、同组假上游基准环境与受授权真实模型 |
| Core/Full 安装升级与旧 checkpoint | 未执行 | 需专用空 Docker daemon 与安装生命周期环境。当前安装器只兼容用户预置的 World 配置（解析/Compose 传递/初始化命令），尚未自动创建 World 库角色与密钥，也未扩展备份/恢复流程以同时覆盖 World 库；正式安装升级验收前仍需补齐并实测 |
| Web E2E 与 Desktop G02 | 未执行 | 未启动完整 Web/E2E 依赖；无 Desktop 客户端联调环境 |
| 五种 Agent + 两种 Provider 的完整产品 Web/API 路径 | 未执行 | 当前交付为适配层 + opt-in Supervisor/绑定接口；现有 `/conversations/*` 产品调度尚未切到 durable Supervisor，Desktop 本地/Server Provider 路径需端到端联调 |


## Dev Host 全功能验证（2026-12-21）

启动方式：将主仓库的 `.env` 与 `.env.host` 复制到 worktree 后执行 `pnpm dev:host`（日志 `/tmp/linksense-dev-host.log`）。运行地址：API `http://127.0.0.1:4000`、Runner `http://127.0.0.1:4010`、Web `http://127.0.0.1:5273`。

| 检查/场景 | 状态 | 结果说明 |
| --- | --- | --- |
| 启动阻断修复 | 通过 | Controller `/health/ready` 新增 `durable_harness` 字段后，API `RunnerClient` 的 strict schema 抛 `ZodError`；已在 `apps/api/src/adapters/runner.ts` 增加可选 schema，`runner-adapter` 65 项测试通过，dev host 正常启动 |
| 健康与初始化状态 | 通过 | `/api/v1/system/health/ready` 200、`/api/v1/system/bootstrap` 200（`initialized: true`），Web 首页 200 |
| 五种 Agent 真实对话 | 通过（非 durable 路径） | 使用本地已配置的真实模型与 CLI 依次实测 Codex、AI SDK、Claude Code、Pi、DeepSeek Harness；新会话均完成并返回“正常”；切换后已恢复默认 `codex` |
| 认证与系统基础 | 通过 | 经 Web 同源代理验证登录、刷新 cookie、`/me`、登出；健康/引导/产品/并发设置读取与无副作用回写；管理员用户/用户组读取、创建、修改、删除；个人个性化读取/保存/记忆重置 |
| 会话与事件 | 通过 | 创建会话、改名/置顶、模型偏好读写、发送消息、相同幂等键重试返回同一 `turn_id`、真实流式回复、事件历史、SSE 连接、归档/取消归档、来源/待处理请求/子代理查询、目标创建/查询/更新/恢复/删除、压缩与中断、fork/regenerate 的受支持/不支持响应校验；会话清理完成 |
| 文件附件 | 通过 | 上传文本附件、读取内容、会话详情可见、`artifacts` 与 `referenceable-files` 列出、删除附件 |
| 应用与工具 | 通过 | Skill 导入预览/确认、读取 Skill 内容与编辑信息、打包 ZIP 下载、启用/禁用偏好、托管列表、删除；MCP 服务器创建/查询/修改/测试接口/列表/删除；凭据创建/读取（未泄漏明文）/修改/列表/删除与绑定接口基础校验 |
| 自动化 | 通过 | 创建、查询、暂停/启用、立即运行（202）、列表、删除（测试产生的会话随后清理） |
| 反馈、组织记忆与隐私 | 通过 | 反馈提交、列表、管理员回复/详情/删除；组织记忆临时开启后验证提案、待审列表、拒绝、删除，并恢复关闭；隐私脱敏设置读取、预览与回写；审计/用量列表与审计 CSV 导出 |
| Web UI 冒烟 | 通过 | Playwright（本机 Chromium）验证登录、`/conversations/new`、自动化、应用与工具、归档、个人设置各页、管理员用户/模型/健康/设置/审计/反馈页；页面无异常边界与 `pageerror`；在 UI 新任务中发送消息并收到“正常”回复；仅出现 core 版关闭资料库导致的预期 404 请求 |
| 测试数据清理 | 通过 | 临时测试管理员账号、会话、项目、用户组、Skill、MCP、凭据、自动化、反馈、组织记忆提案及用户数据目录均已清理 |

说明：
- 以上 dev host 使用现有 `/conversations/*` 产品调度路径（`.env.host` 未配置 World 变量，durable Supervisor 处于 disabled），用于确认本次升级对现有功能与两种 Provider 逻辑无回归；不代表已启用生产 durable 路径。
- Knowledge Bases 在当前 `LINKSENSE_EDITION=core` 下关闭（接口 404、设置页提示关闭），未进行端到端资料库测试；外部连接器（飞书、微信、Bot Channel）未配置账号，仅验证接口可正常返回空/未配置状态。
- Docker 部署隔离、Core/Full 安装升级、性能基准、Desktop 客户端与 Codex/Claude/Pi 的真实 Postgres World 进程故障矩阵仍需在对应环境补测，不能由本次 dev host 验证替代。

## 结论

T0–T6 的代码、单测、真实 Postgres World 集成（AI SDK）与 DSH 原生 smoke 已通过。
T7 在本机完成了 World 初始化命令、配置校验加固、Controller 健康状态与 Supervisor 失败隔离、Compose/环境配置接线、发行版环境解析兼容、CI World job 扩展、部署静态回归测试与运维/安装指南；静态/构建/相关单测及本机 PostgreSQL 初始化通过。Docker 隔离、性能对照、Core/Full 安装升级（含 World 自动建库、密钥生成与联合备份恢复）、Web E2E、Desktop G02 与 `/conversations/*` durable 产品路径接线因缺少对应环境或尚未接线，未通过/未执行，不能宣称完整发布验收完成。


运维与安装步骤见 [ai-agent-durable-sessions-operations.md](./ai-agent-durable-sessions-operations.md)。

## PR #194 收尾验证（2026-12-22 至 2026-12-23）

在 `feat-self-hosted-durable-harness`（PR #194）上完成默认启用 durable harness 改造、Docker Worker 网关可达性修复，并在本机 dev host 与 devops server 的隔离 Core / Full 两套部署上完成白盒与黑盒冒烟。

### 本机 dev host

| 检查/场景 | 状态 | 结果说明 |
| --- | --- | --- |
| 现有产品路径 + 最新 local-process Worker 路径 | 通过 | API `http://127.0.0.1:4000`、Runner `http://127.0.0.1:4010`、Web `http://127.0.0.1:5273` 均健康；默认 durable harness 启用后，经现有 `/conversations/*` 产品入口使用真实模型依次跑通 AI SDK、Codex、Claude Code、Pi、DeepSeek Harness，全部完成并返回预期文本 |
| Web UI 黑盒 | 通过 | Playwright 登录、新建任务、发送消息并收到回复；刷新会话页面后消息仍在，SSE 长连接不阻塞刷新 |

### devops server 隔离部署

部署使用独立 Compose project、端口、卷、数据目录、Postgres World 数据库与 deployment ID，不修改原有 `/opt/linksense` 与旧 dev 栈。

| 版本 | 白盒检查 | 黑盒端到端 |
| --- | --- | --- |
| Core | API `/api/v1/system/health/ready` 200；Runner `/health/ready` 返回 `durable_harness.status=ready` 与四个 durable agent；`world-init` 应用 39 个迁移；Postgres World 作为长驻 workflow 运行 | 初始化管理员、配置 mock `openai_compatible` Provider 并完成初始设置；AI SDK、Codex、Claude Code、Pi（Postgres World）与 DSH（现有 journal）全部完成；Codex/Claude/Pi 在 Controller 重启后的同一会话续聊均完成，无重复提交/执行/计费 |
| Full | Core 全部健康项；MinIO bucket/用户初始化、Elasticsearch 集群 `green` 且初始化角色用户、Docling API `ready`、RQ worker 监听 `convert`、隔离 tokenizer 卷挂载；知识库能力检查返回 `object_storage=available`、`document_parsing=available`、`search_and_indexing=available`（仅未配置 embedding model） | core 使用的管理员初始化与五种 Agent 全部完成；知识库 API 列表/配置/能力检查 200；Web UI（经 SSH 隧道）登录、新建会话、发送消息、收到回复并在刷新后保持消息 |

验证使用本机 mock 模型上游，未验证真实外部模型调用路径；Full 使用服务器已缓存的 release 组件镜像与隔离卷验证，未修改生产栈。

### 本轮发现并修复的问题

- **Docker Worker 访问 Controller 网关代理不可达**：`createHarnessGatewayProxy` 原只监听 `127.0.0.1`，Worker 容器内的 Codex/Claude/Pi CLI 无法访问。现在按 `LINKSENSE_WORKER_PROVIDER` / `LINKSENSE_CONTROLLER_INTERNAL_URL` 在 Controller 可达地址监听并返回 Worker 可达 URL（本地进程仍用 loopback），并增加每个代理随机会话 capability 路径校验。
- **代理路径与原请求变换匹配不一致**：新增 capability 前缀后，`applyGatewayRequestTransformations` 同时匹配原始请求 URL 与剥离 capability 后的转发 URL，保证 Codex/Claude 的占位凭据替换仍生效。
- **Claude Code `ANTHROPIC_BASE_URL` 丢失 capability 前缀**：改为保留 capability 前缀并去掉末尾 `/v1`，适配 Claude Code 自身追加 `/v1/messages` 的行为，同时保留 `?beta=true` 查询串。
- **Claude CLI 在非 release 镜像布局中的路径解析**：`@ai-sdk/harness-claude-code` 补丁支持 `LINKSENSE_CLAUDE_BIN` 覆盖；Docker Compose Runner 显式设置 `/opt/linksense/agents/claude/claude`（release Controller/Worker 镜像均包含该路径），本机 dev host 未设置时回退原有解析。
- **Postgres World 队列并发过低**：`queueConcurrency` 从硬编码 1 改为 `WORKFLOW_POSTGRES_WORKER_CONCURRENCY`（默认 10，范围 1–50），并同步提高 `maxPoolSize`，避免 Graphile Worker 连接池低于并发数的警告。
- **部署接线缺口**：根 `docker-compose.yml` 为 API 显式传入 `LINKSENSE_EDITION`，避免非 core 部署启动校验缺失；dev compose 增加 `world-init` 覆盖以支持源码镜像下的 World 迁移初始化。
- **此前已完成并保留的 durable 修复**：owner-scoped Worker 通道密钥校验、同一 Controller 会话续聊 lease epoch 轮换与 stale revoke fencing、Codex durable 占位凭据替换、Claude `?beta=true` 查询串保留，以及 durable 失败/通道鉴权/模型网关诊断日志。
- **默认启用升级**：安装器与 Host/CLI 脚本在升级后自动准备 World 库角色/密钥与 `world-init`，默认启用 durable harness；Compose 与 `.env.example` 的 World 配置及部署回归测试同步更新。

### 回归检查

- `pnpm --filter @linksense/runner exec vitest run test/harness-sandbox-channel.test.ts test/harness-world-config.test.ts test/harness-supervisor-harnesses.test.ts`：9 项通过（含新增 capability 路径、404 防护与公开主机配置断言）。
- `pnpm --filter @linksense/runner exec tsc --noEmit`：通过。
- `pnpm --filter @linksense/api exec vitest run test/harness-session-bindings.test.ts`：通过（lease epoch / stale revoke）。
- `pnpm --filter @linksense/ai-adapter exec vitest run tests/claude-session.test.ts`：通过。
- `node --test scripts/durable-world-deployment.test.mjs` 与 `sh -n deploy/release/*.sh`：通过。
- `pnpm typecheck`：全量通过。
