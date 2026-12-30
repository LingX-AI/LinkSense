# LinkSense 五种 Agent 自托管实施手册

**目标**　一次用户提交产生一个业务回合。Runner 意外退出后，四个官方 V2 Agent 能在已验证的安全边界内继续同一会话，用户无需重复提交。DeepSeek Harness（DSH）继续从已确认的 journal 续聊。部署方能独立控制数据库、工作区、队列、密钥和模型出口。

**状态**　待实施。基线为 2026-12-21 的 `main`，提交 `06c4c377505b8440e7702f62c214745bfe01234c`。本文将已验证的现状、推荐改动和待实测的条件分开。技术选型依据见[基础设施调研](../research/ai-agent-infrastructure-vercel-and-provider-research-2026-12-21.md)。

**第一张工单**　从 [01 基线](#01-开工与基线) 开始，先做 [02 独立验证](#02-先验证官方组合)。第一份交付证据是一条 AI SDK 会话跨两个真实进程、两次用户输入、同一个 `runId` 的记录。再用进程强杀验证同一未完成回合。未通过前不改默认路由、业务表、安装器或其他三个 V2 适配器。

| 顺序 | 交付结果 | 通过后才能做什么 |
| --- | --- | --- |
| 01–02 | 固定基线、验证 SDK 组合、隔离的 Postgres 实验 | 判断 World 是否解决当前恢复缺口 |
| 03–04 | 可信 Supervisor、会话绑定、Worker 与 Gateway 隔离 | 接入一条真实 Docker 上的 AI SDK 会话 |
| 05–06 | 可靠提交、取消、重连、投影与模型授权 | 扩展至 Codex、Claude Code、Pi |
| 07–08 | 五种 Agent 与历史数据验证、安装与运维 | 在独立的 Core 环境启动候选版本 |
| 09–10 | 故障注入、容量对照、交付记录 | 决定是否允许新会话默认使用 World |

## 01 开工与基线

### 01.1 在主仓库复现当前结果

从 LinkSense 主仓库根目录运行。首段在分支不符时返回非零退出码，此时停止后续步骤。若提交号有变化，先复核下表的源码入口与已合入改动，不重置本地分支。记录未提交文件，不覆盖现有改动。

```sh
(
  set -eu
  git status --short --branch
  test "$(git branch --show-current)" = main
  git rev-parse HEAD
  git diff --stat
  git diff --cached --stat
  git diff --stat 06c4c377..HEAD -- apps/runner apps/api packages/ai-adapter packages/shared prisma deploy
)
```

以下命令使用 zsh。每个新终端先选好 Node。开发基线为 Node 24.22.3 以上的 24.x 和仓库指定的 pnpm。干净检出按 [CI](../../.github/workflows/ci.yml) 配置隔离开发环境后执行准备命令。已有相符的依赖、Prisma Client 和工作区构建物时可直接运行定向测试。

```sh
eval "$(fnm env --shell zsh)"
fnm use 24
command -v node
node --version
pnpm --version
```

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm --filter '@linksense/ai-adapter...' build
```

以下六条为当前存在且实际运行过的基线命令。保留每条退出码和测试摘要。批量运行时在第一处失败停止。

```sh
pnpm --filter @linksense/ai-adapter test tests/registry.test.ts tests/ai-sdk-session.test.ts
pnpm --filter @linksense/runner test test/harness-runtime.test.ts test/event-outbox.test.ts test/model-gateway-privacy-masking.test.ts
pnpm --filter @linksense/api test test/events-harness-reply.test.ts test/task-recovery-scheduler.test.ts test/system.ai-harness-settings.test.ts
pnpm --filter @linksense/ai-adapter test tests/codex-session.test.ts tests/claude-session.test.ts tests/pi-session.test.ts tests/workspace-sandbox.test.ts
pnpm --filter @linksense/runner test test/controller-startup.test.ts test/execution-startup.test.ts test/controller-worker-contract.test.ts test/turn-start-contract.test.ts test/child-process-isolation.test.ts
pnpm --filter @linksense/api test test/events.service.test.ts test/conversations.service.test.ts test/usage-analytics.service.test.ts test/deployment-task-stop.test.ts test/deployment-task-settlement.test.ts
```

本次准备手册时用 Node 24.24.0、pnpm 12.25.1 和已有依赖运行了上面六条测试命令。依次通过 13、125、49、28、28、768 项，共 22 个文件、1,011 项。包含本机回环假上游、真实适配器路径和协议夹具。未在本次执行安装、构建、World 实验、DSH 原生 smoke 或线上推理。后续以同一提交的干净构建和隔离集成测试为交付证据。

### 01.2 修改前确认行为

| 代码入口 | 已验证的现状 | 改动时保留的约束 |
| --- | --- | --- |
| [Runner 入口](../../apps/runner/src/index.ts)、[执行路径](../../apps/runner/src/harness/runtime.ts)、[子进程](../../apps/runner/src/harness/child.ts) | Controller 分配 Worker。执行侧建立本机 Gateway，按回合创建临时目录和降权子进程，退出时释放 lease、清理目录 | 不把数据库连接或全局密钥传给任务。恢复不得依赖原 PID、临时目录或原端口 |
| [V2 会话](../../packages/ai-adapter/src/harness-v2-session.ts)、[历史文件](../../packages/ai-adapter/src/session-history.ts)、[回执](../../apps/runner/src/harness/checkpoint.ts) | 当前靠 `resumeFrom` 和 `exportCheckpoint({ session, evict: true })` 续聊。暂存文件在确认上一轮成功后才可使用 | World 走独立分支。旧文件、Codex 和 Claude 的原生记录、DSH journal 保持可用 |
| [启动操作](../../apps/runner/src/start-operation.ts)、[会话服务](../../apps/api/src/modules/conversations/service.ts) | 已有 start intent、操作指纹、待发消息幂等机制和中断标记 | 同一 `projectionTurnId` 不允许第二次首发。保留现有输入冲突和排队顺序 |
| [事件投递](../../apps/runner/src/workspace/event-outbox.ts)、[API 投影](../../apps/api/src/modules/events/service.ts)、[用量](../../apps/api/src/modules/usage/service.ts) | outbox 重新追加会分配新的 `deliveryId`。API 按已有 ID 去重，用量另按 `requestId` 去重 | 重投已存事件与从 World 重新读流分别验证，避免重复文字、账单、终态和 Goal 下一轮 |
| [恢复调度](../../apps/api/src/modules/events/recovery-scheduler.ts)、[部署停机](../../apps/api/src/operations/deployment-task-stop.ts) | 活动表丢失时 Runner 可能补失败或返回 `lost`。API 对确定丢失的回合结算。部署有专门的中断与结算流程 | 先查持久状态再判定丢失。已明确中断、删除或 `DEPLOYMENT_STOPPED` 的回合禁止恢复 |

增补基线样本。用两个不同 owner，覆盖普通会话、服务会话、已有项目和多文件附件。为每种 Agent 保留一次普通多轮、一次带工具的回合以及一次中断的脱敏结果。保存测试数据、镜像摘要和旧版生成的历史夹具，严禁复制生产 prompt、密钥或用户目录。

## 02 先验证官方组合

### 02.1 单独处理与恢复相关的版本差异

| 组件 | 当前 main | 本次调查的候选版本 |
| --- | --- | --- |
| `ai` / `@ai-sdk/gateway` | 7.1.15 / 4.0.176 | 7.1.16 / 4.0.177 |
| `@ai-sdk/provider-utils` | 5.0.96 | 5.0.97，与候选 Harness 的依赖声明一致 |
| `@ai-sdk/harness` 及 Codex、Claude Code、Pi 适配器 | 2.0.8 | 2.0.9 |
| `@ai-sdk/harness-ai-sdk` | 1.0.8，已实现 V2 | 1.0.9，按该包自己的发布线升级 |
| `@workflow/world` / `@workflow/core` | 5.5.1 / 5.13.0，间接依赖 | 5.5.3 / 5.13.2，核对实际解析结果 |
| `@workflow/world-postgres` | 未接入 | 5.9.0，其依赖声明使用 `@workflow/world` 5.5.3 |

版本来自本次 pnpm registry 查询和官方发布包。候选组合还需联合实测。[Harness 2.0.9 更新记录](https://github.com/vercel/ai/blob/main/packages/harness/CHANGELOG.md#209)涉及单一编排者的 World 写入和响应流中断续读，这两项直接影响本方案。先验证升级，再引入持久化，避免把依赖回归和架构问题混在一起。

1. 对照 [adapter 清单](../../packages/ai-adapter/package.json)、[版本表](../../packages/ai-adapter/src/versions.ts)、[pnpm 配置](../../pnpm-workspace.yaml) 和 [补丁目录](../../patches/)。审查四处补丁覆盖的类型声明、Codex 和 Claude 本地二进制及凭据处理、Pi 推理等级映射。先测官方未打补丁的行为，再决定需要保留哪些差异。删除过时补丁前单独确认。
2. 仅调整相互依赖的 SDK 版本，核对 API、Runner、adapter 中的直接依赖及 peer 范围。不要把所有包强制设为同一个数字。用 pnpm 更新并复验冻结锁文件，保持现有供应链检查。Codex 0.179.0、Claude Code 2.1.353、Pi 1.10.0、DSH 0.3.0-rc.4 先作为对照固定，任何被迫变化单列验证。
3. 专项核对 Claude。`@ai-sdk/harness-claude-code@2.0.9` 声明固定依赖 `@anthropic-ai/claude-agent-sdk@0.3.319`。当前仓库通过 `pnpm-workspace.yaml` 的 override 与直接依赖统一到 `0.3.353`，配套签名 CLI `2.1.353`。首先保留这组覆盖。升级前后用下方 `why` 检查直接和间接路径，运行 [Claude 会话测试](../../packages/ai-adapter/tests/claude-session.test.ts) 和签名 CLI 集成测试。出现降级、双版本或进程启动差异时停止 T1，先查明原因。
4. 进入 T2 时，仅 Runner 添加 Postgres 实现。`ai-adapter` 接收 SDK 公开的 World 类型或构造参数，不依赖 PG 驱动。若源码直接导入某包，才在对应包中显式声明依赖。不要为本次接入引入 Next.js、`WorkflowAgent`、`@ai-sdk/workflow-harness` 或 `durable-harness`。

```sh
pnpm view @ai-sdk/harness@2.0.9 dependencies peerDependencies
pnpm view @ai-sdk/harness-claude-code@2.0.9 dependencies
pnpm --filter @linksense/ai-adapter why @anthropic-ai/claude-agent-sdk
pnpm view @workflow/world-postgres@5.9.0 dependencies bin
pnpm --filter @linksense/ai-adapter why @ai-sdk/harness
```

**仅 T2 执行下列命令**，将修改 Runner 清单及工作区锁文件。先核实对应版本和已有补丁可一起安装。若出现不兼容的 World 规格、类型或多份运行时导致注册失败，停止接线，不用类型断言、关闭校验或修改 `node_modules` 规避。

```sh
pnpm --filter @linksense/runner add --save-exact @workflow/world-postgres@5.9.0
pnpm --filter @linksense/runner why @workflow/world
pnpm --filter @linksense/runner why @workflow/core
```

### 02.2 第一条可复现的实验

**交付物**　拟新增 `apps/runner/test/integration/harness-world-postgres.ts` 和同目录的进程夹具。沿用 [现有集成测试](../../apps/api/test/integration/public-knowledge-postgres.ts) 的隔离思路，复用 [AI SDK 的回环假上游](../../apps/runner/test/harness-runtime.test.ts) 和 [Model Gateway](../../apps/runner/src/model-gateway/model-gateway.ts)。不依赖外部模型账户。测试入口由父进程掌控故障时点和计数，两个子进程不能共享内存或临时 HOME。

**接入边界**　T2 只在测试入口显式传入 World。使用 [AI SDK 的 HarnessAgent](https://ai-sdk.dev/docs/ai-sdk-harnesses/harness-agent) 与现有 `getSandboxSession` 接口。[Vercel 自托管示例](https://vercel.com/docs/agent-harnesses/self-hosting) 中的 `durable-harness` 另有队列 API，示例里的 Codex 和 Claude Code 仍需 Vercel Sandbox。不能照搬该示例来证明 LinkSense Docker 可用。T4、T6 要分别验证官方适配器与自托管 Worker 的组合，T7 验收通过后才对符合条件的新会话启用。整个过程不增加安装时或环境变量选 Agent 的入口。

1. 使用独立的临时 PostgreSQL 数据库和独立角色，同一数据库集群可以复用。开发环境可与 [Compose](../../docker-compose.yml) 一样使用 PostgreSQL 16。直连或使用 session pooling，禁用 transaction pooling。检查目标库名属于本次测试、与业务库不同，否则拒绝启动。通过测试密钥设施注入 `WORKFLOW_POSTGRES_URL` 与 `WORKFLOW_POSTGRES_ENCRYPTION_KEYS`，禁止回退到 `DATABASE_URL`。
2. 让测试入口调用官方 `migrateDatabase(connectionString)`，只对本次测试库建表。重复执行应无待应用变更。官方迁移管理 `workflow` 和 `graphile_worker`，业务 Prisma 不接管。通过固定 `deploymentId`、并发 1、应用管理关停、启用加密的 `createWorld(...)` 启动实验。先验证无有效密钥会被 LinkSense 拒绝。
3. 进程 A 运行一次 AI SDK 工具调用和一轮答复。假上游断言工具确实写入临时文件。父进程只保存官方三元组、业务操作标识和已确认的投递进度。关闭 A 后从空的进程 B 恢复会话，第二个问题必须依赖第一轮生成的随机标记，不允许把第一轮完整文本重新拼进输入。断言同一个 run、两次新提交、第一次工具只执行一次。
4. 单独跑中断实验。用可控信号把 A 停在 `submissionId` 已持久化且尚未调用 `drive`、刚写入第一个可见片段、一次工具完成后这三个位置，分别强杀 A。B 启动后不给任何新用户请求。验证能否接管原回合，记录恢复时间、模型请求次数、工具副作用及最终投影。先用可计数的无害工具验证，再做副作用结果未知实验。
5. 同时验证旧进程失联后重新上线、重复队列投递、错误三元组、缺失工作区和失效凭据。每次场景结束检查存活进程、连接、任务租约及测试资源。只清理本次夹具产生的内容。

**拟新增入口完成后**，从仓库根目录执行。CI 必须显式提供隔离库和密钥。缺少条件应报错退出，不允许标为跳过后通过。

```sh
pnpm --filter @linksense/runner exec tsx test/integration/harness-world-postgres.ts
```

**放行判断**　A、B 正常交接只证明跨轮持久化。只有无新请求重启、未完成回合恢复、流重连、拒绝未授权恢复四项同时通过，才进入下一步。若 SDK 无法安全续跑某个阶段，保留失败夹具并记录明确边界。禁止重新提交 prompt 使测试变绿。

**单独核对提交与执行之间的空档**　`agent.prompt` 返回时只保证输入已写入。对第一个强杀点，先观察 SDK 在 B 冷启动后能否自行推进。若没有，独立验证在确认原回执、当前执行权和无终态后，调用一次不带新输入的 `agent.drive({ session })` 能否安全推进原提交。两组都要核对原 `submissionId`、模型调用与文件写入计数。把需要业务侧主动推进的情况单列评审，不能以定时循环调用 `drive` 代替 SDK 的队列与锁。

## 03 把持久会话接入现有 Runner

### 03.1 进程分工

推荐先在 Runner 的 Controller 侧运行一个可信 Supervisor。它与 Controller 同一发布单元，不加公网服务、独立部署项目或第二个管理后台。负责注册官方适配器、驱动会话、恢复授权和关联事件。Docker Worker 继续按 owner 与 service session 隔离。下图为目标结构，其中 Supervisor 到 Worker 的流式通道是待实现和验证的新增部分。

```text
Web / 已登录的 Desktop
       │
       ▼
LinkSense API ── 业务 PostgreSQL，Redis / BullMQ，既有对象存储
       │         权限、start intent、会话绑定、业务终态、历史与 SSE
       ▼
Runner Controller ── WorkerManager ── Docker WorkerProvider
       │                                      │
       ├─ Supervisor ── 独立 Postgres World    │
       │   HarnessAgent V2 + Graphile Worker  │
       │                                      ▼
       └─ 已授权的会话通道 ───────────────► owner Worker
                                          ├─ 降权执行 CLI / 工具 / MCP
                                          ├─ 工作区、原生记录、DSH journal
                                          ├─ 回环 Model Gateway → 已配置 Provider
                                          └─ event outbox → API → SSE

Desktop 本地共享 Provider → 客户端本机网关 → 用户自己的模型端点
```

- **可信进程**只运行固定安装的 SDK 和编排代码。Controller 在发行版持有 Docker socket，不得在它里面执行用户命令、导入项目依赖、打开用户提供的绝对路径，或直接启动用户 MCP。若 SDK 某个适配器必须执行本地用户代码，先隔离该执行面再启用。
- **业务消息**继续由 BullMQ 调度恢复检查、维护、知识处理、自动化。Graphile Worker 只消费同一应用的 World 任务。恢复检查只发起核对或重新附着，不能另排一次用户输入。
- **Worker 生命周期**沿用 [WorkerProvider](../../apps/runner/src/controller/worker-provider.ts) 与 [WorkerManager](../../apps/runner/src/controller/worker-manager.ts)。Docker 负责容器隔离，[workspace-sandbox](../../packages/ai-adapter/src/workspace-sandbox.ts) 在 Worker 内执行工具。普通任务与服务会话即使同 owner 也不得串用目录或租约。
- **DSH**仍走现有 [ACP 会话](../../packages/ai-adapter/src/dsh-session.ts) 和 Worker 子进程。World 故障时，已在旧路径上的会话和 DSH 仍应可用。禁止运行中切换后端。

### 03.2 先打通安全通道，再接真实工具

[现有 Worker HTTP 客户端](../../apps/runner/src/controller/worker-http-client.ts) 会缓冲完整响应，无法直接承载双向 stdio。Controller 的 `127.0.0.1` 也无法访问 Worker 的回环网关。第一条 Docker 纵向验证必须覆盖这两个边界。

1. 在 [Controller](../../apps/runner/src/controller/server.ts) 和 [Worker](../../apps/runner/src/server.ts) 沿用既有的身份校验与 Worker 定位。增加仅内部可用、每个活动回合一条的双向通道，可复用 Runner 已有的 `ws`。连接时校验 owner、service session、conversation、runtime generation、turn、租约代次，过期和错配立即拒绝。不得向外开放通用命令执行或任意 URL 转发。
2. `getSandboxSession({ sandboxId, abortSignal })` 按已存绑定领取 Worker。只代理官方 SandboxSession 实际调用的文件、进程及凭据转换操作。Worker 侧沿用 [进程降权](../../apps/runner/src/child-process-isolation.ts)、[工具协议](../../apps/runner/src/harness/protocol.ts) 和 [MCP 封装](../../packages/ai-adapter/src/core-mcp-tools.ts)。进程、文件句柄属于本通道，关闭即释放。校验 Zod 消息、二进制边界、输出上限、背压、超时和取消。
3. AI SDK、Pi 在可信侧发起的模型请求，经本进程限定到该回合的回环转发，进入 Worker 既有 Model Gateway。只接受白名单方法、路径和必要请求头，禁止重定向或由调用方指定目标。Codex、Claude CLI 在 Worker 内使用其本机回环地址。复用同一套授权、隐私、协议转换和 usage 逻辑。测试 `/v1` 路径拼接只发生一次。
4. 先只开放 AI SDK 读写受限文件、一次 MCP 调用和流式答复。再验证 Codex 的可写 stdin、stdout、停止子进程及 Claude 的凭据转换。真实终端工具只能在目标 Worker 内生成测试文件，Controller 上不得出现文件或 CLI 子进程。恢复时重新定位 Worker、恢复原生数据、重签凭据，不复用旧的进程句柄。

**停止条件**　若最小通道无法承载原生终端、引入额外公共执行面、无法保留回环限定或性能不合格，不扩大适配范围。保留当前子进程路径，提交具体失败证据再选执行边界。禁止改为给每个 Worker 分发共享数据库账号或根密钥。

### 03.3 Supervisor 启动与关闭

拟在 `apps/runner/src/controller/harness-supervisor.ts` 集中生命周期，从 [startController](../../apps/runner/src/index.ts) 接入。PG 依赖只在可信路径加载。禁止探针、短生命周期的 `harness/child.ts` 和用户 Worker 各自启动 World。

1. 启动前确认数据库迁移、密钥覆盖、WorkerManager 就绪、可联系 API 进行只读授权核对。打破循环等待，API 的内部核对能力不得依赖所有会话先恢复完成。
2. 为当前应用创建一个 World，每个已开放的 harness 注册稳定 `id`，例如 `linksense-ai-sdk-v1`。注册发生在进程启动阶段，并先于第一次使用。`id` 对应可复用的 Agent 定义。避免用 owner、turn 或 conversation 动态注册无限多实例。
3. 默认用进程内 `handler`。当前 [SDK 队列接线](https://github.com/vercel/ai/blob/main/packages/harness/src/agent/v2/internal/durable-agent-queue.ts) 在首次会话操作时注册 handler 并异步触发 `world.start()`。先加载全部定义和恢复授权回调，确认任何模型、文件、工具操作前都能校验本轮权限，再以首个已核准的绑定调用 `createSession` 触发接线。无绑定的空库可等首次创建。由 Supervisor 记录这一次启动的 Promise 并检查结果，失败时阻止 World 路径就绪。验证有存量任务时无需新请求即可恢复。禁止再次调用 `world.start()`、先启动消费者再补注册、重复扫描驱动或导入 SDK 私有模块。
4. 多个 Agent 共享同一 World。用 `auth({ sessionId })`、`getSandboxSession` 及可重入的 `prepareCall` 获取当轮上下文。`prepareCall` 可能多次运行，不能记费或执行工具，不能借此替换整个 `tools`。固定工具定义按回合校验权限，动态工具列表、Pi Provider、Claude 目录、Codex 读附件策略都要做两 owner 并发验证。不能让全局实例闭包捕获第一次调用的 token、目录或模型。
5. 停机先停止接新任务，区分用户主动取消和进程退出。排空待投递事件、保存游标、撤销旧访问、等待 `world.close?.()` 和通道释放。为此设置 `applicationManagedShutdown: true`，关停宽限期小于容器退出期限。现有 `closeAll()` 会主动中断活动任务，不能原样套在可恢复会话上。

## 04 定义会话身份、存储与授权

### 04.1 谁保存什么

| 位置 | 权威数据 | 不允许做的事 |
| --- | --- | --- |
| LinkSense 业务 PostgreSQL | owner 与资源权限、应用及服务范围、Agent 选择、会话绑定、start intent、业务 turn、投影、使用量、审计 | 通过 World 的状态直接覆盖业务终态 |
| 独立 World 数据库 | 官方 run、会话日志、流分片、内部队列及恢复协调 | 保存整个启动请求、Provider key、Gateway lease、MCP token、业务库凭据或可复用的授权头 |
| Worker 受控持久卷 | 工程、原生 transcript、旧 checkpoint、DSH journal、操作收据和 outbox | 把用户可写目录当成权威配置，或依赖容器临时层恢复 |
| Redis / BullMQ | 现有业务租约、恢复检查、通知和业务队列 | 缓存唯一一份会话映射，或自动重交已接收的 prompt |

**推荐最小数据增量**　在 [Prisma schema](../../prisma/schema.prisma) 中新增一张仅给 World 会话使用的绑定表，拟名 `HarnessSessionBinding`。不改旧表必填列，不给存量数据批量回填。PoC 先用测试夹具，实验通过后再做正式变更。最终约束以调用点和并发用例复核结果为准。

| 字段组 | 建议含义和约束 |
| --- | --- |
| `conversationId + runtimeGeneration + harness` | 联合主键，每个会话代次与 Agent 只有一个绑定。`ownerId` 强制与业务会话比对，服务会话、应用、项目范围需要由业务记录重新解析和校验 |
| `agentId / sessionId / sandboxId / runId / deploymentId` | 稳定的 Agent 定义 ID、每次新绑定生成的 UUID、稳定逻辑工作区 ID、SDK 返回的 run 字符串、兼容构建标识。沿用同一 UUID 标识 session 与 sandbox 时只存一次。run 在创建确认前可空，非空后唯一且不可被下一回合覆盖 |
| `projectionTurnId / submissionId / phase` | 当前或最后一轮的业务操作、官方提交回执和内部阶段。首次提交前 `submissionId` 可空。上一轮终态确认后，下一轮复用绑定并换业务回合与提交回执 |
| `revision / updatedAt` | 条件更新和恢复扫描。接管时递增 revision，旧执行者的写入、模型请求及工具调用均被拒绝。复用当前业务租约，不引入第三个锁服务 |
| `providerRevision / capabilityGeneration / mcpGeneration` | 如已能从持久记录完整重建就复用，否则只补齐必要的版本引用。模型、推理等级、Plan、Goal、附件权限必须可重建。不得序列化环境变量或整个 SDK 实例 |

使用现有 UUID、`timestamptz`、snake_case、无外键约定。按 `runId` 查找和按活动阶段分页扫描做索引。保留 `ConversationTurnStartIntent` 与 `ConversationTurn` 的责任，绑定表只服务当前会话关联。T3 编写迁移前列出拟新增的唯一约束、并发冲突处理和存量数据影响，按项目规则确认。任何需要改变已有唯一性、删除字段或清理历史数据的操作，单独评估并确认后再实施。

### 04.2 内部接口与可信来源

由 API 管理绑定表，Runner 不能持有业务库连接。优先复用 [现有内部事件路由及认证](../../apps/api/src/modules/events/routes.ts)、[Runner 客户端](../../apps/api/src/adapters/runner.ts) 和 [事件回调](../../apps/runner/src/event-sink.ts)。下列为拟定的服务方法，按现有模块注册并用共享 Zod 契约验证，不作为公开 HTTP API。

| 动作 | 输入与返回 | 拒绝条件 |
| --- | --- | --- |
| `reserve` | 可信启动上下文与操作指纹。在会话锁内固定后端、身份和本轮 `projectionTurnId`，返回绑定与 revision | 另一活动回合、同 ID 不同输入、旧 generation、已中断 |
| `attach` | 启动或按绑定分页恢复。核对业务状态，返回可执行、只读补投、暂不可用或终止。仅可执行时按现有路径重新解析模型和工具授权 | 调用来源错误、owner 或服务范围不符、Provider 已撤销、构建不兼容 |
| `advance` | 绑定、预期 revision、业务回合和允许的状态转换。保存新 run、提交回执或结算结果。相同回执重复返回已存值 | 过期代次、错误回合、覆盖已有 ID、终态倒退 |

数据库操作与外部 SDK 调用之间不持有长事务。先在事务内取得资格，提交事务后调用 SDK，最后凭原 revision 写入结果。同一时刻只允许一个投影写入者。失去资格立即撤销旧 lease 和通道。新旧执行者不能同时使用同一份工具授权。

恢复检查必须覆盖 SDK 自动触发的后台驱动。只在用户发送请求时做授权会漏掉这条路径。后台驱动进入模型、Sandbox、MCP 或其他外部副作用前，必须重新验证业务状态和本轮权限。若授权无法重建，禁止执行，保留可诊断的状态。

## 05 实现提交、重连、取消和事件投影

### 05.1 让一次输入只进入一次 SDK

在 [V2 共用入口](../../packages/ai-adapter/src/harness-v2-session.ts) 共用现有事件映射和权限逻辑，明确区分 `checkpoint` 和 `world` 两种内部后端。将强制 `exportCheckpoint` 的旧接口拆成按后端区分的完成逻辑。Worker 对外的启动、查询、取消、steer 语义保持一致。不要让 durable 分支制造空 checkpoint 通过旧协议。

| 顺序 | 要执行的操作 | 若在此处崩溃 |
| --- | --- | --- |
| 1. 保留位置 | 复用 `beginStartOperation`、操作指纹与 start intent。锁定该 generation 的后端，申请 Worker 槽位，写 `reserved` | 同一操作只查询和核对。不同输入按现有冲突处理 |
| 2. 建立或找回会话 | 仅首次调用 `agent.createSession({ sessionId, sandboxId })`。取其返回的 `runId`，写回并确认后才能进入下一步。已有绑定传入全部三元组 | 创建成功但绑定未写入时可能留下空 run。标记待核对，禁止凭相同 sessionId 猜测 run 或重复建会话 |
| 3. 提交前 | 写入持久化的启动接收回执、检查中断标记，再用条件更新将阶段从 `reserved` 变成 `submitting`。仅成功更新者可调用一次 `agent.prompt({ session, prompt })` | 此后任何缺少提交回执的情况都按结果未知处理，不能根据超时重发 |
| 4. 确认提交 | 保存 SDK 返回的 `submissionId`，进入 `submitted`。上一轮历史不再拼到每条提示中。保留业务侧排队，不把所有待发消息提前写入 SDK | 能按该 submission 找回原响应。若只写入 World 而未写回业务库，进入 `uncertain`，停止自动重投 |
| 5. 执行与读取 | 已获准的首发调用 `agent.drive({ session })`。同时消费 `agent.readStream({ session, start: { type: 'submission', submissionId } })`。跟踪两个 Promise 和读流的失败与释放 | 正常后台接管交给 SDK。前台和后台均须在模型、工具、文件操作前执行第 04.2 节授权。只读订阅通过原 submission 重连，禁止再调 `prompt` 或带输入的 `stream` |
| 6. 完成 | 校验完成原因和 Plan / Goal 结果，持久化必要的原生历史，再顺序入 outbox。API 事务落终态并释放本轮绑定，处理后续动作 | 终态已成立只重投原 outbox 或补做幂等后续动作。不得恢复成执行态 |

[官方会话控制接口](https://ai-sdk.dev/docs/ai-sdk-harnesses/harness-agent)中，`prompt` 负责提交，`drive` 负责推进，`readStream` 负责读取。`drive` 返回 `skipped` 或读流暂时结束都不能单独证明任务完成。**业务回合完成后，会话的 World run 仍可能开放供下一轮复用。** 已经有提交证据但无法确定结果的任务应展示可解释的状态，恢复检查达到已有重试上限后转人工核对，保留历史和审计。只允许用户明确发起独立新回合。

特别检查 [recoverStartIntent](../../apps/api/src/modules/conversations/service.ts) 中已有的 Codex 启动恢复分支、`HarnessRuntime.existingStart` 和 `status` 的丢失判定。World 绑定存在时先执行下表，不能因 `active` 为空就补失败，或让 `resumeDurableStartIntent` 再次追加输入。

### 05.2 不同故障的处理顺序

| 观察结果 | 唯一允许的动作 |
| --- | --- |
| 用户取消、部署结算、资源删除或旧 runtime generation | 立即阻断新副作用。有可取消的本轮时调用 `agent.cancel({ session })`，按既有授权和终态规则收尾。迟到事件不得改写终态 |
| 已完成或有终态回执，但 API ACK 丢失 | 仅重投已持久化的相同 delivery，补发缺少的通知。绝不再次推理 |
| 断开 SSE、浏览器关闭、读取超时 | 停止该读者。重连从业务 SSE 游标补读。取消读流的 `AbortSignal` 不等于取消 Agent |
| Worker 被回收，仍有已授权活动回合 | 重新获取相同 owner 与 service scope 的 Worker，校验代次、工作区与 transcript，重新签发 Gateway、MCP 租约，附着原 run |
| World 或 API 暂不可达、锁仍有效 | 返回可重试的不可用结果，遵循既有有界恢复调度。禁止返回确定 `lost`、强制解锁或另开 run |
| 缺少提交证据、外部写入结果未知、密钥不匹配 | 禁止盲目重放。撤销执行权限并保留待核对记录，输出脱敏原因。没有可证明的安全恢复点就停止 |
| 已确认回合不可恢复且没有终态 | 走已有失败结算，保留历史。`lost` 只用于证据充分的永久丢失 |

### 05.3 事件和副作用

1. 单一事件链为 `Harness → HarnessTurnEvent → RunnerHarnessTurnEvent → outbox → ingestHarnessEvent → Redis/SSE`。沿用 [共享事件定义](../../packages/shared/src/events.ts)。只传已有的文字、工具类别、用量和终态。模型提示、工具参数、路径及原生事件不得直接流向前端。
2. 复用既有 outbox 文件、批量 ACK 和终态回执。给 World 路径增加按回合的持久化投影进度。先落下待投递记录及固定 `deliveryId`，确认落盘后才能推进进度。崩溃留下的待确认记录必须复用原 ID，在推进前先与 outbox、API 已提交结果对账。不能只靠运行中的 Set。
3. `readStream` 可从原始提交开头重读。恢复时按已确认的文本前缀与工具调用 ID 对齐，不能依赖分块序号或文字内容哈希去重。已确认前缀一致只补后缀。若 SDK 撤回过部分输出或前缀不同，停止追加冲突片段，读取最终权威文本并验证客户端以完成消息纠正草稿。若客户端不能纠正，补齐客户端回归再开放。Plan、Goal 仍不展示草稿。
4. 用量按实际模型请求的 `requestId` 去重。出站请求重试产生的实际第二次收费要如实记录。`deliveryId` 去重保护业务投影，不保证外部工具恰好一次。对已有业务幂等键的工具复用同一键，对无幂等保证的文件写入、命令或外部调用在结果未知时停止自动执行。测试必须检查真实副作用计数。
5. [Goal 与 Plan 处理](../../apps/runner/src/harness/task-mode.ts) 保留对已审批文本、控制标记、预算、轮数和用户输入的检查。终态重投不得再排一轮。`steer` 继续使用 [操作收据](../../apps/runner/src/steer-operation.ts)，ACK 丢失时不得改成新普通消息。

## 06 精简 Model Gateway 与两种 Provider

### 06.1 保留两条配置来源

| 场景 | 凭据与模型来源 | 本次验收 |
| --- | --- | --- |
| LinkSense Web、服务端任务及登录 Server 的 Desktop | 管理员在后台配置。API 根据业务身份、模型选择和权限解析 Provider。Worker Gateway 签发本轮 lease | 上游 key 不交给 Agent 或客户端。恢复后按原模型及授权范围重新解析，已撤销、模型已禁用、权限变化时拒绝越权续跑 |
| Desktop 本地共享 Provider | 本地客户端自己的配置、私有凭据与本机网关 | 独立于服务器 World。未登录、登出、切换账号或服务器不可用时，本地配置不被覆盖、不上传、不自动走另一条出口 |

本次仓库的 `main` 只有 API、Runner、Web 和 Docs。Desktop 为独立联调对象，直接使用已发布或指定的可测客户端验收。不要切换到 `feat`，没有客户端证据就把该项标成待验。Server 端的三种协议模式与上述两种配置来源分别测试。

### 06.2 现有 Gateway 先补测试

沿用 [协议定义](../../packages/shared/src/model-provider.ts)、[模型配置](../../apps/api/src/modules/system/model-provider-settings.ts)、[Runner Gateway](../../apps/runner/src/model-gateway/model-gateway.ts) 和[隐私规则](privacy-masking.md)。不新建第二套模型目录、价格表、公共网关、路由后台或安装时 Agent 选择参数。

| 入口 | 验证点 |
| --- | --- |
| Codex、Pi、DSH | 经过本地 Responses 接口。核对现有 HTTP、适用的 WebSocket、工具历史配对、取消和 usage |
| Claude Code | `/v1/messages` 与 `/v1/messages/count_tokens`，核对 Messages 转换、工具调用和拒绝不同种类的 lease |
| AI SDK | 已有 `/v4/ai/language-model` 与 `/v1/v4/ai/language-model`。用 `ai` 导出的 `createGateway` 或真实官方适配器回归，验证 `ai-language-model-id`、SSE、工具和使用量 |
| 后端协议 | `native_responses`、`responses_tool_compat`、`chat_completions_bridge` 各跑一遍受支持的请求和明确不支持的请求。核对 401 无效令牌、403 未授权模型、400 缺失必要模型头，以及上游超时和取消 |

**恢复时的顺序**　核对业务回合、发起人和能力版本 → 回收旧代次 → 重新解析可用 Provider → Worker 建立新的 lease 和 MCP 令牌 → 为该轮绑定 usage 与隐私处理 → 允许外部调用。密钥轮换只能在同一授权范围内换用有效凭据。原 Gateway 令牌、原端口和隐私占位映射不假定仍有效。若前一轮尚有不可恢复的脱敏映射或工具上下文，阻断相关动作，禁止把未清洗数据送出。

用禁止默认外网访问的测试环境证明模型没有隐式走 Vercel、宿主机登录态或非指定上游。[Vercel AI Gateway](https://vercel.com/docs/ai-gateway) 是可选托管上游。只有明确需要外部应用接入时才单独评估公开 API 和独立认证。不要对外暴露内部 lease 或把 OpenAI Chat 端点直接当作 [Gateway v4](https://vercel.com/docs/ai-gateway/models-and-providers)。

## 07 逐个交付五种 Agent

按表自上而下，每行独立验收。第一行跑透完整 Docker、网络和权限边界后再复用。所有行均执行第 09 节的公共场景。当前能力以 [aiHarnessCapabilities](../../packages/shared/src/ai-harness.ts) 为准。

| 顺序 | 入口和后端 | 必验差异 | 验收证据 |
| --- | --- | --- | --- |
| 1 | [AI SDK](../../packages/ai-adapter/src/ai-sdk-session.ts) · World | 原生 V2 工具、回环网关、流重连、普通模式 steer、Plan 只读、Goal 继续 | 两轮同 run、一次提交一次投影、断流后文件内容未重复写入 |
| 2 | [Codex](../../packages/ai-adapter/src/codex-session.ts) · World | 继续官方 V2 适配器和固定 CLI。核对原生协议、MCP 工具声明、附件只读、Plan 审批后写权限、普通模式 steer 与取消 | Worker 重建仍读到原 transcript。无第二次 turn 启动，无原生旁路或自定义整轮重试 |
| 3 | [Claude Code](../../packages/ai-adapter/src/claude-session.ts) · World | 每会话单独的配置目录与 transcript、Messages、工具权限和凭据替换。不开放 steer | 两 owner 并发重启后目录、文本、模型、工具和 usage 不交叉。旧 token 不可用 |
| 4 | [Pi](../../packages/ai-adapter/src/pi-session.ts) · World | Provider 构造时带本轮地址与 token，重点检验长驻实例中的重新绑定、推理等级、读写工具和普通模式 steer | A、B 使用不同网关和模型交错运行，再轮换 A 的 lease。B 的上游请求与上下文不变 |
| 5 | [DSH](../../packages/ai-adapter/src/dsh-session.ts) · 原 journal | ACP 关闭确认、下轮恢复、项目移动、Plan 与 Goal、无 World 依赖。不开放 steer | 停止 World 后能新建 DSH 会话并继续旧 journal。没有 DSH 对应的 World run |

**能力边界**　五种 Agent 目前均不提供手动 compact。只有普通回合中的 Codex、Pi、AI SDK 提供 steer。Plan 和 Goal 不开放运行时 steer。验证现有业务审批、拒绝和取消。当前通用 V2 适配层拒绝非自动交互工具审批，不能把 SDK 提供的方法直接当成产品已开放的功能。旧原生待答表单和子 Agent 详情不在本次恢复范围。

### 07.1 历史及升级判定表

| 持久状态 | 实施规则 | 必做验证 |
| --- | --- | --- |
| 全新且符合已开放范围的 V2 会话 | 第一次启动时固定 World 绑定，下一轮复用 `runId` | 重启后无需重发整段聊天记录，后台换默认 Agent 对已有会话无影响 |
| 存量 V2 checkpoint，包括内联、磁盘收据、`.pending` 和 transcript | 继续现有 checkpoint 路径。已有历史且无绑定时不能直接判为新会话。保持成功终态后再提升暂存历史的规则 | 用升级前版本真实生成的文件打开、继续两轮、重启再继续，损坏历史应明确失败 |
| 更早的 Codex、Pi 历史 | 维持当前已接受的按历史消息开启 V2 的行为。原生挂起回合及待答表单不做假恢复 | 能查看历史，允许的后续消息能执行，无静默复活旧任务 |
| DSH journal | 沿用现有持久化、目录切换和恢复规则 | 档案未被转换、未丢失，World 不可用仍通过 |
| 已有 World 绑定但缺少密钥、run、对应构建或原生记录 | 保留历史展示，停止自动执行并报告具体原因，修复依赖后重新核对原绑定 | 不创建空白替代会话，不自动切到 checkpoint、另一个 Agent 或另一个 Provider |

持久化选择必须写入同一代次的权威状态。新建、项目移动、切换工作区、重建 generation、归档、删除和重新打开都要复核。删除或撤权先阻断授权和后台接管，再按现有数据保留策略处理关联文件与 World 数据。不得以批量清理旧数据作为升级前提。

## 08 安装、运行与升级

### 08.1 数据库和配置

- 每个独立安装及测试环境使用自己的 World 数据库、角色、队列消费者与加密密钥。可以复用同一 PostgreSQL 实例。不同安装不共用数据库，单独的 schema 或 job prefix 不足以作为应用边界。参见 [Vercel 自部署限制](https://vercel.com/docs/agent-harnesses/self-hosting#limitations)。
- 业务库继续 Prisma migrate，World 库由 `@workflow/world-postgres` 的 `migrateDatabase` 或 `bootstrap` 二选一。推荐使用 Runner 镜像的一次性初始化命令调用前者。先确认实际数据库名和角色、已有表、schema 所有权及连接模式。初次建立 `workflow` 和 `graphile_worker` 所需权限不得扩大到业务数据库。只允许初始化任务创建新库与专属角色，运行时不得取得集群管理员权限。
- 接入 [Runner 配置](../../apps/runner/src/config.ts)、[Runner 镜像](../../deploy/docker/Dockerfile.runner)、[发行 Compose](../../deploy/release/compose.common.yml)、[开发 Compose](../../docker-compose.yml) 和 [生产 Compose](../../deploy/compose/docker-compose.production.yml)。核对 Core、Full、外部 PostgreSQL 和已有安装的配置传递、修复与升级。保持现有安装入口和后台管理员选 Agent 的流程。
- 默认单个安装的安全配置由部署流程生成和保管，外部数据库由管理员预置专用库和角色。禁止每次启动生成新密钥。配置只存在于需要它的初始化任务或可信 Supervisor。检查容器环境、挂载、日志、错误页、支持包和子进程，确保不泄漏。保留独立密钥备份与恢复权限。

| 项目 | 实施要求 |
| --- | --- |
| `WORKFLOW_POSTGRES_URL` | 可信侧显式传入专用库连接。禁止使用业务库连接、示例默认地址、事务级连接池。限制总连接数，预留业务库与监听连接 |
| `WORKFLOW_POSTGRES_ENCRYPTION_KEYS` | 使用官方密钥列表，`id`、带时区的 `from` 和 32 字节的 base64 根密钥。首个密钥覆盖首个 run，不接受空或 null 回退。轮换时先让所有读写者加载新旧列表，再到达新密钥生效时间 |
| `deploymentId` | 来自受控发布元数据。使用明确的执行兼容版本，兼容发布经过旧数据验证才复用。禁止使用未固定版本的保留值 `postgres` 或每次启动随机生成。验证不同版本不会误领对方的任务 |
| `queueConcurrency / maxPoolSize` | PoC 从并发 1 开始。结合实际连接占用、现有进程槽位、模型限额和内存实测设定，限流先于 Worker 分配 |
| `jobLockStaleSeconds / shutdownGraceMs` | 先测默认值和强杀后的真实恢复时间。用实测最长健康暂停与容器宽限期校准，禁止直接修改 Graphile 内部表解锁 |
| `dataRetentionDays / metadataRetentionDays` | 依据部署方的数据政策设置，各实例一致。官方清理针对已结束 run，必须先证明长期开放会话能按公开接口安全结束。未经确认不开启破坏性的首次清理 |

**特别验证**　[官方生产指南](https://workflow-sdk.dev/worlds/postgres-production)明确要求处理版本归属、队列路由和恢复。默认只做进程内处理，不公开 `/.well-known/harness-agent/v1/flow` 或通用 Workflow 控制路由。对公网和普通 Worker 请求验证拒绝。若以后独立部署队列消费者，单独做鉴权、私网隔离和未授权请求实验。[官方加密说明](https://workflow-sdk.dev/worlds/postgres-encryption)只涉及指定数据，需用测试标记检查数据库、备份、元数据和日志。以错误密钥无法读取、原密钥可恢复为验收证据。

### 08.2 部署与恢复顺序

1. 以隔离项目演练全新安装与升级。记录业务库、World 库、持久卷、密钥版本及镜像摘要的同一恢复点。先验证在隔离环境读回，禁止导出用户秘密到报告。
2. 部署前执行现有维护检查，区分进程意外退出、正常摘流和明确的部署中断。已由 `deployment-task-stop` 结算的回合禁止重新驱动。遇到不兼容的旧 run，保留经过授权的旧执行版本直至安全收尾，无法同时运行时阻断该次切换。
3. 在新实例接流量前运行官方 World 初始化与业务 Prisma 迁移。确认可信 Supervisor 可读旧绑定、内部恢复授权可用、Worker 镜像与契约一致，再开始接收新会话。World 故障应单独报告，已绑定会话拒绝降级，其他原有路径不连带停止。
4. 演练停机重启、数据库短暂不可用、旧密钥读回和还原后的首次启动。还原环境先隔离模型与工具出口，禁止从旧备份自动重放已发生的外部动作。检查全部未结算绑定后再开放。
5. 任何重复执行、错用身份、已授权范围外的数据发送、旧历史无法继续或无法恢复的锁均停止扩大使用范围。保持原会话归属，不通过删除数据、改写已发布迁移或强制切换运行时处理。

首版用 Pino、Runner health、现有 usage 和 outbox 统计。新增可观测项仅覆盖启动状态、待接管数、最老未结算时长、接管结果、队列延迟、投影积压、数据库连接与存储增长。受控日志使用可关联的匿名化业务标识、`runId`、Worker 与 harness 标识。避免把每个用户、会话或 run 放进指标标签。后续有跨服务排障需求再接自托管 OpenTelemetry Collector，默认不采集输入、输出、工具内容和密钥。

## 09 验收清单与命令

### 09.1 必须交付的回归场景

每个用例记录提交、镜像、Agent、Provider 来源、协议、故障时点、预期与实测、脱敏证据位置。不能将未运行的路径填为通过。

| 编号 | 操作 | 通过条件 |
| --- | --- | --- |
| A01 | 五种 Agent 各新建、连续两轮、工具读写、多文件、只读附件、跨项目移动 | 结果、权限和历史正确。越权路径及符号链接被拒绝，其他 owner 文件未变 |
| A02 | 普通、Plan、审批后执行、Goal、排队、中断和能力限制 | 只显示支持的控件。拒绝后无写入。中断后无新增工具副作用。下一轮最多启动一次 |
| A03 | Codex、Pi、AI SDK 在执行中 steer，模拟 ACK 丢失。其余 Agent 及结构化回合提交同样操作 | 支持者只接收一次，失去确认时不重发。不支持者明确拒绝。旧原生请求不走旁路 |
| R01 | A 确认完成后重启 Supervisor，B 继续第二轮 | 四种 V2 保持原三元组，第二轮读取第一轮上下文。DSH 使用原 journal |
| R02 | 首次提交前、提交后回执未存、回执已存、首段文字、工具执行后、终态已写未 ACK 各自强杀 | 分别符合第 05 节状态表。无重复 prompt、有效工具副作用、最终消息和业务终态。未知结果保守阻断 |
| R03 | 重复投递 BullMQ 和 World 任务，重启 PostgreSQL，使旧进程迟到，模拟租约过期 | 同一时刻只有一个获准执行者，旧代次不能写入或调工具。可安全恢复的回合在不发新请求时继续 |
| R04 | SSE 重连、World 读流重连、分片变化、重复文本、撤回草稿、outbox 部分 ACK | 实时最终文本、刷新后历史和业务记录一致。原 delivery 重投无重复，usage 以实际请求计数 |
| R05 | 删除并重建隔离测试 Worker，分别保留和缺失工作区或原生 transcript | 持久材料齐全则继续。缺失时准确报错，不静默空开。Controller 不执行工作区命令 |
| S01 | 两 owner 与服务会话并发，交换 run、sandbox、lease、代次，取消权限后重启 | 交叉访问和失效调用均被拒绝。拒绝发生在上游请求或工具执行之前 |
| S02 | 无密钥、错误密钥、轮换、无授权队列请求、日志和快照扫描 | 拒绝明文运行。密钥和测试敏感标记不出现在不应出现的位置。合法旧密钥能读历史 |
| G01 | 三种协议分别验证五 Agent 适用组合，含工具配对、隐私、用量、非法 token、上游失败 | 明确记录每格是否支持。无隐式换模型、重试整轮、重复记费或发往未配置出口 |
| G02 | 同一 Desktop 在本地模式、登录、退出、切换服务器、断网后逐一使用五种 Agent | 本地与 Server 凭据独立，模型选择与实际网络出口一致。无本地 key 上传，无服务器 key 下发 |
| U01 | Core 和 Full 全新安装与升级、旧 checkpoint 续聊、World 新旧构建切换、备份读回 | 首次后台选 Agent，旧选择保持，历史能继续执行的路径均通过下一轮实测 |
| U02 | 运行中意外退出、主动取消、计划部署停止三组对照 | 只恢复允许继续的回合。`DEPLOYMENT_STOPPED` 和已取消回合的上游调用增量为零 |

**性能对照**　保留旧版镜像和同一组假上游响应。用固定输入分别做单会话、双 owner 并发和部署目标并发。至少覆盖短回复、长流式、连续工具及多文件工作负载。分别记录冷启动、热启动、首字延迟 P50/P95、完成时延、恢复时长、吞吐、RSS、连接峰值和每轮 World 存储增量。另用获授权的真实模型确认端到端可用性，不把供应商波动当作 SDK 开销。

**建议的首轮判断线**　功能与安全违例必须为零。相同资源、输入与并发下，热态 P95 首字与完成时延各不超过原路径的 1.10 倍，吞吐不低于 0.90 倍。不满足则先定位排队、额外 I/O 或跨容器转发成本。这是待评审的对照标准，尚无实测性能承诺。恢复时长需记录默认锁策略下的实际值、最坏样本与可接受上限，未确定可接受上限前不要默认启用。

### 09.2 在现有检查上增加验证

每个改动先运行受影响的用例。新增失败用例必须先能复现预期问题。集成脚本需要真实 PostgreSQL，放进独立 CI 步骤，不让默认单元测试依赖外网或本机服务。

```sh
pnpm --filter @linksense/ai-adapter test --changed
pnpm --filter @linksense/runner test --changed
pnpm --filter @linksense/api test --changed
```

上述命令针对未提交改动。已提交的候选使用实施前记录的 SHA 作 `--changed` 参数。新增文件可直接点名，避免影响分析漏选。正式交付前在已准备好的 CI 环境运行完整检查。

```sh
pnpm db:validate
pnpm db:generate
pnpm --filter '@linksense/ai-adapter...' build
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

还应分别保留以下四类独立证据。

1. **World**　将第 02 节的实验加入 [CI](../../.github/workflows/ci.yml)，扩展为四个 V2 Agent 的进程故障用例。测试只用隔离的 PG 服务与本地模型夹具。强杀目标必须是夹具自己启动的 PID。不得以模拟异常代替真实重启。
2. **原生与隔离**　沿用 CI 的 `Verify native DSH continuation`、[真实 DSH 入口](../../packages/ai-adapter/tests/dsh-runtime-smoke.mjs) 与 `pnpm test:runtime:worker-isolation "$WORKER_IMAGE"`。依 [adapter 说明](../../packages/ai-adapter/README.md) 预置签名 Agent 包。隔离探针不能单独证明模型推理成功。
3. **历史与安装**　沿用 [Agent Runtime 历史脚本](../../scripts/agents/agent-runtime-history-smoke.sh) 验证旧文件，脚本使用禁网 Worker，另加独立的 Controller + Worker + PG 联合用例。复用 [已安装模型夹具](../../scripts/fixtures/installed-harness-model.mjs) 和 [安装生命周期测试](../../scripts/release-installation-smoke.mjs)。它们要求专用空 Docker daemon，禁止在已有其他服务的主机默认 daemon 上运行。
4. **交互与真实模型**　Web 和指定 Desktop 客户端分别跑 A01–A03、G01–G02。录入版本、角色、协议、模型、用量、重启前后结果与必要截图。若新增可见错误或交互，按既有 i18n 六语言补齐翻译、覆盖和 fallback 测试。服务端日志或模型列表不能替代实际客户端请求。

## 10 工单拆分与交付

以下路径相对仓库根目录。带“新增”的入口是实施目标。沿用当前项目目录和单测布局，不要求为每项新增包、服务或配置入口。

| 工单 | 主要改动位置 | 依赖及完成依据 |
| --- | --- | --- |
| T0 记录旧版行为 | 第 01 节基线、`scripts/fixtures/installed-harness-model.mjs`、旧版历史夹具 | 无前置。保留原始测试计数和旧数据，不改发布行为 |
| T1 校准依赖 | `packages/ai-adapter/package.json`、`packages/ai-adapter/src/versions.ts`、各实际使用方、`patches/`、`pnpm-workspace.yaml`、锁文件 | T0。四个 V2 适配器与核心版本协同，冻结安装、补丁验证和全套原路径回归通过 |
| T2 独立 World 实验 | `apps/runner/package.json`、新增 `apps/runner/test/integration/harness-world-postgres.ts`、`.github/workflows/ci.yml` | T1。第 02 节独立运行通过，记录强杀后可恢复的精确边界。此时仍不改默认会话 |
| T3 会话绑定与恢复授权 | `prisma/schema.prisma`、新增 Prisma 迁移、`apps/api/src/modules/{conversations,events}/`、`packages/shared/src/runner.ts` | T2。条件更新、授权拒绝、重复请求、旧数据及升级测试通过 |
| T4 可信 Supervisor 和 Worker | `apps/runner/src/{index,config,server}.ts`、`apps/runner/src/{controller,harness}/`、`packages/ai-adapter/src/{harness-v2-session,ai-sdk-session,workspace-sandbox}.ts` | T3。先跑通 AI SDK 单会话，再通过双 owner、回环 Gateway、MCP、Worker 隔离 |
| T5 事件与恢复 | `apps/runner/src/{start-operation,steer-operation,event-sink}.ts`、`apps/runner/src/workspace/event-outbox.ts`、`apps/runner/src/model-gateway/`、`apps/api/src/modules/{events,usage}/` | T4。AI SDK 通过 R01–R05、S01–S02、G01。阻断已停止回合，验证同一条文字与同一用量不会重复落库 |
| T6 扩大适配 | `packages/ai-adapter/src/{codex,claude,pi}-session.ts`、`packages/ai-adapter/src/session-history.ts`、相关测试和真实 DSH smoke | T5。分三个可独立验收的改动，每次只扩大一种 V2 Agent，最后验证 DSH 和两种 Provider |
| T7 产品交付 | `deploy/docker/`、`deploy/compose/`、`deploy/release/`、`scripts/`、`.github/workflows/`、安装与运维说明 | T6。通过第 08–09 节、Core 与 Full 升级、容量对照和完整 CI。按[发布指南](../../.github/RELEASING.md)交付 |

**版本与授权**　基线的启动契约为 `user-project-runtime-v32`，历史格式为 2。若变更跨进程契约、Worker 能力或历史格式，同步更新共享契约、兼容性检查和对应测试，按配套产品版本交付。不能只发布单独的 Agent Runtime 后假定旧 API、Controller 和安装器会自动兼容。正式提交、推送、发布镜像或部署需要相应授权。

**验收记录模板**　每项附一行，可直接复制到交付记录。状态只用“通过 / 失败 / 未执行 / 不适用”。不适用必须附能力定义，未执行必须说明缺少的环境或证据。

```text
工单及用例 | 提交和镜像摘要 | 新装或升级来源 | Agent 与版本 | Provider 来源和协议
故障注入位置 | 重启前后同一 run 的证据 | 提交次数 | 模型请求数 | 工具实际执行数
最终消息数 | 终态数 | 计量记录数 | 恢复耗时 | 状态与原因 | 脱敏日志或报告位置
```

**完成定义**　默认自部署环境在没有 Vercel 账户与凭据时能运行。四个 V2 Agent 在通过验证的恢复点继续原会话，DSH 沿用 journal。五种 Agent 的普通任务、工具、权限、历史、两种 Provider 和故障场景证据齐备。存在未解决的副作用风险、跨用户访问、重复操作或旧数据回归时，保持现有路径并停止扩大范围。

首版不增加独立 Gateway 服务、托管 Sandbox、第二套业务队列或新监控平台。只有在实际数据证明现有方案不满足需求时再单独评估。
