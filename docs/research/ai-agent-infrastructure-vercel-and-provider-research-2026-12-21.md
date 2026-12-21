# AI Agent 底层基础设施调研：Vercel 与候选 Provider

调研日期：2026-12-21。本文基于当前 `main` 的源码和厂商官方文档、官方源码，范围是 Sandbox、Runner、durable execution、queue 和 observability。只做只读调研，没有安装依赖、修改产品代码、运行部署或变更 Git 历史。

## 结论

Vercel 当前已经覆盖这五个基础设施面，但产品边界是分开的。

- **Sandbox** 提供基于 Firecracker microVM 的隔离 Linux 工作区，支持命令、文件、端口、网络策略、快照、持久工作区和生命周期 Webhook。[V1](https://vercel.com/docs/sandbox)
- **Runner** 对应 Vercel Daemons。它运行持续拉取任务的容器进程，Vercel 负责进程重启，队列或工作流仍由应用选择。Daemons 处于 Public Beta，不接收入站流量，预览环境不启动，Beta 期间实例数手动配置且本地存储是临时的。[V2](https://vercel.com/docs/daemons)
- **Durable execution** 对应 Vercel Workflows。托管服务保存运行状态和事件日志，通过 Vercel Queues 调度步骤，支持跨进程恢复、等待和审批。Workflow SDK 是开源库，也有 Local World、Postgres World 等其他运行后端。[V3](https://vercel.com/docs/workflows)
- **Queue** 对应 Vercel Queues。它提供带租约的 topic、consumer group、push/poll 两种消费方式、重试和 at-least-once delivery。官方文档明确没有内置 DLQ，毒消息处理需要应用逻辑。[V4](https://vercel.com/docs/queues/concepts)
- **Observability** 对应 Vercel Observability、Queues 的队列指标、Workflows Dashboard，以及 AI SDK 的 `evlog` 和 OpenTelemetry 相关能力。Vercel Observability 的基础能力对所有计划可用，Observability Plus 增加指标和保留期。[V5](https://vercel.com/docs/observability) [V6](https://vercel.com/docs/queues/observability) [V7](https://vercel.com/docs/ai-sdk)

对 LinkSense，Vercel Sandbox 只适合作为“Vercel 托管计算”的可选 Provider。它的 SDK 可以从自有服务器调用，但 Sandbox 实例仍由 Vercel 的控制面和 Firecracker 基础设施创建，认证需要 Vercel OIDC 或访问令牌。[Sandbox SDK](https://github.com/vercel/sandbox) [跨环境调用说明](https://vercel.com/changelog/run-untrusted-code-with-vercel-sandbox)

如果“全量自部署、整体可控”是硬约束，生产主路径应使用 Vercel 的开源 SDK 和协议，不使用 Vercel 托管服务。适合保留的是 AI SDK、HarnessAgent V2、World 接口和自托管 Postgres World。Vercel Sandbox、Vercel Daemons、Vercel Queues、Vercel World、AI Gateway 和托管 Observability 应被视为可选外部 Provider。

Vercel Daemons 更像托管 API 或队列消费者的运行宿主，不能替代每个用户或会话的隔离 Worker。Vercel Workflows、OpenAI Agents SDK 和 Anthropic Managed Agents 都包含 Agent 执行语义，不能因为它们带有 durable 或 sandbox 名称就直接叠加到 LinkSense 的 Codex 回合链上。

## 面向全量自部署的重新评估

### 可以直接自部署的 Vercel 开源层

| 层 | 建议使用 | 自部署边界 |
| --- | --- | --- |
| Agent harness | `ai`、`@ai-sdk/harness`、四个官方 harness adapter，加上 LinkSense 的 DSH adapter | npm 包和执行代码在 LinkSense Runner 内运行 |
| Durable session | `HarnessAgent` V2 的 `World`、`@workflow/world-local`、`@workflow/world-postgres` | 数据、队列 worker 和密钥由 LinkSense 自己管理 |
| Sandbox contract | `getSandboxSession`、`HarnessV2NetworkSandboxSession`、现有 `workspace-sandbox` 形状 | 具体隔离由 Docker、OpenSandbox、Daytona 或自有 microVM Provider 提供 |
| Model access | AI SDK provider 接口和现有 LinkSense Model Gateway | 不使用 AI Gateway 作为核心模型授权层 |

### 会绑定 Vercel 服务的层

`@vercel/sandbox` 是开源 SDK，但它是 Vercel Sandbox 服务的客户端。官方示例要求通过 Vercel 项目、OIDC 或访问令牌创建实例，执行环境运行在 Vercel 的 Firecracker 基础设施中。把调用方部署在自有服务器上只能做到“从外部调用 Vercel”，不能做到全量自部署。[Vercel Sandbox SDK](https://examples.vercel.com/docs/sandbox/sdk) [Vercel Sandbox repository](https://github.com/vercel/sandbox)

同理，`@workflow/world-vercel`、Vercel Queues、Vercel Daemons、AI Gateway 和 Vercel Observability 都会把相应的控制面或数据面交给 Vercel。它们可以做可选 Provider，但不应进入 LinkSense 的默认自部署发行版。

### 推荐的自部署目标架构

```text
LinkSense API / Runner Controller
  ├─ HarnessAgent V2
  │    ├─ World: @workflow/world-postgres
  │    └─ getSandboxSession: LinkSense WorkerProvider
  ├─ LinkSense Model Gateway
  ├─ BullMQ / Redis 业务任务队列
  └─ PostgreSQL / MinIO / event outbox

LinkSense WorkerProvider
  ├─ Docker（当前默认）
  ├─ OpenSandbox 或 Daytona（更强隔离的自部署候选）
  └─ 未来自有 Firecracker/Kata Provider
```

官方 self-hosting 文档确认，Harness sessions 可以在自有服务器上使用 Postgres World。它同时明确指出，官方 `durable-harness` 的 Codex 和 Claude Code 路径仍运行在 Vercel Sandbox 中。[Self-hosting durable agent harnesses](https://domains.vercel.com/docs/agent-harnesses/self-hosting)

因此，LinkSense 的全自部署主路径应直接使用 `@ai-sdk/harness` 的 `HarnessAgent` V2，而不是把 `durable-harness/codex` 或 `durable-harness/claude-code` 作为核心封装。这样可以保留 Vercel 的 harness 协议和 World API，同时让 Codex、Claude Code、Pi、AI SDK 和 DSH 都运行在 LinkSense 自己控制的 WorkerProvider 中。

### Postgres World 的使用边界

Postgres World 适合先做官方实现 PoC，但应使用独立数据库或至少独立 schema、独立 worker 和独立加密密钥。官方把它定位为 self-hosted reference implementation，默认不会替你做路由认证和数据加密，也没有按大规模生产环境调优。[Postgres World](https://workflow-sdk.dev/worlds/postgres) [Postgres production guide](https://workflow-sdk.dev/worlds/postgres-production)

LinkSense 仍需保留自己的 owner authorization、model lease、privacy masking、native transcript、API event projection 和审计记录。World 只承担 Harness session 的 durable storage、stream 和恢复协调。

最小可行的适配方向是保留 LinkSense 的 API、Runner Controller、Codex app-server、事件契约和持久化，新增一个远程 WorkerProvider。Provider 只负责创建、恢复、探测和释放远程 Worker，不能在 Provider 内重放 Codex turn、改变审批或重新解释原生事件。

## 当前 LinkSense 边界

### Worker placement 与生命周期

LinkSense 已有 `WorkerProvider` 接口，抽象了 `initialize`、`discover`、`acquire`、`resume`、`inspect`、`release`、`healthDetails` 和 `shutdown`。Provider 的注释明确要求完整 LinkSense execution worker 的 placement 和 lifecycle 留在 Provider，Codex tool 和 turn 语义留在 Worker 内。[当前 WorkerProvider 接口](../../apps/runner/src/controller/worker-provider.ts#L59-L81)

当前注册表只有 Docker 和 local-process 两个实现。Docker Provider 标记为 `isolation: "container"` 且 `persistentWorkers: true`，local-process 标记为 `isolation: "none"`，并且只允许显式开发配置。[Provider 注册表](../../apps/runner/src/controller/worker-provider-registry.ts#L9-L25) [Docker Provider 能力](../../apps/runner/src/controller/docker-worker-provider.ts#L130-L143) [local-process 限制](../../apps/runner/src/controller/local-process-worker-provider.ts#L118-L151)

Controller 通过 Docker API 校验镜像、控制网络和数据卷，按 owner、service session、storage key 和运行时 contract 发现或回收容器。这个 contract 不只是一个进程地址，它还包含镜像、挂载、用户身份、网络和权限边界。[Docker 初始化和发现](../../apps/runner/src/controller/docker-worker-provider.ts#L173-L227)

### Codex app-server 与事件可靠性

Execution Runner 通过 Node `spawn` 启动 `codex app-server`，使用 stdio JSON-RPC 初始化、请求、通知和关闭。请求超时会把连接标记为 unhealthy，子进程退出会拒绝未完成请求。这个边界是当前原生 Codex 适配层的一部分。[Codex JSON-RPC client](../../apps/runner/src/codex/json-rpc-client.ts#L73-L149) [请求和关闭](../../apps/runner/src/codex/json-rpc-client.ts#L167-L240)

Runner 先把经过校验的事件写入每个 conversation 的文件 outbox，再由 HTTP event sink 按顺序投递。单个事件使用独立文件、delivery id 和原子 rename，API 已确认后才移除，崩溃时会重放同一 delivery id。[Runner event outbox](../../apps/runner/src/workspace/event-outbox.ts#L55-L119) [outbox 清理与状态](../../apps/runner/src/workspace/event-outbox.ts#L215-L277)

### Queue、recovery 和观测

API 使用 BullMQ 和 Redis 处理维护、知识处理、自动化、运行时清理及任务恢复。维护队列配置了 attempts、指数退避和失败保留，任务恢复队列的注释明确写着恢复检查不能提交新的 turn。[BackgroundJobs](../../apps/api/src/adapters/jobs.ts#L41-L90) [BackgroundJobs 队列配置](../../apps/api/src/adapters/jobs.ts#L126-L168) [TaskRecoveryScheduler](../../apps/api/src/modules/events/recovery-scheduler.ts#L20-L58) [TaskRecoveryScheduler 重试配置](../../apps/api/src/modules/events/recovery-scheduler.ts#L80-L125)

任务恢复通过持久化 turn、Redis lease 和数据库状态检查来重新协调运行中的任务。`DurableWorkDispatcher` 自身只是扫描和并发控制，重试资格由持久化状态决定。[DurableWorkDispatcher](../../apps/api/src/lib/durable-work-dispatcher.ts#L3-L81)

生产日志是 Pino 结构化 JSON，包含服务名、环境、时间戳和清洗后的请求字段。当前源码没有发现 OpenTelemetry SDK 或统一的 Agent trace exporter。Docker Provider 已有 Docker resource usage、disk usage 和 worker health 字段，但这属于 LinkSense 健康检查，不是端到端 trace。[共享日志](../../packages/shared/src/logging.ts#L1-L48) [Runner health schema](../../apps/api/src/adapters/runner.ts#L55-L92) [Docker resource health](../../apps/runner/src/controller/docker-worker-provider.ts#L397-L408)

### 依赖和改造约束

当前 API 依赖 BullMQ、Redis、Pino、AI SDK provider 和 Fastify，Runner 依赖 Fastify、Pino、Codex 运行时和 Docker 客户端。`packages/ai-adapter` 已经直接依赖 `@ai-sdk/harness`、`@ai-sdk/harness-codex`、`@ai-sdk/harness-claude-code`、`@ai-sdk/harness-pi`、`@ai-sdk/harness-ai-sdk` 和 `@anthropic-ai/claude-agent-sdk`。其源码已将 Codex、Claude、Pi、AI SDK 和 DSH 注册为可选 harness，Runner 通过 `HarnessRuntime` 启动这些 alternative harness。`@ai-sdk/harness` 的锁文件依赖还包含 `@workflow/core`、`@workflow/world` 和 `@vercel/oidc`，但当前工作区没有显式的 `@vercel/sandbox` 或 `@workflow/world-postgres` 依赖。[AI adapter package.json](../../packages/ai-adapter/package.json#L54-L68) [harness registry](../../packages/ai-adapter/src/registry.ts#L1-L71) [harness child dispatch](../../apps/runner/src/harness/child.ts#L114-L145) [Claude session](../../packages/ai-adapter/src/claude-session.ts#L1-L98) [workspace sandbox](../../packages/ai-adapter/src/workspace-sandbox.ts#L84-L97) [API package.json](../../apps/api/package.json) [Runner package.json](../../apps/runner/package.json)

这里的 `workspace-sandbox` 是在现有 Worker 内执行工具的本地后端，源码明确把它标成 tool backend 而不是 security boundary。现有项目已经有 Vercel AI SDK harness 接入，但没有证据表明已经接入 Vercel 托管 Workflows、Vercel Sandbox 或 Postgres World。[workspace sandbox boundary](../../packages/ai-adapter/src/workspace-sandbox.ts#L84-L97) [pnpm lock harness dependencies](../../pnpm-lock.yaml#L13120-L13170)

项目工程规则要求先验证 Codex app-server 的原生协议，不复制其生命周期、重试或执行策略。研究结果因此把第三方 Agent SDK 视为独立 harness 选择，把 Sandbox/compute provider 视为可以沿现有 WorkerProvider 边界接入的基础设施。[项目技术边界](../../AGENTS.md)

## Vercel

### Sandbox

**官方事实**

- 每个 Sandbox 运行在 Firecracker microVM 中，拥有独立 kernel、filesystem 和 network namespace。Vercel 提供 JavaScript/TypeScript SDK、Python SDK 和 CLI，可从管理镜像或自定义 OCI 镜像启动。[V1](https://vercel.com/docs/sandbox)
- Sandbox 支持命令执行、文件、端口、快照、Drive、生命周期 Webhook、多 Agent Linux user 和网络策略。网络策略默认是 `allow-all`，也可以使用 `deny-all` 或用户定义的 allowlist。凭据代理可以在不把长期凭据放进 Sandbox 的情况下转发请求。[V1](https://vercel.com/docs/sandbox) [V8](https://vercel.com/docs/sandbox/concepts/firewall)
- 持久 Sandbox 默认开启。停止时自动保存文件系统，按名称取回后可以自动恢复新的 session。自动快照默认有保留期，持久化会产生单独的 snapshot storage 费用。[V9](https://vercel.com/docs/sandbox/concepts/persistent-sandboxes)
- Sandbox 运行状态和 CPU、内存可以在 Vercel Observability 中查看。等待模型或网络时不计 Active CPU，但运行中的 provisioned memory 仍按产品规则计费。[V1](https://vercel.com/docs/sandbox) [V5](https://vercel.com/docs/observability)

**对 LinkSense 的边界**

它可以承载一个完整的 LinkSense Worker 镜像和其中的 Codex app-server。它不能直接替代 LinkSense API 的 owner authorization、conversation persistence、event projection、event outbox 或 BullMQ recovery。Vercel Sandbox 的 SDK 调用发生在 Controller 或独立的 Provider 服务中，Codex app-server 仍应在 Sandbox 内通过 stdio 运行。

**适配成本与工作面**

适配成本为中高，主要工作面如下。

1. 在 `WorkerProvider` 注册 `vercel-sandbox`，把 `WorkerInstance.id` 映射为 Sandbox name/id，把 `endpoint` 映射为经过授权的端口 URL，并保存 session、区域、运行时 revision 和租约状态。
2. 把 `prepareOwnerFilesystem` 从宿主路径操作改为 Sandbox 文件上传、Drive 或其他持久存储。当前代码要求 owner home、control、managed agents、workspace 和 outbox 有明确的宿主路径，不能只把一个远程 URL 填进 `WorkerInstance`。
3. 为远程 Worker 增加健康探测、端口访问、断线重连、自动 resume、snapshot 过期和 stop/release 的幂等处理。每次恢复都要重新 probe，不能假设旧的 PID、stdio 或 HTTP connection 仍然有效。
4. 重新设计凭据和网络策略。模型 API、LinkSense internal API、MCP、包仓库和对象存储需要最小 allowlist，长期 token 应走 Vercel credential brokering 或 LinkSense 的短期代理。
5. 保留 LinkSense 的事件 outbox 和 turn identity。Sandbox lifecycle Webhook 只能作为 placement 状态通知，不能替代 conversation event persistence。

**未确认项**

当前没有验证 Vercel 账户计划、区域、Sandbox session 上限、端口访问方式、OIDC token 在 LinkSense 自托管 Controller 中的获取方式、Vercel Secure Compute 与内部数据库的网络可达性、镜像中 Codex 所需的权限，以及真实成本。需要一个最小的 `create → start worker → health probe → run one turn → stop → resume` 实验后才能接受 Provider。

### Daemons

**官方事实**

Vercel Daemons 是从 Dockerfile 或 Containerfile 部署的连续后台 Worker。它们不接收入站流量，按区域运行手动配置的实例数，实例退出或崩溃时会被重启。当前文档标为 Public Beta，Preview 和 Development 不启动，Beta 期间本地存储是 ephemeral。[V2](https://vercel.com/docs/daemons)

Vercel 明确把 Daemons 用于 BullMQ、Celery、Sidekiq、Kafka、Redis 或 Vercel Queues 的 pull consumer，把 Functions 用于 HTTP，把 Sandbox 用于不可信代码隔离。[V10](https://changelog.vercel.com/docs/background-workers)

**对 LinkSense 的边界**

Daemons 可以承载一个 LinkSense API background worker 或队列消费者，不能自然承载每个 owner 独立的 Sandbox worker。它不提供 LinkSense 当前所需的 per-owner filesystem、内部 HTTP endpoint 和 Codex app-server session identity。

**适配成本与未确认项**

适配成本为高，涉及将当前 Compose、API、Runner、Redis、PostgreSQL、MinIO 和 worker image 的部署边界拆分到 Vercel 服务和外部基础设施。需要确认 daemon 到自托管 Redis/PostgreSQL 的网络、实例重启期间的 graceful shutdown、固定实例数带来的容量策略、临时磁盘限制和 Beta 资格。它适合作为后续部署宿主研究，不适合作为第一个 Sandbox Provider。

### Workflows 与 WorkflowAgent

**官方事实**

Vercel Workflows 保存 run state 和 event log，通过 Queues 调度 Function 中的 workflow/step 代码，并在 Dashboard 展示运行。Workflow SDK 是开源库，支持 Local World 和其他 World adapter。官方建议把跨崩溃和部署仍需保留结果、长时间等待或审批的任务放在 Workflows，把独立可重试的工作放在 Queues。[V3](https://vercel.com/docs/workflows)

`WorkflowAgent` 会把 AI SDK agent loop 放在 Workflow 中，模型调用成为 durable step，标记为 `'use step'` 的工具可以重试。Vercel 的 `durable-harness` 还可把 Codex、Claude Code、Pi 或 OpenCode 会话接到 Workflow 的持久化执行设施。[V3](https://vercel.com/docs/workflows)

### HarnessAgent V2 的 World

AI SDK 的 V1→V2 迁移文档明确说明，V2 已把 `HarnessAgent` 的持久化能力放进 `World`。生产式调用需要为 Agent 提供稳定 `id` 和 durable `world`，每个 session 只需保存 `{ sessionId, sandboxId, runId }`，之后用 `agent.createSession({ sessionId, sandboxId, runId })` 重新连接。旧 V1 的 `resumeFrom`、`continueFrom` 和手动 `detach` 状态不能交给 V2 adapter 恢复。[V15](https://ai-sdk.dev/docs/ai-sdk-harnesses/migrating-from-v1-to-v2)

当前 LinkSense 的 `packages/ai-adapter/src/harness-v2-session.ts` 仍然读取 `resumeFrom`，每个 turn 创建新的 `HarnessAgent`，在完成后调用 `agent.exportCheckpoint({ session, evict: true })`，再由 `session-history.ts` 把 checkpoint 和 Codex/Claude transcript 写入文件。现有代码因此使用的是官方 V2 的**非 durable checkpoint API**，还没有使用 `world + id + runId` 的原生 durable 模式。这个差异可以作为独立的低风险 PoC 评估，但不能直接删除当前 history 文件、native transcript 或 LinkSense 事件持久化，因为这些内容还承担 API replay、权限和审计职责。

官方 AI SDK Harness 示例使用 `@ai-sdk/harness`、`@ai-sdk/harness-ai-sdk`、`@ai-sdk/sandbox-vercel` 和 `@workflow/world-local`。AI SDK harness 本身默认不提供 shell 或文件工具，工具仍由应用显式配置，模型凭据留在 host/browser，不进入 sandbox。[V16](https://ai-sdk.dev/providers/ai-sdk-harnesses/ai-sdk)

**对 LinkSense 的边界**

`World` 可以替换当前 HarnessAgent session checkpoint 的存储和跨进程恢复协调，但它不是 Worker sandbox，也不提供 LinkSense 的 owner authorization、model lease、privacy masking、native transcript 归档或 API event projection。Vercel Sandbox 可以替换执行隔离层，World 可以替换一部分 durable session 层，两者必须作为独立 Provider 边界验证。

官方的 Postgres World 是 self-hosted reference backend。它把 runs、steps、events、hooks 和 stream chunks 存进 PostgreSQL，用 Graphile Worker 做 job queue，要求长驻服务器在启动时调用 `start()`。官方明确说它没有默认的 HTTP route authentication，默认不加密 run data，也没有为 scale 或 security 调优。生产部署必须自行限制 workflow routes，准备 run pinning、recovery、retention、encryption，并为每个应用使用独立 database 和 worker，因为启动时会恢复该存储中的所有 open sessions。[V12](https://workflow-sdk.dev/worlds/postgres) [V13](https://workflow-sdk.dev/worlds/postgres-production) [V14](https://domains.vercel.com/docs/agent-harnesses/self-hosting)

**对 LinkSense 的边界**

当前 LinkSense 已经有 BullMQ、Redis lease、Prisma turn 状态、事件 outbox 和专门的任务恢复调度器。把所有 turn 迁移到 Workflow 会引入第二套事件日志、step retry 和 run state，并可能重复或改变 Codex app-server 的原生恢复语义。`WorkflowAgent` 也不是一个只替换队列的库，它会改变 Agent loop 和工具执行边界。

**适配成本与未确认项**

将 Workflows 用于新的业务长流程，适配成本为中。将它用作现有 Codex turn 的主执行器，适配成本为高，且需要先证明原生 app-server 无法提供目标能力并获得明确授权。若选择 Postgres World，LinkSense 需要额外承担 Graphile Worker、长驻 runtime、route edge restriction、run pinning、encryption、retention 和独立 storage/worker 的运维面，不能把“可自托管”理解成现有 PostgreSQL 和 BullMQ 可以无配置复用。仍需验证旧 deployment 的 run skew、幂等副作用、流重连去重、敏感数据留存、审批权限以及 Workflows 与现有 API authorization 的组合方式。

### Queues

**官方事实**

Vercel Queues 的 topic 是 durable append-only log，consumer group 有独立位置。消息以 lease 隐藏，超时或 consumer 失败会重试。官方保证 at-least-once delivery，要求消费者幂等。官方还说明 topic TTL 可设为 60 秒到 7 天，发布在三个可用区同步后才确认，Queues 本身没有内置 DLQ。[V4](https://vercel.com/docs/queues/concepts)

Queues 支持 push 和 poll。Poll mode 可以从 Vercel 之外的服务器消费，队列的观察页面面向 throughput、message age、retry 和 consumer group 性能。[V11](https://vercel.com/docs/queues/poll-mode) [V6](https://vercel.com/docs/queues/observability)

**对 LinkSense 的边界**

它可以作为非 turn 任务、Agent event fan-out 或远程 provider dispatch 的队列。现有 BullMQ 已经承载维护、自动化、知识处理和任务恢复，替换单个队列需要保留 job schema、idempotency、failure retention、管理员重试和 Redis/数据库 lease。不能把 Vercel Queues 的重复投递当成 turn 重放授权，TaskRecoveryScheduler 的现有约束仍然有效。

**适配成本与未确认项**

单个非核心队列的适配成本为中。替换任务恢复或 Codex turn dispatch 的适配成本为高。需要确认 region/data residency、消息留存费用、最大 payload、delivery limit、没有内置 DLQ 后的运维流程、poll worker 到 LinkSense 私网的连通性和跨部署 idempotency key 设计。

### Observability

Vercel Observability 提供日志、请求 trace 和可查询指标。官方列出的 tracked events 包含 Function invocation、External API request、AI Gateway request 和 Custom Metrics。Workflows 展示 run state 和 events，Queues 提供消息年龄、吞吐和重试观察，Sandbox 还提供 CPU 和内存使用。[V5](https://vercel.com/docs/observability) [V3](https://vercel.com/docs/workflows) [V6](https://vercel.com/docs/queues/observability) [V1](https://vercel.com/docs/sandbox)

这可以补充 LinkSense 的 Pino、Runner health 和 event outbox，但不能自动理解 `conversationId`、`projectionTurnId`、`capabilityGeneration` 或 LinkSense 的隐私屏蔽契约。适配成本为中，需要显式传递 request id、worker id、owner scope 和 turn identity，并验证模型输入、工具参数和事件 payload 没有进入不应保留的第三方 telemetry。

## OpenAI

### Responses API background mode

OpenAI Responses API 的 background mode 可以异步运行长请求和多步 Agent run。应用提交 `background: true` 后保存 response id，通过 retrieve 轮询，或使用 webhook 获知完成；文档也描述了 continuation id 和 completion window。[O1](https://developers.openai.com/api/docs/guides/background)

这解决的是模型请求的异步等待和服务端处理窗口，不提供 LinkSense Worker 的文件系统、端口、进程、owner workspace 或 event outbox。对 LinkSense 的适配成本为低到中，前提是只把它作为模型调用后端。若想替代 Codex app-server 的 turn loop，成本为高，而且会改变 native Codex protocol、tool approvals、MCP 和事件映射。

未确认项包括 background mode 的项目限额、数据保留、区域、webhook 重试合同、长流程中的工具副作用幂等和与 LinkSense 现有模型 gateway/privacy masking 的组合。

### Agents SDK Sandbox Agents 与 tracing

OpenAI Agents SDK 的 Sandbox Agents 为 Agent 提供文件、命令、包、端口、产物和可恢复 workspace。应用仍负责 harness，SDK 提供 Sandbox client 和 Runner 选项。官方区分了不需要 workspace 的普通 Agent、短时 hosted shell 和需要持久 filesystem 的 Sandbox Agent。[O2](https://developers.openai.com/api/docs/guides/agents/sandboxes) [O3](https://openai.github.io/openai-agents-js/guides/sandbox-agents/)

Agents SDK 内建 tracing，可以记录 model calls、tool calls、handoffs、guardrails 和自定义 span，并在 OpenAI Traces dashboard 查看。SDK 可关闭 tracing，也有敏感数据配置。[O4](https://openai.github.io/openai-agents-python/tracing/) [O5](https://developers.openai.com/api/docs/guides/agents/integrations-observability)

**对 LinkSense 的边界**

OpenAI Sandbox Agent 是另一套 Agent harness，不是一个只实现 `WorkerProvider.acquire()` 的远程 sandbox API。当前项目已经通过 `@ai-sdk/harness-codex` 提供一个 Codex alternative harness，但这不是 OpenAI Agents SDK。若在现有 Worker 内把 Agents SDK 当作额外 harness，需要新增事件映射、授权、审计、workspace projection 和 session persistence。若用它替换 Codex，必须重新验证全部 Codex turn、MCP、审批、恢复和事件契约。[现有 Codex harness adapter](../../packages/ai-adapter/src/codex-session.ts#L130-L250)

适配成本为中高。作为单独实验 harness 可以隔离在 Runner 之外，作为默认执行链替换则为高。未确认项包括具体 hosted sandbox provider、平台数据留存和区域、Trace 中敏感字段控制、Windows 本地 provider、Sandbox Agent 的版本成熟度以及与现有 Codex thread 的迁移方式。

## Anthropic

### Managed Agents 与 self-hosted sandbox

Anthropic Managed Agents 提供 Anthropic 托管的每 session Linux container，也提供 self-hosted sandbox。Self-hosted 模式中，Anthropic 运行 Agent loop，用户基础设施上的 worker 从 work queue claim session，执行 bash/file tool，再把结果传回 Anthropic。官方建议生产中为每个 session 启动独立 container 或 VM，并说明 Cloudflare、Daytona 和 Modal 都有对应 provider guide。[A1](https://platform.claude.com/docs/en/managed-agents/choosing-an-environment) [A2](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes) [A3](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes-per-session)

Claude Code 本地 Bash sandbox 的官方安全说明明确写着它不是 security boundary。命令可以在批准后以 unsandboxed 模式重跑，真正限制 Claude Code 自身需要 container 或 VM。[A4](https://code.claude.com/docs/en/sandboxing)

Managed Agent 的 Session viewer 可以查看 transcript、events、tools、resources 和 usage。Agent SDK/Claude Code 也可以把 traces、metrics 和 log events 通过 OTLP 导出到自有 backend。[A5](https://platform.claude.com/docs/en/managed-agents/session-observability) [A6](https://code.claude.com/docs/en/agent-sdk/observability)

**对 LinkSense 的边界**

当前项目已经将 `@ai-sdk/harness-claude-code` 和 `@anthropic-ai/claude-agent-sdk` 接入为 Claude alternative harness。`openClaudeSession` 使用 `createClaudeCode`、`HarnessAgent` 和 LinkSense 的 `createWorkspaceSandbox`，并通过 LinkSense model gateway 注入 Anthropic credentials。这是现有 Worker 内的本地 harness 路径，与 Anthropic Managed Agents 的 cloud/self-hosted service contract 分开。[现有 Claude harness adapter](../../packages/ai-adapter/src/claude-session.ts#L1-L98) [现有 Claude dependency](../../packages/ai-adapter/package.json#L54-L68)

Anthropic 的 self-hosted worker queue 和 per-session sandbox 是一个完整的 Agent service contract。它不能透明接管 LinkSense 的 Codex app-server、conversation event projection、LinkSense JWT authorization 或 API-owned tool permissions。它适合做独立 Agent harness 或供应商对比，不适合直接嵌入当前 Codex WorkerProvider。

适配成本为中高，作为独立 harness 需要实现 session-to-owner mapping、工具结果清洗、权限和网络策略。作为默认执行引擎替换则为高。未确认项包括 Managed Agents 的 beta 资格、托管服务和 self-hosted service 的授权方式、session history 的数据流和保留、每 tenant 的隔离部署、MCP tunnel 限制、worker queue reclaim 语义以及与 LinkSense 六语言和审计要求的组合。

## Cloudflare

### Sandbox 与 Agents runtime

Cloudflare Agents Sandbox 是挂在 Agent Durable Object 上的 Container，运行在独立 VM 中，不能直接读取 Agent 的 storage、environment variables 或 bindings。默认可以关闭 Internet，容器停止后文件会消失，长期任务要保存 snapshot，官方建议把 sandbox 和 durable execution 或 Workflows 组合。[C1](https://developers.cloudflare.com/agents/tools/sandbox/) [C2](https://developers.cloudflare.com/sandbox/concepts/)

Cloudflare Agents runtime 每个 Agent 对应一个 Durable Object，Lifecycle 负责启动、请求/WebSocket dispatch、durable job queue 和单个 alarm，Observability 记录 model calls、tool runs 和 approvals。[C3](https://developers.cloudflare.com/agents/runtime/)

Cloudflare Workflows 提供 step persistence、自动重试、外部事件等待和状态恢复，官方文档说明事件最长可等待一年，并提供 workflow status、pause、resume、terminate 和 restart。[C4](https://developers.cloudflare.com/agents/concepts/workflows/)

Cloudflare Queues 默认 at-least-once，支持 retries、max retries 和 DLQ。批次中的一个消息失败时，未显式 ack 的消息会一起重新投递。[C5](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) [C6](https://developers.cloudflare.com/queues/configuration/batching-retries/)

**对 LinkSense 的边界**

Cloudflare 方案包含 Worker、Durable Object、Container、SQLite migration、R2/snapshot 和网络 handler。当前 LinkSense 是 Fastify + Node + PostgreSQL + Redis + MinIO + Docker 的服务体系，直接采用 Cloudflare Agents 不是一个 Provider 级别的小改造。只把 Cloudflare Container 当外部 Sandbox，则仍要建设 Worker gateway、身份映射、远程文件传输、端口和 snapshot 管理。

适配成本为高。它适合 Cloudflare-first 的新部署或独立远程执行网关，不适合先替换现有 Docker Provider。未确认项包括 Container 镜像中 Codex app-server 的兼容性、端口暴露和访问控制、snapshot restore 的时延、R2 数据边界、每 Agent/tenant 的资源限额、Cloudflare Workers Paid 计划和 LinkSense 私网数据库访问。

## Modal

**官方事实**

Modal Sandbox 用 gVisor container 或硬件虚拟化 microVM 执行不可信代码，提供 Python、JavaScript 和 Go SDK、`exec`、Image、Volume、Tunnel、readiness probe 和生命周期状态。Sandbox 默认最大生命周期为 5 分钟，可配置到 24 小时，超过时长应使用 filesystem snapshot 或其他持久化能力。[M1](https://modal.com/docs/guide/sandboxes) [M2](https://modal.com/docs/guide/sandbox-lifecycle)

Modal Sandboxes 默认是 ephemeral，也可以使用 persistent sandbox、filesystem snapshot、memory snapshot 或 Volume。Persistent Sandbox 面向跨多次 pause/resume 的 background agent 和 preview server。[M3](https://modal.com/docs/guide/sandbox-persistence)

Modal Function 的 `spawn` 可以作为异步 job queue，平台负责扩展，Function 支持 retries。官方还提供 CLI/SDK 的 info、stats、metrics、calls、requests、logs，以及通过 OTLP 导出 audit logs、Function logs 和 container metrics。[M4](https://modal.com/docs/guide/job-queue) [M5](https://modal.com/docs/guide/retries) [M6](https://modal.com/docs/guide/programmatic-observability) [M7](https://modal.com/docs/guide/otel-integration)

**对 LinkSense 的边界**

Modal 适合把高 CPU/GPU 或短生命周期代码执行迁移出去。它可以实现一个远程 WorkerProvider，但要处理远程 endpoint/tunnel、owner workspace、文件和凭据同步、Sandbox timeout、snapshot、resume、process logs 和 event callback。Modal 的 job queue 与 retry 不是 LinkSense 的 Codex turn recovery contract。

适配成本为中高。若只做独立代码执行任务，成本较低。若让它承载完整 LinkSense Worker，需要验证 Node/Go SDK 的生产可用性、入站连接、长驻进程、网络策略和资源限额。当前官方页面没有被本轮资料证明为通用跨步骤 durable workflow engine，不能把 Function retry 或 Sandbox snapshot 直接等同于 Workflow。

## E2B

**官方事实**

E2B 提供按需 Linux VM Sandbox、Template、文件和命令 API、网络规则、端口和 pause/resume。完整 pause 会保存 filesystem、memory、running processes 和 loaded variables，resume 后可以重新连接 Sandbox 和命令。暂停期间不消耗 compute，默认可一直保留，也可以设置 paused retention。[E1](https://docs.e2b.dev/) [E2](https://docs.e2b.dev/sandbox/persistence) [E3](https://docs.e2b.dev/use-cases/coding-agents)

E2B 的 coding-agent 示例要求应用自己保存 Sandbox ID、PID 和 agent session ID，处理断线后重连、结果文件和 pause 期间丢失的外部连接。这些约束与远程 Worker 的 lease 和 reconnect 设计直接相关。[E3](https://docs.e2b.dev/use-cases/coding-agents)

E2B 文档和 changelog 记录了 lifecycle events、webhooks、dashboard 以及 pause/resume mode。它们能说明 Sandbox 状态变化，但 Agent trace、模型 token 和 LinkSense 事件仍需要应用自己记录。[E4](https://docs.e2b.dev/changelog)

**对 LinkSense 的边界**

E2B 的 process semantics 和 full pause 最接近当前 Worker 需要的长驻 app-server。它可以作为远程 WorkerProvider 候选，Provider 负责 Sandbox ID、模板 revision、内部 endpoint、PID/command reattach、暂停和恢复。LinkSense 仍需保留 API-owned event outbox、conversation state、authorization 和敏感数据 masking。

适配成本为中高。需要新增远程文件/Drive 策略、健康 probe、长命令输出持久化、pause 后重新连接、envd unresponsive 的失败分支、credential egress 和租户隔离。未确认项包括区域和配额、入站端口认证、BYOC/self-host 选项、pause snapshot 的一致性边界、私有包和内部 API 的凭据代理、服务稳定性和费用。

## Daytona

**官方事实**

Daytona 的架构明确拆分 API/control plane、Sandbox manager、snapshot builder、compute plane runners、sandbox daemon、snapshot store 和 volumes。Runner 轮询控制面作业并执行创建、启动、停止、销毁、调整和备份。每个 Sandbox 有独立 Linux namespaces 和专用 vCPU、RAM、disk，daemon 提供文件、Git、process、code execution、computer use、log streaming 和 terminal。[D1](https://www.daytona.io/docs/en/architecture/)

Daytona 支持 Started、Stopped、Paused、Archived、Deleted 生命周期，auto-stop、auto-pause、auto-delete 和 wall-clock TTL。VM sandbox 可以 pause/resume，hot snapshot 可以保留文件系统和内存，fork 可以复制运行中的进程状态。[D2](https://www.daytona.io/docs/en/sandboxes/) [D3](https://www.daytona.io/docs/en/persistence/)

Daytona 的 process module 支持 shell、代码解释器、持久 session、后台长进程和实时日志。OpenTelemetry collection 可以分别导出 SDK control path 和 Sandbox 内的 traces、logs、metrics、HTTP spans。[D4](https://www.daytona.io/docs/en/process-code-execution/) [D5](https://www.daytona.io/docs/en/observability/otel-collection/)

**对 LinkSense 的边界**

Daytona 是候选中最接近“控制面 + Runner + Sandbox daemon”的基础设施。Hosted Daytona 可以作为远程 Provider，self-hosted Daytona 则更像替换 LinkSense 当前一部分 worker control plane。LinkSense 仍需决定 owner workspace 是 Daytona Volume、外部 MinIO 还是同步目录，并把 Daytona 的 lifecycle 事件映射到 WorkerInstance，而不是把 Daytona session 直接当作 conversation state。

适配成本为中高。Hosted Provider 需要 SDK、endpoint、session、文件、权限和 telemetry 适配。Self-host 还要承担 API、PostgreSQL、Redis、runner、snapshot registry、S3 storage、升级和安全运维。未确认项包括 Daytona v2 与当前 API 的稳定接口、托管和 self-host 的许可、sandbox class 与 Codex 镜像兼容性、proxy token/HTTP/WebSocket 入口、volume 数据边界和多租户隔离。

## Durable execution 与自托管控制面候选

### Temporal

Temporal 把工作流状态、步骤结果、定时器和消息写入 Event History，Worker 发生崩溃后由另一个 Worker 重放历史并从已完成步骤继续。[T1](https://docs.temporal.io/temporal) [T2](https://docs.temporal.io/durable-execution)

它适合替换或扩展 LinkSense 的任务编排、恢复和跨服务长流程。Temporal 本身不提供 Linux Sandbox、远程 workspace 或 Codex app-server 隔离。接入当前 turn 主路径会引入新的 Workflow/Activity 语义和重试边界，必须保持 Codex 原生事件和副作用幂等，暂不列为第一批替换目标。

### OpenSandbox

OpenSandbox 是自托管的 Agent Sandbox control plane，提供多语言 SDK、OpenAPI 生命周期协议、可插拔的容器和 microVM runtime，以及命令、文件、终端、代码解释器和 outbound network security data plane。[O1](https://github.com/opensandbox-group/OpenSandbox) [O2](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/architecture/index.md)

它适合作为 LinkSense 的厂商中立 SandboxProvider 研究对象，尤其适合希望把运行时留在自有基础设施的部署。代价是 LinkSense 仍需运营控制面、runtime backend、镜像、网络、存储、升级和多租户安全。它没有消除 WorkerProvider、workspace transport、lease 或事件审计这些产品边界。

## 横向对照

| 方案 | Sandbox | Runner/queue | Durable execution | Observability | 适配 LinkSense 的判断 |
| --- | --- | --- | --- | --- | --- |
| [Vercel Sandbox](https://vercel.com/docs/sandbox) | Firecracker microVM、持久文件、网络策略、快照 | Sandbox 不是 Daemon。Daemon 是持续后台容器 | Workflows 与 Queues 分离提供 | Vercel logs/traces/metrics、Sandbox CPU/memory、Workflows/Queues dashboard | 只作为显式外部 Provider，默认自部署发行版排除 |
| [Vercel Daemons](https://vercel.com/docs/daemons) | 容器运行宿主，不提供 per-owner sandbox | 固定实例、pull worker、重启，Beta 期间 ephemeral disk | 自身不做 step-level durable execution | Runtime logs，Observability Plus 指标 | 适合托管 API/queue consumer，不是 worker sandbox |
| [Vercel Workflows/Queues](https://vercel.com/docs/workflows) | 不提供 OS sandbox 本身 | Queues topic、consumer group、push/poll | Workflows event log、step retry、wait/approval | Workflow/Queue dashboard | 适合新增业务长流程，不能无证据替换 Codex turn |
| [OpenAI Agents SDK](https://developers.openai.com/api/docs/guides/agents/sandboxes) | Sandbox client 绑定 Agent harness，支持 workspace、commands、ports、snapshots | Runner 负责 Agent loop，非通用 queue service | Responses background mode 只覆盖异步请求。Agents SDK 需外部状态编排 | Agents tracing/Traces dashboard | 作为独立 harness 研究，不是现有 Codex Provider 的透明替换 |
| [Anthropic Managed Agents](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes) | 托管 container 或 self-hosted worker + sandbox | Anthropic work queue 和 per-session worker | Session/history 由 Managed Agents 服务维护 | Session viewer、OTLP telemetry | 参考 per-session worker 模型，替换 Codex 成本高 |
| [Cloudflare Agents/Sandbox](https://developers.cloudflare.com/agents/tools/sandbox/) | DO 绑定 Container，独立 VM，停止后文件需 snapshot | DO durable job queue、Queues、Workflows | Workflows step persistence、retry、event wait | Agent traces、diagnostics、Workflow tracking | Cloudflare-first 架构可行，当前 Node/Postgres/Redis 体系迁移重 |
| [Modal](https://modal.com/docs/guide/sandboxes) | gVisor 或 microVM，Volume、snapshot、Function queue | `spawn` job queue、Function autoscale/retry | Sandbox persistence 与 Function retry，未由本轮资料确认通用 workflow | CLI/SDK metrics/logs、OTLP | GPU/计算任务合适，完整 Worker 需 tunnel、文件和 lease 适配 |
| [E2B](https://docs.e2b.dev/sandbox/persistence) | Linux VM、Template、完整 pause 保存内存和进程 | Sandbox API 和 lifecycle events，不是通用 durable queue | pause/resume filesystem+memory，应用管理 Agent session | events/webhooks/dashboard，Agent trace需自建 | process semantics 贴近远程 Worker，需补事件与远程 workspace |
| [Daytona](https://www.daytona.io/docs/en/architecture/) | Container/VM、runner、daemon、snapshot、volume、fork | 控制面 runner poll jobs，Toolbox process sessions | lifecycle、pause/resume、hot snapshot，未视作业务 workflow | SDK 与 sandbox OTLP traces/logs/metrics | Runner 形态最接近 LinkSense，self-host 运维面较大 |
| Temporal | 不提供 Sandbox | 独立 Workflow/Activity Worker | Event History、重放、Activity retry、signal/timer | Web UI、Event History、Tracing integrations | 适合任务编排层，不能替换 WorkerProvider |
| OpenSandbox | 容器和 microVM runtime 可插拔 | 自托管 lifecycle control plane 与 data plane | 不提供通用业务 durable execution | 需结合自身 control plane 和 telemetry | 厂商中立 Sandbox 候选，运维面最大 |

## 建议的验证顺序

以下是研究结论对应的验证顺序，不是产品接入授权。

1. 先在当前 Docker Provider 上验证完整 LinkSense Worker 镜像，再评估 OpenSandbox 或 Daytona 的自部署形态，测试健康探测、端口认证、文件投递、Codex app-server 初始化、单 turn、事件 outbox 和 stop/resume。Vercel Sandbox 只在决定提供外部 Provider 时单独验证。
2. 用一个新的 `WorkerProvider` 测试 contract，不改现有 Docker 和 local-process。测试 provider 重复 acquire、controller 重启后 discover、snapshot 过期、远程网络失败、worker release 重试和旧 endpoint 失效。
3. 只为一个非 Codex 的后台 job 评估 Vercel Queues 或 Cloudflare Queues，记录 duplicate delivery、失败保留、区域、费用和运营告警。不要从 turn recovery 开始迁移。
4. 若确有跨系统长流程，再单独验证 Vercel Workflows 或 Cloudflare Workflows 的 idempotency、approval、stream reconnect、旧 deployment 恢复和数据留存。保留 LinkSense 原生 Codex turn。
5. 将 Vercel、OpenAI、Anthropic 的 trace 与 LinkSense request id、owner scope、conversation/turn id 做最小关联，先验证敏感字段清洗，再决定是否引入第三方托管 telemetry。

## 未确认项总表

- 各平台当前账户计划、区域、价格、配额、数据保留和 beta/preview 资格。
- 远程 Sandbox 如何安全地访问 LinkSense internal API、PostgreSQL、Redis、MinIO、模型 gateway 和私有包仓库。
- 远程 Worker 的 inbound HTTP/WebSocket 认证、端口寿命、连接断线和 resume 后 endpoint 变化。
- 文件系统、挂载卷、snapshot、memory restore 与 LinkSense event outbox、workspace cleanup 的一致性。
- 远程 provider 的租户隔离、凭据代理、网络 allowlist、审计和敏感数据清洗。
- 第三方 Agent harness 对 Codex native protocol、MCP、审批、steer、interrupt、compaction、history upgrade 和事件语义的兼容性。
- 在没有真实账户和最小端到端实验前，不能把任何平台文档的“支持”写成 LinkSense 已经可用，也不能把单元测试写成真实 Sandbox acceptance。


## 补充调研：Vercel 托管基础设施的开源边界与精简 AI Gateway

本节针对“如果 Vercel 的托管服务开源，能否部署到 LinkSense 自己的服务器”补充核对，重点是 AI Gateway。结论基于 Vercel 官方文档、Vercel 官方 GitHub 仓库和 npm 包说明。没有创建 Vercel 资源，也没有做真实账户或生产流量实验。

### 结论先行

1. **AI SDK 的库和 Gateway provider 是公开代码，Vercel AI Gateway 服务端不是官方自托管产品。** Vercel 官方把 AI Gateway 描述为托管 API `https://ai-gateway.vercel.sh`，应用可以从任意云或本地环境调用，但仍需 Vercel 账号和 Gateway 凭据。[AI Gateway 文档](https://vercel.com/docs/ai-gateway#use-ai-gateway-from-any-cloud-or-language)
2. **Vercel 自己的比较文章明确将 AI Gateway 定义为 managed rather than self-hosted。** 这不是“缺少 Docker 示例”这么简单，而是路由、凭据、预算、计费、故障切换和请求日志这些控制面由 Vercel 托管。[Vercel 的开源 AI Gateway 对比](https://vercel.com/i/open-source-ai-gateways#how-vercel-ai-gateway-compares-on-ops-edge-and-reliability)
3. **`@ai-sdk/gateway` 的 `baseURL` 可以改，但这只改变客户端连接地址，不会把 Gateway 服务端变成开源组件。** 该 provider 默认请求 `/v4/ai`，并向 `/language-model`、`/embedding-model`、`/image-model` 等专用路径发送 AI SDK Gateway 协议请求。[AI Gateway provider 文档](https://github.com/vercel/ai/blob/main/content/providers/01-ai-sdk-providers/00-ai-gateway.mdx#provider-instance) 只实现 OpenAI-compatible `/v1/chat/completions` 的网关不会自动兼容这些路径。
4. **LinkSense 目前已经有一套更小、且和产品权限模型绑定的 Model Gateway。** 它使用短期 lease token、owner/conversation 绑定、模型授权、隐私 masking、usage 记录、Responses/Claude/AI SDK 协议桥接和 WebSocket 处理。五种 Agent 通过 Runner 共享这条路径，新增 LiteLLM、Portkey 或 Bifrost 作为默认层会重复这些职责。

### 官方组件逐项核对

| 能力 | 官方公开内容 | 能否把完整服务部署到 LinkSense 服务器 | LinkSense 判断 |
| --- | --- | --- | --- |
| AI SDK / `@ai-sdk/gateway` | `vercel/ai` 中的 TypeScript SDK、provider 和类型 | **不能确认有官方 Gateway 服务端仓库或镜像**。官方 API 仍是托管服务 | 保留 AI SDK 协议。默认继续走 LinkSense Model Gateway，Vercel Gateway 只做可选 upstream |
| Sandbox | `vercel/sandbox` Apache-2.0 仓库中的 SDK/CLI | **不能**。仓库说明 Sandbox 内部使用 Vercel Firecracker 基础设施，SDK 需要 Vercel OIDC 或访问 token | Docker 保持默认。Vercel Sandbox 可做外部 Provider，不进入全自部署默认路径 | 
| Queues | `@vercel/queue` TypeScript 客户端 | **不能**。自托管 Node 可以调用客户端，但默认请求 `https://{region}.vercel-queue.com`，broker 仍由 Vercel 提供 | BullMQ 保持不变。不要因为客户端可以在自有服务器运行就把它误判为可自托管队列 | 
| Workflows | Apache-2.0 Workflow SDK、World 接口和 `@workflow/world-postgres` | **可以，属于 reference implementation**。Postgres World 支持 Docker、VM、Kubernetes 或其他长驻服务器 | 这是 Vercel 基础设施中最适合自托管的一层，但要独立处理 route auth、加密、retention、run pinning 和长驻 worker | 
| Daemons | Vercel 的容器后台进程部署能力 | **不能**。它是 Fluid Compute 上的 Vercel 托管运行宿主，应用只提供镜像和配置 | LinkSense 继续用自己的 supervisor、Docker 和 BullMQ | 
| Fluid Compute | Vercel Functions 的执行和扩缩容模型 | **不能**。这是 Vercel 平台 runtime，不是可部署的独立 runtime 项目 | 保留 Fastify、Runner 和 Docker 的自部署运行模型 | 
| Blob | `@vercel/blob` SDK 和 Vercel Blob 存储服务 | **不能**。外部服务器可以持 token 访问 Blob，但对象存储和 CDN 仍是 Vercel 服务 | MinIO 继续作为自托管默认对象存储 | 
| Observability | Vercel Dashboard、日志、trace、metrics，以及 OpenTelemetry/AI SDK telemetry | **Dashboard 不能自托管**。OpenTelemetry 数据可以导向自有后端 | 先用 Pino、OpenTelemetry Collector、Prometheus/Grafana 或 Langfuse 等自有后端，不引入 Vercel Dashboard 绑定 | 

官方 Workflow SDK README 说明，Vercel 托管存储、队列、扩缩容和观测是平台能力，非 Vercel 部署应使用 Postgres backend 或自定义 World。[Workflow SDK](https://github.com/vercel/workflow#run-anywhere) Postgres World 页面又明确标注它是 self-hosted reference world，并要求自行管理认证和 HTTP route 限制。[Postgres World](https://workflow-sdk.dev/worlds/postgres)

### AI Gateway 的“精简版”应该怎么理解

Vercel AI Gateway 的服务端能力可以拆成两部分。

**可以复用的公开协议层**

- AI SDK 的 provider 接口、模型规格和流式协议。
- `createGateway({ baseURL, apiKey })` 的客户端形状。
- OpenAI、Anthropic 等 provider adapter 和 AI SDK 的统一类型。
- 请求中的 model、stream、tool、usage 和 provider metadata 结构。

**不能从公开 SDK 中直接得到的 Vercel 控制面**

- Vercel provider credential vault 和 BYOK 管理。
- Vercel 的模型目录、provider order、fallback、budget、quota 和 billing。
- Gateway request logs、成本报告和 Vercel Observability 关联。
- Gateway 侧的 session affinity、ZDR/provider policy 和托管级 circuit breaker。

所以 LinkSense 可以实现一个**自己的兼容网关**，但不能把它称为“自托管 Vercel AI Gateway”。它应该被称为 LinkSense Model Gateway，并明确复用 AI SDK 协议。

### LinkSense 当前实现已经覆盖的范围

当前 Runner Model Gateway 已有 AI SDK language-model 路径 `/v4/ai/language-model` 和 `/v1/v4/ai/language-model`，并在请求前读取 `ai-language-model-id`、校验 lease、授权模型，再交给 upstream provider。[Model Gateway 路径与 lease](/Users/bryceloskie/c/linksense/apps/runner/src/model-gateway/model-gateway.ts#L108-L165) [AI SDK 请求处理](/Users/bryceloskie/c/linksense/apps/runner/src/model-gateway/model-gateway.ts#L1403-L1485)

该 Gateway 的 token 在 Runner 内按 lease 生成并在 release 时撤销，lease 中包含 owner、conversation、provider、model、pricing、tool policy、memory extraction 和 privacy masking 上下文。[Lease 生命周期](/Users/bryceloskie/c/linksense/apps/runner/src/model-gateway/model-gateway.ts#L424-L520)

AI SDK Harness 已把 Runner 发出的 Gateway URL 和短期 token 注入 `AI_GATEWAY_BASE_URL`、`AI_GATEWAY_API_KEY`。[AI SDK Harness 配置](/Users/bryceloskie/c/linksense/packages/ai-adapter/src/ai-sdk-session.ts#L48-L73) 这意味着目前五种 Agent 已有统一的自托管模型入口，不需要再增加一个独立网关服务才能支持 AI SDK。

### 第三方自托管网关只做候选，不作为当前默认依赖

| 项目 | 官方仓库证据 | 适合点 | 主要代价 | LinkSense 判断 |
| --- | --- | --- | --- | --- |
| LiteLLM | 官方文档提供 self-hosted Proxy、Docker Compose、Postgres 和 Admin UI，MIT 开源核心。[LiteLLM 文档](https://docs.litellm.ai/docs/) | Provider 数量和 OpenAI-compatible 生态广 | Python 服务、额外数据库/Redis/管理面、另一个密钥与权限系统 | 可用于外部实验，不能直接替换当前 Model Gateway |
| Portkey Gateway | 官方仓库是 MIT，支持 `npx`、Docker、fallback、retry 和多模态。[Portkey Gateway](https://github.com/Portkey-AI/gateway) | Node 生态和快速试用较方便 | 部分企业能力与 hosted/private deployment 分层，当前 2.0 仍标注 pre-release | 不作为生产基线，先做版本和安全审查 |
| Bifrost | 官方仓库 Apache-2.0，提供 Docker 镜像和 OpenAI-compatible API。[Bifrost](https://github.com/maximhq/bifrost) | Go 服务、低延迟方向、容器化简单 | 仍需验证真实模型、流式、审计和密钥生命周期，性能数字是项目方声明 | 可做性能对照实验，不作为默认依赖 |
| Agent Router（原 Envoy AI Gateway） | Agentic AI Foundation 项目，Apache-2.0，依托 Envoy/Envoy Gateway，提供 standalone 和 Kubernetes 路径。[Agent Router](https://github.com/theagentrouter/agent-router) | Kubernetes/Envoy 平台的统一路由、配额和 failover | 基础设施面明显大于 LinkSense 当前需求 | 当前规模不应引入 |

### 推荐方案

保持以下边界，已经足够满足“官方方案优先 + 全量自部署 + 不重复造基础设施”。

```text
Desktop / API / 五种 Agent
              │
              ▼
    LinkSense Model Gateway
    lease / auth / privacy / usage / protocol bridge
              │
       ┌──────┴──────────┐
       │                 │
  configured providers   optional Vercel AI Gateway upstream
```

- **默认路径**：五种 Agent 继续经 LinkSense Model Gateway 访问管理员配置的 Provider。它保持现有两种 AI Provider 逻辑、owner authorization、短期 lease、privacy masking、usage accounting 和事件关联。
- **官方 Vercel 能力**：优先采用 AI SDK provider、HarnessAgent V2、World 接口和 Postgres World。它们是可自托管的代码或协议层。
- **可选托管上游**：以后可以把 Vercel AI Gateway 配置成 LinkSense Model Gateway 的一个 upstream。Desktop、API 和 Agent 仍然只拿 LinkSense lease，不直接持有 Vercel key。
- **精简兼容层**：只有在确实需要让外部 AI SDK 应用直接使用 LinkSense 时，才补齐 `createGateway({ baseURL })` 所需的最小 `/v4/ai` surface，并先用一条 streaming language-model 回归测试证明协议兼容。不要先实现完整的 Vercel model catalog、billing、BYOK、batch、realtime、image、video 和 dashboard。

### 这次不建议做的事

- 不把 `@ai-sdk/gateway` 当成可替代 Vercel Gateway 服务端的开源包。
- 不为了“官方”把 BullMQ、Docker、MinIO 或现有 Model Gateway 换成只可访问 Vercel 控制面的客户端。
- 不把 OpenAI-compatible LiteLLM/Portkey/Bifrost endpoint 直接当成 AI SDK Gateway v4 endpoint。它们需要单独 adapter 或明确的协议兼容测试。
- 不在没有性能基线、错误注入、权限测试和五 Agent 回归前引入第二套模型路由控制面。

### 后续最小验证顺序

1. 在现有 Model Gateway 上加一个只读协议探针，确认 `createGateway({ baseURL, apiKey })` 的 `language-model` streaming 请求、401/403、模型授权、usage 和 privacy masking 都符合预期。
2. 若探针通过，再决定是否把 `@ai-sdk/gateway` 作为显式依赖。当前源码直接依赖的是 `ai` 与 Harness 包，未因这次调研添加依赖。[当前 AI adapter 依赖](/Users/bryceloskie/c/linksense/packages/ai-adapter/package.json#L54-L68)
3. 若需要更强的路由/预算能力，先在旁路环境比较 LinkSense 现有 Gateway、LiteLLM 和 Bifrost 的首 token 延迟、流式吞吐、provider failover、密钥轮换和故障恢复，再决定是否保留外部网关。

