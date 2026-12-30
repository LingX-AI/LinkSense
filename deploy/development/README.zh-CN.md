# 开发启动与环境一致性

默认的 `pnpm dev` 仍让开发应用在 Linux 容器中运行，开发、API、Runner 和 Web 构建固定使用同一 Node 基础镜像摘要，Prisma Client 在容器内生成；数据库与 Redis 复用基础 Compose 配置，任务 Worker 使用生产 Dockerfile。开发仍保留源码热更新，生产运行编译产物，因此发布前仍需执行 `pnpm build`，并通过 `pnpm dev:prod` 验收生产镜像。

## 不依赖本机 Docker 的 Host 开发模式

`pnpm dev:host` 会把 Web、API、Runner Controller 和每个用户的任务
Worker 都作为宿主机 Node.js 进程运行，不会调用 Docker。适合 Docker Desktop 或
本机 Docker Engine 负担较重时，在可信电脑上进行本地开发；不能用作生产部署模式。

Controller 会在 `LINKSENSE_USER_DATA_ROOT` 下生成 Host 专用的
`linksense-plugin-stdio` 启动器，使绑定凭据的 STDIO Plugin 与 Docker Worker 使用
相同的凭据投影。该启动器只指向当前代码目录和 Node.js 运行时，不会安装全局命令。

### 需要提前准备

- 建议使用 Node.js 24.22.3 及以上的 24.x 版本，以满足所有 Agent 的要求。
  pnpm 使用根目录 `package.json` 声明的版本。
- Python 3.12+，并且标准库 `venv` 模块可用。宿主机任务 Worker 会通过
  `python3 -m venv` 为每个用户创建虚拟环境，Windows 使用 `python -m venv`。
- 宿主机可访问且已运行的 PostgreSQL 数据库和 Redis。PostgreSQL 账号需要能够执行
  已提交的 Prisma migration，并且目标数据库需要提前创建。
- 使用 `pnpm install --frozen-lockfile` 安装仓库依赖。

启动服务无需预装任何 Agent CLI。Host 模式使用你自己准备的 PostgreSQL、Redis 和可选远程服务。

### Windows 原生开发

