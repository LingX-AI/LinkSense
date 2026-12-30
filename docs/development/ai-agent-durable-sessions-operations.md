# LinkSense Durable Agent Sessions 运维与安装指南

本指南对应 [五种 Agent 自托管基础设施升级实施方案](./ai-agent-durable-sessions-implementation.md)。目标是在**不依赖 Vercel 账户**、不影响现有两种 AI Provider 配置路径的前提下，为 AI SDK、Codex、Claude Code、Pi 启用自托管 Postgres World 的持久会话编排。DSH 继续使用现有 journal；仅在显式关闭或未配置 World 时 Runner 保持原有 checkpoint 路径。

## 1. 配置边界

**Core 和 Full 的发行版安装默认启用 durable harness（受管 World + 默认 Codex Agent）。** 全新安装、版本升级（`linksense upgrade`）和修复（`linksense repair`）都会在部署系统初始化时自动启用受管 Postgres World，并在应用系统初始化时自动启用默认 durable Agent；无需再手动设置 `WORKFLOW_POSTGRES_MANAGED=true` 后执行 `linksense repair`。

- **全新安装（发行版安装器）**：未配置外部 `WORKFLOW_POSTGRES_URL` 时默认按受管模式生成 `WORKFLOW_POSTGRES_MANAGED=true`、专用数据库密码、`WORKFLOW_POSTGRES_URL` 和 `WORKFLOW_POSTGRES_ENCRYPTION_KEYS` 并写入 `.env`（权限 `0600`），随后在启动 Runner 前自动运行一次性 `world-db-init` 与 `world-init`。首位管理员初始化（`initializeAdmin`）同时写入 `default_ai_harness="codex"` 与 `default_ai_harness_selection_required=false`：初始设置页默认预选 Codex（若 Codex 分包已就绪则直接进入模型配置；若分包尚未下载则先展示已预选 Codex 的确认/下载页，下载完成后自动进入模型配置），仍可返回切换其他 Agent，**模型配置与连通性测试通过前仍不放行任务**（`initial_setup_required=true` 安全门禁保持不变）。
- **版本升级与修复（系统初始化自动启用）**：
  - 部署侧：升级或修复重写 `.env` 时，只要原 `.env` 没有显式设置 `WORKFLOW_POSTGRES_MANAGED=false`、也没有外部 `WORKFLOW_POSTGRES_URL`，安装器就会自动补齐受管 World 密码、连接串与密钥环并写入 `.env`，执行 `world-db-init` 和 `world-init` 完成初始化。原 `.env` 已有受管或外部 World 配置时原样保留，不轮换密码或密钥环。若通过旧版本已安装的 `linksense upgrade` 升级（旧 CLI 执行其自带 `bin/upgrade.sh`，按旧模板重写 `.env` 而不写入 `WORKFLOW_POSTGRES_*`），升级过程安装的新版 `linksense` CLI 会在随后执行 `linksense start` / `linksense restart` 时由 `ensure_default_world_env` 自动补齐上述受管 World 配置（新版 CLI 执行 `upgrade` 时也会在升级脚本结束后立即补齐），运行 `world-db-init`/`world-init` 并通过 `compose up -d` 重建容器使 Runner 获取新的连接串与密钥；已有外部 URL 或显式 `WORKFLOW_POSTGRES_MANAGED=false`（且 URL 为空）的实例保持关闭（opt-out）或外部配置不变。
  - 应用侧：API 启动执行 `SystemService.prepare()` 时，对 `system_initialized=true` 但未保存有效 `default_ai_harness` 的实例（含旧版本遗留的“需要先选择 Agent 才能建任务”状态），在系统设置事务锁内自动持久化 `default_ai_harness="codex"` 与 `default_ai_harness_selection_required=false` 并写入系统审计（`actorId=null`）。因此升级后无需管理员手工到设置页点选即可使用 durable harness。**已经显式选择过其他 Agent（如 `pi`、`claude`）的实例保持原选择不被覆盖**；尚未完成管理员初始化的实例由 `initializeAdmin` 写入上述默认值。