1. 需要执行 Bash 命令时，安装 [Git for Windows](https://gitforwindows.org/)，
   把 Git 的 `cmd` 目录加入 `PATH`，无需 WSL。
2. 在 PowerShell 中用 `python --version` 核对版本。使用 Codex 时，若只有
   `codex.cmd` 且找不到对应的原生程序，在 `.env.host` 中把 `CODEX_BIN` 设为
   `codex.exe` 的绝对路径，路径分隔符可用 `/`。
3. 将仓库和用户数据放在支持目录联接（junction）的本地 NTFS 卷上。请使用只有
   开发账号能访问的数据目录。Worker 与当前用户共享权限，文件继承 Windows ACL。
   写入时仍刷盘文件，跳过目录刷盘。

### Core 最小配置

Core 模式不启用知识库处理，因此不需要 Elasticsearch 和 Docling。开发专用的本地
文件存储适配器也可以替代 MinIO。先复制仓库内的最小模板：

```powershell
if (-not (Test-Path .env.host)) { Copy-Item deploy/development/env.host.example .env.host }
```

macOS 和 Linux 在仓库根目录执行 `cp -n deploy/development/env.host.example .env.host`。

通常只需要按本机情况调整：

- `DATABASE_URL`：宿主机可访问的 PostgreSQL URL；URL 内的特殊字符需要编码。
- `REDIS_URL`：宿主机可访问的 Redis URL，客户端支持 `redis://` 和 `rediss://`。
- 五个互不相同的 `LINKSENSE_*_SECRET` 或密钥值；模板值只适合私人本机开发。
- 如果 5273 被占用，同时修改 `LINKSENSE_DEV_WEB_ORIGIN` 和
  `LINKSENSE_DEV_WEB_PORT`。API 4000 和 Runner 4010 有对应的
  `LINKSENSE_DEV_*` 覆盖项；帮助中心目前固定使用 3001。

最小配置不要填写 MinIO、Elasticsearch 或 Docling 变量。本地对象保存在
`LINKSENSE_USER_DATA_ROOT/.object-storage`；默认根目录是仓库内的 `.data/users`。

### 选择 Agent

在初始化向导或 **系统设置 → 默认 Agent** 中选择 Agent。新建普通任务、应用会话、
开发任务、自动化任务和侧聊使用当前选择。已有任务保留原 Agent。
检测可用性不会下载软件包，单个 Agent 不可用也不会阻止其他 Agent 运行。

- Pi、Claude 和 AI SDK 使用仓库依赖。
- 选用 DeepSeek Harness 时会检查其 [Node.js 版本要求](../../packages/ai-adapter/src/dsh-bridge/package.json)，
  在 `LINKSENSE_USER_DATA_ROOT/.dsh-runtime` 安装并复用锁定版本。
- 使用 Codex 时，请将与 `apps/runner/src/codex/runtime-version.json` 一致的 CLI
  加入 `PATH`，或配置 `CODEX_BIN`。Worker 在检测或使用 Codex 时校验版本。
  公开知识库问答依赖受限的 Codex 会话，公开站点发布依赖其确认流程。

### 启动和停止

```sh
corepack enable
corepack prepare pnpm@12.25.1 --activate
pnpm install --frozen-lockfile
pnpm dev:host
```

每次启动时，脚本读取 `.env.host`，检查依赖地址和回环端口，执行
Prisma Client 生成、`prisma migrate deploy` 与可重复运行的 seed。请使用独立开发库。
Runner、API 和 Web 全部响应后才会输出就绪信息。需要帮助中心时运行
`pnpm dev:host --docs`，此时也会检查中英文帮助页面。

正常停止直接按 `Ctrl+C`，当前会话和子进程会一并退出。只有终端丢失、父进程异常
退出或已登记的子进程仍占用开发端口时，才需要执行 `pnpm dev:host:cleanup`。
Windows 清理命令通过 PowerShell 的 `Get-CimInstance` 核对已登记的进程，再用
`taskkill` 结束对应进程树。

默认地址：

- Web：`http://localhost:5273`
- API：`http://localhost:4000`
- Runner：`http://localhost:4010`
- 帮助中心（`--docs`）：`http://localhost:5273/help/`

### 可选远程服务与 Full 版本

Host 模式可以连接远程 PostgreSQL、Redis 和 S3 兼容的 MinIO。如需远程对象存储，
设置 `LINKSENSE_OBJECT_STORAGE_PROVIDER=minio` 并填写文档要求的全部 `MINIO_*`
变量。Full 版本还必须配置宿主机可访问的 Elasticsearch 和 Docling，不属于最小
配置。脚本会拒绝 `postgres`、`redis`、`minio`、`api`、`runner` 和
`host.docker.internal` 等容器专用地址，不会静默切换 Provider。

如果依赖只监听远程服务器的回环地址，设置 `LINKSENSE_DEV_SSH_TARGET` 为 SSH
主机别名，并在 `LINKSENSE_DEV_SSH_FORWARDS` 中填写逗号分隔的 `本地端口:远程端口`。
例如 `19080:19080` 转发 Appwrite，此时 `LINKSENSE_APPWRITE_ENDPOINT` 使用
`http://127.0.0.1:19080/v1`；其余 Appwrite 配置见
[公开站点托管](../../docs/development/web-site-sharing.md)。动态应用 base URL 仍指向
本机 API，例如 `http://apps.localhost:4000`。

在一个终端保持 `pnpm dev:dependencies` 运行，再在另一个终端执行 `pnpm dev:host`。
使用 `Ctrl+C` 停止隧道。切换被 Git 忽略的环境文件时，分别执行
`LINKSENSE_ENV_FILE=.env.other pnpm dev:dependencies` 和
`LINKSENSE_ENV_FILE=.env.other node scripts/dev/dev-host.mjs`。依赖地址、SSH 服务器与端口
均从该文件读取，启动器不内置服务器地址。

可选的 [Appwrite Compose 覆盖文件](appwrite.override.yml) 用于官方 Appwrite 2.7.2
PostgreSQL 安装，需要 Docker Compose 2.24.4 或更高版本以支持 `!override`。
使用独立的 `COMPOSE_PROJECT_NAME`，把
`_APP_COMPUTE_RUNTIMES_NETWORK` 设为 `<project>-runtimes`，把 `_APP_BUILDS_VOLUME`
设为 `<project>-builds`。保留官方执行器的 `/tmp:/tmp` 挂载；原生运行容器使用相同的
宿主机路径读取代码包。
把 `LINKSENSE_APPWRITE_EXECUTOR_NAME` 设为最多四个字符的独立名称（默认 `exc1`）；
名称过长会超过原生运行 ID 的长度限制。首次构建函数前，在服务器预先拉取
`openruntimes/node:v5-24` 和 `ghcr.io/open-runtimes/orchestrator/job-sidecar:4.0.0`。
通过 `docker compose -f docker-compose.yml -f appwrite.override.yml up -d` 启动。
该覆盖文件为容器和网络使用独立名称，把 API 接入函数运行网络，且只在服务器回环地址
开放 HTTP 管理端口。本地开发通过 SSH 访问。私有 `.env`、数据与备份不得进入 Git。
迁移已有安装还需要数据库、存储卷和加密材料，仅复制 Compose 文件不会迁移数据。

### 隔离边界与生产不变量

`local-process` Worker Provider 使用 Node.js 子进程并复用与 Docker 相同的 Worker
契约，但不提供容器、cgroup、文件系统或网络隔离，只能运行可信任务和插件。启动器
会强制使用开发环境和回环监听；Runner 配置会拒绝在非开发环境或非回环 Controller
上启用 `local-process`，API 配置也会拒绝在生产或 Full 版本中使用本地文件存储。

Host 模式还会关闭内置 `linksense-browser` Skill、托管浏览器 MCP 和浏览器专用提示
上下文，因为随包提供的 Chromium 运行时只存在于 Docker Worker 中。需要托管浏览器
的任务请使用 `pnpm dev`。

常规 `pnpm dev`、生产 Compose 与发行版安装流程仍完全基于 Docker；Runner 默认
选择 `docker` Provider，并继续创建现有的每用户 Worker 容器。`.env.host` 已被 Git
忽略且只由 `pnpm dev:host` 读取，Docker 流程继续使用 `.env` 或明确指定的 Compose
环境文件。

## 源码构建与签名发行版

| 配置 | [源码 Compose](../../docker-compose.yml) | [发行版 Compose](../release/compose.common.yml) |
| --- | --- | --- |
| Agent 分包 | `worker-dev` 内置 Agent 运行时，Runner 默认使用 `LINKSENSE_AGENT_PACKAGES=false`。 | 模板固定设置 `LINKSENSE_AGENT_PACKAGES=true`。下载分包需要 Controller 内置受信任的发行公钥，Docker Worker 镜像必须固定到与发布记录一致的 SHA-256 摘要。 |
| `LINKSENSE_VERSION` | 默认为 `v0.0.0`。API 只接受 `v主版本.次版本.补丁版本` 格式的正式版本号，不能填写 Git 提交号或预发布标签。 | 使用发行清单提供的版本号。 |
| 用户数据 | 基础配置绑定挂载宿主机 `LINKSENSE_USER_DATA_ROOT` 目录，默认为 `.data/users`。 | 安装器创建外部命名卷，卷名由 `LINKSENSE_USER_DATA_VOLUME` 指定。 |
| Durable harness（World 与默认 Agent） | 原始 Compose 与 `.env.example` 默认 `WORKFLOW_POSTGRES_MANAGED=false`；如需启用需自行提供 World 密码、URL 与密钥环。 | 安装、升级、修复默认自动生成受管 World 配置并初始化；默认预选 Codex durable harness，未保存过默认 Agent 的升级实例在系统初始化时自动启用 Codex。显式 `WORKFLOW_POSTGRES_MANAGED=false`（URL 与密钥环为空）保持关闭，并在后续升级与修复中保留。 |

在隔离测试中用 `worker-dev` 搭配发行版模板时，使用测试专用 Compose 覆盖文件将 `services.runner.environment.LINKSENSE_AGENT_PACKAGES` 设为 `"false"`。模板直接指定了这个值，只修改 `.env` 不会生效。签名分包下载需要使用正式发行镜像单独验证。

使用命名用户卷时，Runner 会核对卷名，要求驱动为 `local` 且驱动选项为空。卷上必须有 `com.linksense.managed-by=linksense-production`、`com.linksense.persistence=critical` 和 `com.linksense.role=user-data` 三个标签。发行版安装器还会为新卷写入 `com.linksense.installation`。测试应使用独立卷并保留归属校验。持久会话配置与排查见 [World 运维与安装指南](../../docs/development/ai-agent-durable-sessions-operations.md)。

## 知识库部署验收

使用已登录的会话检查 `/api/v1/knowledge-bases/creation-capability` 和 `/api/v1/knowledge-bases/search-capability`。Core 两项均应为 `not_installed`。Full 未配置嵌入模型时应分别为 `unready` 和 `unavailable`，此时 `/api/v1/system/health/ready` 仍可能通过。配置模型且依赖正常后，两项应分别为 `ready` 和 `available`。再上传一份带唯一标记的文档，待索引完成后检索并核对引用。排查步骤见[系统健康与索引重建](../../apps/docs/docs/admin-guide/health.md)。

## 容器开发与生产一致性

`pnpm dev` 与正式发布使用相同的环境基线校验，并通过独立镜像层缓存当前分支固定的 Codex CLI。Worker 在运行 Codex 前核对 CLI 版本。更新 CLI 可以复用原有基础环境，基础运行环境或第三方镜像配方变化仍要求维护基线。

首次执行 `pnpm dev:prepare` 会构建镜像、准备基础设施与数据库、校准源码，并启动所有应用直至就绪，预热运行时缓存。命令完成后服务保持运行，随后执行 `pnpm dev` 接入日志和源码监听。也可直接执行 `pnpm dev`，自动完成缺少的准备步骤。

准备完成、构建输入和数据库状态未变化时，日常启动目标为 10 秒内就绪。启动时会核对镜像及有效构建参数、查询实际数据库迁移记录，再并行启动服务。存在待执行迁移时运行 Prisma 原生迁移命令；历史校验差异由 Prisma 检查并持续提示，成功结果按数据库目标、真实迁移记录、本地迁移文件和迁移镜像指纹缓存，任一变化都会重新检查。不会修改迁移历史，也不以缓存代替数据库查询。首次初始化、依赖/文档/Worker 输入变化、镜像或缓存缺失，以及 Docker Engine 尚未启动，不属于这个时间目标。

帮助中心镜像检查会忽略其他应用的依赖清单，以及 workspace 锁文件中其他应用的依赖声明。因此，在 Runner 中引用已经锁定的依赖不会重建帮助中心；全部包解析结果、完整性信息、Peer 快照、补丁和全局安装配置仍会检查，新增或修改包记录时仍保守地重建。迁移镜像只检查独立的 `deploy/migration` 运行时及 Prisma 输入，不再受应用依赖变化影响。此次指纹规则调整后的首次启动会各重建一次这两个镜像。确实需要构建时，仍可能等待镜像仓库下载，这部分时间不属于输入未变化时的启动目标。

启动时的源码校准会同步停机期间的修改与删除，保留镜像内的依赖及 Prisma Client；运行期间继续使用 Compose Watch。帮助中心独立提供与生产相同的中英文静态页面和路由规则，文档变化时重建其镜像，不会重启 Web。日志中的 `LINKSENSE_DEV_READY` 只会在源码校准、Watch 启用以及 Runner/API/Web/双语帮助中心全部通过检查后输出，Web 检查包括入口模块、应用模块和样式的实际编译响应，并包含总耗时和各阶段耗时。

API 模块加载与 Office 转换器预热并行进行；历史知识索引巡检在受控后台任务中执行，不阻塞启动，并保留分布式锁、周期巡检和关闭等待。开发和生产共用这些行为。就绪接口验证实际必需依赖及 Runner 执行能力；SMTP、模型诊断和 Docker 资源采样仍由完整健康诊断提供，资源采样失败不会阻塞就绪。就绪检查不替代真实模型调用等业务验收。

Docker 开发模式同时提供 `http://localhost:18172` 和 `https://localhost:18173`，HTTP 不会强制跳转。请在 `.env` 中设置 `LINKSENSE_DEV_WEB_ORIGIN=http://localhost:18172`、`LINKSENSE_DEV_WEB_PORT=18172` 和 `LINKSENSE_DEV_WEB_HTTPS_PORT=18173`。两个入口使用相同的 Web 主机名和绑定地址；验证多任务 SSE 并发时使用 HTTPS 的 HTTP/2 入口。

宿主机需要 Node.js 24.5+ 和 [mkcert](https://github.com/FiloSottile/mkcert)（macOS：`brew install mkcert`）。首次启动前在终端运行 `mkcert -install`，按系统提示完成授权，再运行 `pnpm dev`。启动器自动生成、复用或更新开发证书，文件保存在已被 Git 忽略的 `.data/dev/tls`；目录权限为 0700，证书私钥权限为 0600。开发网关只读挂载证书目录，CA 签名私钥保留在宿主机的 mkcert 目录中。

`dev-gateway` 使用 Nginx 接入 HTTPS/HTTP2，并代理到同一个 Vite HTTP 服务；SSE 关闭响应缓冲，热更新通过 WSS 连接。浏览器在两个入口都通过 Vite 的 `/api` 代理发送同源请求，`VITE_API_BASE_URL` 为空字符串。就绪检查会分别读取初始化状态、发送不带 Cookie 的会话刷新请求，确认返回 `AUTH_SESSION_EXPIRED`，并验证实际协商为 HTTP/2；证书验证保持开启。开发环境的规范 URL 和外部登录回跳地址仍使用配置的 HTTP 地址。生产配置和单独的 HTTP `pnpm dev:host` 模式不受影响。

`pnpm dev:stop` 停止开发服务与动态 Worker，保留容器、缓存和持久数据，适合日常使用；`pnpm dev:down` 删除开发容器与网络，仍保留持久数据。Ctrl+C 仅结束当前终端的 Watch/日志会话，服务继续运行。

可以自动测量当前机器：`pnpm dev:benchmark --runs=5 --mode=restart`。该命令先准备环境，再执行 5 次停止后启动；`--mode=reattach` 测量重新连接，`--mode=recreate` 测量删除容器后的重建启动。计时从调用 `pnpm dev` 开始，包含命令开销；任意一次超过默认 10000 毫秒都会返回失败。报告保存在 `.data/dev/startup-benchmark-<mode>.json`。基准测试会操作开发服务，请在没有运行中任务时执行。

2026-09-06 本机验收（Docker Desktop、Linux ARM64、8 核、约 7.65 GiB Docker 内存）：停止后启动 5 次，中位数 8781 ms、最慢 9400 ms；重新连接 5 次，中位数 2055 ms、最慢 2123 ms，全部通过 10000 ms 门槛。此结果包括上述全部就绪检查；其他机器应使用同一命令实测。