- **显式关闭（opt-out）**：在 `.env` 设置 `WORKFLOW_POSTGRES_MANAGED=false`（不配置 URL 与密钥）即可关闭 World，后续升级与修复会保留该显式关闭配置。关闭后新任务与未绑定 World 的旧会话沿用原有执行路径，Runner `/health/ready` 的 `durable_harness.status` 为 `disabled`；切换为非默认 Agent 时是否使用 World 会话由各 Agent 绑定策略决定。
- **手动运行 Compose**：原始 Compose 文件（`docker-compose.yml`、`compose.common.yml`）保持 `${WORKFLOW_POSTGRES_MANAGED:-false}`，以便在无密钥时仍能显式关闭。按 [`.env.example`](../../.env.example) 启用受管 World 时，需自行提供 `WORKFLOW_POSTGRES_PASSWORD`、使用该密码的 `WORKFLOW_POSTGRES_URL` 和 `WORKFLOW_POSTGRES_ENCRYPTION_KEYS`，并设置 `WORKFLOW_POSTGRES_MANAGED=true`（仅设 `MANAGED=true` 不会生成密钥）；随后执行 `--profile world run --rm world-db-init` 与 `--profile world run --rm world-init`。
- **使用外部 World**：在 `.env` 配置管理员提供的 `WORKFLOW_POSTGRES_URL` 与 `WORKFLOW_POSTGRES_ENCRYPTION_KEYS`（`WORKFLOW_POSTGRES_MANAGED` 设为 `false` 或不设置；未设置 `MANAGED` 时安装器检测到外部 URL 会自动按 `MANAGED=false` 处理）。安装器仅对受管配置生成密码与密钥环，不会改动外部连接串与密钥。

先核对[源码构建与签名发行版的配置差异](../../deploy/development/README.zh-CN.md#源码构建与签名发行版)。

Runner Controller 在以下变量完整提供后启用 `HarnessSupervisor`：

| 变量 | 要求 |
| --- | --- |
| `WORKFLOW_POSTGRES_URL` | 指向**独立的 World 数据库与专用角色**。禁止复用业务 `DATABASE_URL`，禁止 transaction pooling，禁止示例地址。Runner 默认队列并发为 10、连接池上限为 12，请为业务库与监听连接预留额度。 |
| `WORKFLOW_POSTGRES_ENCRYPTION_KEYS` | 官方密钥列表 JSON 数组，每项 `{ "id", "from", "key" }`。`from` 必须是带时区的 ISO-8601 时间，`key` 必须是 base64 编码的 32 字节密钥。至少有一把在启动时已生效的密钥。禁止空值、`null` 回退或每次启动重新生成。 |
| `LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID` | 受控发布元数据提供的执行兼容版本，默认 `linksense-harness-v1`。仅允许字母、数字、下划线和连字符，禁止使用保留值 `postgres` 或在每次启动随机生成。 |

连接串与密钥环必须同时配置。World/API 暂时不可达时，Controller 仍提供原有执行路径和 DSH，在 `/health/ready` 报告 `durable_harness.status=unavailable`。已绑定到 World 的会话会报告不可用并保留绑定。发行版启动会提示初始化失败，Controller 可在数据库恢复后重试。使用源码 Compose 且业务库在外部时，将不含账号密码的业务库地址填入 `LINKSENSE_BUSINESS_POSTGRES_URL`，供初始化任务与 Runner 比较数据库身份。

配置只进入需要它的位置：

- Runner Controller（可信 Supervisor）与一次性 `world-init` 任务；
- 不下发给 API、Worker 容器、用户进程或前端；
- 不要写入 `deploy/runner.env`（该文件只用于 Runner 可选的出站代理设置）；
- 部署日志、错误页、支持包与备份清单中不得输出连接串、密码或密钥内容。

## 2. 创建专用数据库和角色

受管安装会在原有 PostgreSQL 16 实例中创建独立数据库 `linksense_world` 与专用角色 `linksense_world`，由一次性 `world-db-init` 服务幂等执行（修改角色密码、创建数据库并校正 owner）。配置项为：

| 变量 | 受管默认值 |
| --- | --- |
| `WORKFLOW_POSTGRES_MANAGED` | 发行版安装器默认 `true`（显式关闭为 `false`，外部 World 为 `false`；原始 Compose 模板默认 `false`） |
| `WORKFLOW_POSTGRES_PASSWORD` | 初次启用时生成的 64 位十六进制随机密码 |
| `WORKFLOW_POSTGRES_URL` | `postgresql://linksense_world:<password>@postgres:5432/linksense_world` |
| `WORKFLOW_POSTGRES_ENCRYPTION_KEYS` | 初次启用时生成的 32 字节 base64 密钥环 |
| `LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID` | `linksense-harness-v1` |

每个安装/测试环境必须使用自己的数据库、角色、队列消费者与密钥。不要在业务库中仅换 schema 或加 job prefix。

外部 PostgreSQL 由数据库管理员按同样原则预置，并在 `.env` 中设置 `WORKFLOW_POSTGRES_MANAGED=false` 与完整连接串/密钥：**应用运行时角色不得拥有集群管理员权限**，也不要把 `workflow` / `graphile_worker` schema 权限授予业务库角色。数据库迁移和表创建由一次性 `world-init` 任务使用该专用角色完成。

## 3. 初始化 World schema

Runner 镜像提供一次性命令 `node dist/harness/world-init.js`（等价于 `pnpm --filter @linksense/runner world:init`，需先构建）。它通过官方 `@workflow/world-postgres` 的 `migrateDatabase` 幂等执行迁移，不创建或篡改业务表。发行版安装器、升级器、转换器和 `linksense start` 会自动完成受管数据库创建与 schema 初始化；手动 Compose 部署执行：

```sh
# 开发/自托管 Compose（使用项目根目录 .env 中的受管或外部 Workflow 配置）
docker compose build runner
docker compose --profile world run --rm world-db-init
docker compose --profile world run --rm world-init
```

发行版安装目录（Core/Full 相同）：

```sh
cd /opt/linksense
docker compose --env-file .env -f compose.common.yml -f compose.core.yml \
  --profile world run --rm world-db-init
docker compose --env-file .env -f compose.common.yml -f compose.core.yml \
  --profile world run --rm world-init
# Full 版将 compose.core.yml 换为 compose.full.yml
```

启动 Runner 之前先运行上述命令。新实例接流量前，业务 Prisma 迁移仍需通过原有 `migrate` 服务完成。迁移失败时任务以非零退出码结束，日志只输出安全的数据库名、deploymentId 与迁移数量/错误码，不包含连接串或密钥。

## 4. 生成密钥与轮换

使用以下方式生成 32 字节根密钥（不要复用业务库密码或其他服务密钥）：

```sh
openssl rand -base64 32
```

把结果按官方列表格式写入部署 `.env`（示例仅用于说明格式，禁止直接使用示例值）：

```dotenv
WORKFLOW_POSTGRES_URL=postgresql://linksense_world:<password>@postgres:5432/linksense_world
WORKFLOW_POSTGRES_ENCRYPTION_KEYS=[{"id":"world-2026-12","from":"2026-12-21T00:00:00+08:00","key":"<openssl rand -base64 32>"}]
LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=linksense-harness-v1
```

轮换步骤：

1. 先让**所有**会读取或写入 World 的进程（当前为 Runner Controller 与 `world-init`）加载包含新旧密钥的完整列表；
2. 确认旧密钥仍可读回历史数据、新密钥已生效；
3. 等待新密钥 `from` 时间生效并完成新写入；
4. 在确认没有旧数据依赖后再移除旧密钥。不要先删旧密钥，否则历史 run 将无法解密。

密钥与数据库备份分开保管并保持同一恢复版本；还原后首次启动前先隔离模型与工具出口，避免从旧备份自动重放外部副作用。

## 5. 启动、部署与恢复顺序

本次升级使用 `user-project-runtime-v34`，历史格式仍为 2。先按[分包发布流程](../../.github/RELEASING.md#通过-github-actions-发布-agent-分包)发布并同步签名分包 `0.4.2`，再验证产品镜像。DSH 的连续文字合并位于分包内，单独更新 Runner 无法修复旧包在高频输出时的队列溢出。Controller 在挂载前将未通过校验的缓存移至 `.agent-runtime/packages/.rejected-*`，保留原文件。恢复下载源后重新准备对应 Agent。内置 AI SDK 可单独使用。

v34 的普通回合和目标回合由 API 解析授权，Worker 校验已发布的快照。五种 Agent 都通过 Core MCP 的 `list_capabilities`、`read_capability_skill` 和 `call_capability_tool` 发现和调用当前可用的资源。无需逐个勾选。手选插件会提高目录优先级，手选独立 Skill 会随本轮提供指引。Worker 优先连接手选插件，MCP 发现阶段最多等待 10 秒，超时的服务在本轮显示为不可用。Plan 只保留选中 Skill 的指引。应用只加载绑定的资源，未隔离的历史应用工作区不会获得个人目录。

升级验收时，保留 v33 已安装的资源，在旧会话中发起新回合，分别核对 `conversation.capability.attached` 的优先标记、可用状态和首次成功使用后的 `conversation.capability.used`。个人 MCP 可用性以 Worker 的 `availableMcpServerIds` 为准。发现工具也会使用凭据，核对实际调用时应按回合查找 Worker 的 `harness capability invoked` 日志。该日志只记录回合 ID、资源类型和资源 ID，可以区分读取 Skill、调用插件工具和调用个人 MCP。不要记录上游地址、参数、凭据或工具返回值。

使用相对路径的个人 stdio 命令从任务工作区启动，应用绑定的 stdio 命令使用隔离的运行环境。

恢复运行中的回合时重新校验授权和工具清单。升级前已启动的回合不会中途获得新工具。已发布应用校验安装版本锁定的包，作者更新个人安装不会替换该副本。确认撤权或工具清单发生实质变化时，原回合按失败结算，不会重发用户输入。临时租约冲突仍由 Controller 在后续扫描时重新检查。

本次展示调整在现有会话事件中记录思考、过程说明和计划，无需新增数据库表。部署时同步更新 Web、API 和 Runner，避免旧版 API 拒收新事件。DSH 还依赖新版分包按原始顺序发送思考和正文。历史回合仅能展示原先保存的内容。验收时核对同一回合运行中、完成后和刷新后的顺序，确认工具详情可以独立展开，过程说明不会重复出现在最终答复中。

1. 记录同一恢复点：业务库、World 库、持久卷、密钥版本、镜像摘要。
2. 部署前运行现有维护检查，区分意外退出、正常摘流与部署中断；已由 `deployment-task-stop` 结算的回合禁止重新驱动。
3. 按安装器流程完成业务 Prisma 迁移。启用 World 时运行 `world-init`，受管库需先运行 `world-db-init`。使用配套的 v34 Controller、Worker 和 API，等 Runner 与 API 均就绪后再接流量。核对 Runner 的 `/health/ready` 中 `durable_harness.status` 为 `ready`（未启用时为 `disabled`）。即使关闭 World，Controller 仍需访问新版 API 的会话路由，旧 Worker 也无法通过握手。
4. 升级到默认启用 World 的版本后，已经用 V2 checkpoint 执行过的会话继续沿用原 checkpoint，新会话才可创建 World 绑定。部署前验证旧 World 绑定仍可读回；旧 run 与新版本不兼容时，保留旧执行版本直至安全收尾，或暂停切换。保持受控的 `LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID`。
5. 停机时先停止接新任务，再关闭 Supervisor 与 Worker 通道；应用托管关闭宽限期必须小于容器退出期限。不要让旧进程与新进程同时持有同一会话的授权。
   - Controller 使用 `HarnessSessionBinding` 的 owner lease 与递增 fencing epoch 防止双写；启动扫描 `taskControl/durable-launch.json` 恢复被强杀进程遗留的 `submitting` / `submitted` / `active` 回合。lease 有效期内其他 Controller 不会抢占；不要手动编辑或删除该恢复记录，否则可能丢失尚未结算回合并触发失败结算。
   - Worker 的 durable prepare、release 与 Core MCP 请求都携带 binding owner/epoch；同一回合重复 prepare 必须保持请求指纹一致，旧 owner/epoch 的写请求会被拒绝（release 返回 `fenced`，MCP 返回 403），且带 `gatewayLeaseId` 的旧清理不会释放新 owner 的租约或运行时。
   - 恢复时从 launch record 或 World 绑定读取 `submissionId`，有提交凭证才调用 durable `drive()`。若仍处于 `submitting` 且缺少凭证，将 start operation 标为 `uncertain`（`RUNNER_TURN_START_RESULT_UNCERTAIN`），既不调用 `drive()`，也不重发 prompt。
   - Worker 恢复时重新取得模型凭据，并核对记录的隐私遮蔽策略版本。缺少原策略或无法按原版本恢复时，停止自动接管。
   - 曾运行本 PR 早期版本的环境须先让带工作区外附件的在途回合在原版本完成。恢复时，Controller 会将授权路径摘要与绑定对照，Worker 会重新检查文件。缺少摘要或摘要不匹配时，带工作区外附件的回合会失败。未启用过 World 的旧 checkpoint 不受此项检查影响。
   - 投影事件携带 `bindingLeaseEpoch`。API 对待投影和进行中回合的旧 epoch 事件返回 `STALE_BINDING_EPOCH`，让事件留在 outbox 中。接管的 Controller 更新 epoch 后使用相同的 delivery ID 重送。已结束回合的旧 epoch 事件按过期分支确认丢弃。
6. 灾难恢复时**同时**还原业务库、World 库与工作区卷，并验证密钥版本一致。还原后先隔离出口、核对未结算绑定，再恢复模型和工具访问。
7. 删除或撤权时先阻断授权和后台接管；未经确认不要开启破坏性自动清理，也不要通过删除数据、改写已发布迁移或强制切换运行时来“修复”问题。

### 发行版升级和转换的备份

升级或转换在停止 API、Runner 和其 Worker 后，将业务库与已配置的 World 库写入同一备份卷的 `postgres/`。两个归档共享时间戳，业务库为 `linksense-preupgrade-…-<时间戳>.dump`，World 库为 `linksense-preupgrade-…-<时间戳>-world.dump`。续跑操作先校验两个归档的 SHA-256 和完整可读性。备份失败会阻断迁移。

外部 World 需要业务 PostgreSQL 容器能够连通且专用角色能读取 World 库。该容器的 `pg_dump` 必须支持外部服务器的 PostgreSQL 主版本。连接串支持常规 TCP 认证与 TLS 选项，遇到客户端无法映射的选项时会在停服务前阻断升级。使用自定义证书时，客户端容器要能读取配置的证书路径。[PostgreSQL pg_dump 版本要求](https://www.postgresql.org/docs/16/app-pgdump.html)

恢复时从同一时间戳选取两份归档，使用 `pg_restore --exit-on-error --single-transaction --no-owner --no-privileges` 分别加载到隔离的空业务库和空 World 库，后者使用专用角色。一起恢复该时间点的工作区卷、单独保管的 World 密钥环和对应镜像。接流量前确认旧绑定与历史 World 数据可读。数据库归档不包含密钥环。

## 6. 安全与可观测性

- 保持默认进程内 World handler；**不要**公开 `/.well-known/harness-agent/v1/flow`、通用 Workflow 控制路由或 World 数据库端口到公网。`AI_SDK_DURABLE_HARNESS_AGENT_QUEUE_DELIVERY` 保持未设置或 `handler`，不要设为 `route` / `both`。Controller 仅通过既有鉴权的内部接口与 API 交互，Worker 不连接业务库或 World 库。
- 模型请求继续经过既有 Model Gateway 与租约授权；Desktop 本地共享 Provider 与登录 LinkSense Server 后的 Provider 两条路径保持独立，World 只是服务端持久会话后端，不读取、上传或覆盖本地 Provider 配置。
- 使用现有 Pino 日志、Runner health、usage 与 outbox 统计。`/health/ready` 增加 `durable_harness` 状态（`disabled` / `ready` / `unavailable`；就绪时附带 `deploymentId` 与稳定 `agentIds`），不包含每用户、会话或 run 的标签。
- 默认不采集提示词、模型输出、工具参数、文件路径或密钥。需要跨服务排障时再按方案评估独立自托管 OpenTelemetry Collector。

### 区分持久会话和运行中回合

AI SDK、Codex、Claude Code 和 Pi 的 World 会话可跨回合复用同一个 `run_id`。一轮正常结束后，业务库的 `conversation_turns.status` 为 `completed`，对应的 `harness_session_bindings.phase` 回到 `idle`。Supervisor 空闲回收时释放凭据、通道和租约，World 库的 `workflow.workflow_runs.status` 可以保持 `running`，供下一轮续聊。DeepSeek Harness（DSH）继续使用自身的 journal。

排查并发占用时，在 `/api/v1/admin/health` 对照 `redis_running_turn_count`（已占用的执行槽）和 `runner_running_turn_count`（Runner 报告的运行回合），再核对业务回合与会话绑定。World 中的 `harness-agent-log` 步骤用于记录会话日志，不能按 `pending` 步骤数推算待执行任务数。

监测长期开放会话的存储增长。制定保留策略前，先验证会话结束、备份恢复和历史续聊流程。不要仅凭 `running` 状态强制结束或删除 run。

### 输出耗尽和手动续接

在渠道模型设置中可以填写「单次最大输出 Token 数」。渠道和模型目录都有上限时取较小值，网关再按本次输入、工具定义和已有上下文估算剩余空间。估算值会因分词器和多模态输入而与上游计数不同。未找到可靠的输出上限时，Pi 和 DSH 由上游决定默认输出长度。自定义模型别名无法匹配目录时，建议按渠道公布的能力填写。不要把上下文窗口、自动压缩阈值或推理强度当成输出上限。

排查时查看同一回合最后一条状态事件及其 `finish_reason`。单次模型请求截断后，若引擎在同一回合内自行补全，任务仍可成功。用户主动中断时保留中断状态。

- `AI_HARNESS_OUTPUT_LIMIT` 表示生成达到上限。业务状态为 `failed`，页面显示「未完成」。普通回答保留已生成的正文。截断的计划和目标控制信息不触发审批或自动推进。
- `AI_HARNESS_NO_OUTPUT` 表示正常停下但没有有效回答。普通任务如已登记本轮可下载的产物，API 会按成功结算。
- 最新回合的 `can_continue` 为真且允许发送时，可点击「继续生成」。这会在原会话发起一次新的用户请求，可能产生新的模型用量。目标任务沿用目标恢复入口并遵守原预算。
- DSH 需要原生日志刷盘确认和对应回合的终态记录才能提升检查点。World 会话则可在输出耗尽后回到 `idle`。请勿删除工作目录或重新投递原始请求。

升级时请将 shared、API、Runner、Web 与 Agent 运行包按同一版本发布，先让在途回合结束。新字段均为可选的业务配置或事件字段，无需迁移业务表。旧记录缺少真实结束原因时，不从历史字数推测截断，也不补造续接凭据。

## 7. 验证命令

本机或 CI 至少应执行：

```sh
pnpm db:validate
pnpm typecheck
pnpm lint
pnpm --filter @linksense/ai-adapter test
pnpm --filter @linksense/runner exec vitest run \
  test/harness-world-init.test.ts \
  test/harness-world-config.test.ts \
  test/harness-supervisor.test.ts \
  test/harness-supervisor-harnesses.test.ts \
  test/harness-binding-client.test.ts \
  test/harness-sandbox-channel.test.ts \
  test/durable-projection.test.ts \
  test/durable-turn-controller.test.ts \
  test/durable-worker-routes.test.ts
```

需要真实 PostgreSQL 的 World 集成与故障恢复验证见实施方案第 02、09 节与验证记录 [ai-agent-durable-sessions-validation.md](./ai-agent-durable-sessions-validation.md)。Docker 隔离、真实 CLI 故障矩阵、Desktop 双 Provider、安装升级和性能对照必须在对应环境执行后才能标记为通过。
