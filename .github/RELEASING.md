# LinkSense 发布指南

本文描述 LinkSense 在私有和公开 GitHub 仓库中的发布流程。发布工作流不会修改仓库可见性，仅通过维护者手动触发；推送代码、修改仓库可见性或创建标签都不会自动发布新版本。

## 当前发布边界

- 目标仓库：`LingX-AI/linksense`
- 源码仓库：支持 Private 和 Public，由仓库设置控制
- GitHub Release：访问权限随仓库可见性变化；私有仓库需认证，公开仓库允许匿名下载已发布资产
- 工作流：`Publish release`，只能由 `LINKSENSE_RELEASE_ACTOR` 指定的用户在 `main` 上手动触发
- 新 Release 标题：`LinkSense vMAJOR.MINOR.PATCH`，不再将仓库可见性写入标题
- LinkSense GHCR 镜像：公开，允许匿名拉取
- 许可证：CPAL-1.0
- 版本：由待发布提交的 `package.json` 确定，标签使用 `vMAJOR.MINOR.PATCH`
- 镜像架构：`linux/amd64` 和 `linux/arm64`，使用 GitHub 托管原生架构 Runner
- 默认对外端口：`18081`，安装时可自定义
- Issues 和 Discussions：启用
- Git 历史：使用干净快照，不复制 GitLab 历史
- `requirements/`、`training/`、`design-qa.md`、`output/`、`outputs/` 和 `tmp/` 不进入发布快照；`AGENTS.md` 必须保留

发布清单中的 LinkSense 镜像和第三方服务镜像全部固定到不可变的 `sha256` 摘要。修复脚本只修复当前已安装版本，不会隐式升级，也不会自动重建丢失的数据卷。

MinIO 使用维护中的 [PGSTY SILO](https://github.com/pgsty/silo) 分发：服务端为 distroless 镜像，初始化使用独立的安全更新客户端镜像。Core / Full 安装、升级及健康检查从发布清单读取各自固定摘要，不解析 `latest`，也不混用服务端与客户端。基线维护保留既有对象、用户与策略的升级测试。

升级会保留原 MinIO 数据卷、存储桶和凭据。操作前应按现有升级流程备份；不能通过删除数据卷解决镜像拉取问题。旧 Release 的清单不会被篡改，修复旧版本仍使用该版本原有镜像；需要新镜像源时应升级到包含此变更的新 Release。

## GitHub Free 的实现边界

私有组织仓库在 GitHub Free 下不使用以下能力：

- GitHub Environments 的私有仓库保护规则
- GitHub 原生私有仓库 artifact attestations
- 私有仓库 CodeQL 和 Dependency Review

发布流程生成 BuildKit SBOM 和最小 provenance，并要求待发布提交通过 CI 和 Security。CI 在 PR 和 `main` 上验证 DSH 原生续聊。PR 使用 Vitest 的 `--changed <base.sha>` 选择受影响的测试。工作区锁文件、依赖配置、补丁或 DSH 嵌入依赖变化时运行全量测试。少量 Web 测试复用当前 Runner，大范围变更按历史文件耗时分配至多 2 个应用分片和 4 个组件及 Node 分片。`main` 保留六个 Web 分片、全量单元测试、部署测试、集成检查和生产构建。Security 每次运行都会扫描 Git 历史中的密钥，并审计工作区和 DSH 的生产依赖。

发布还独立扫描全部最终镜像，两个架构均通过后才创建正式镜像标签和发布 Release。Node、API 转换工具、Nginx、Worker 环境以及六个厂商衍生镜像由独立的 `Maintain image baselines` 工作流维护；日常发布只复用已验证的固定摘要，不重新安装基础环境或构建厂商镜像。安装清单与扫描使用相同的最终摘要。仓库公开时，`public` 事件自动触发 Security 并运行 CodeQL；公开仓库的 PR 还会运行 Dependency Review。Security 也支持在 Actions 页面手动运行。

公开仓库发版时，会进一步确认选中的 Security 运行中 `codeql` job 已成功。私有阶段跳过 CodeQL 的成功记录不能用于公开发版；须等待公开后的 Security 通过，或在 `main` 上手动运行 Security。CI 必须来自同一提交的成功 `push` 运行；Security 可以来自同一提交、`main` 分支的 `push`、`public`、`workflow_dispatch` 或 `schedule` 运行，不接受 PR 检查替代。

PR 作业使用仓库内共享队列。多个 PR 合计最多同时运行三个 Vitest 分片，其中一条队列也供 Web 测试规划使用。常规 CI、Security、安装平台和 Actions 依赖检查合计最多占 10 个作业，包括两种 macOS 各一个。同一 PR 的新提交仍会取消旧运行。`main` 的全量 Web 和集成矩阵分别限制为 3 和 2 个同时运行的作业，macOS 原生检查使用单独的队列。

产品、Agent Runtime、Agent 分包、基线维护、镜像预检和独立安装验收共用 `linksense-release` 队列。一次只运行一条流程，后续派发排队。正式发布的 17 个安装组合分批执行，每批最多 4 个。发布与这些 PR 检查重叠时，本仓库最多使用 17 个槽位，余量供 `main` 和其他作业使用。GitHub Free 的容量由组织共享，macOS 还受对应标签的供给影响。

## 一次性 GitHub 配置

1. 在 `LingX-AI/linksense` 仓库启用 Issues 和 Discussions。仓库公开与否由维护者单独设置，发布工作流不执行此操作。
2. 创建仓库变量 `LINKSENSE_RELEASE_ACTOR`，值为唯一允许手动发版的 GitHub 用户名。发布工作流只接受该用户从 `main` 分支发起的 `workflow_dispatch`。即使只重跑失败任务，写入镜像、签名、同步分包和接受基线前也会重新核对发起人和重跑人。
3. 在 Actions 设置中允许仓库工作流运行，并允许 `GITHUB_TOKEN` 创建 Release 和写入 Packages。无需保存长期 Personal Access Token 到仓库 Secrets。
4. 将 Actions artifact 最大保留期设为至少 30 天；工作流将发布输入和构建中间产物单独设为 3 天，镜像扫描报告设为 30 天。建议为 Actions 设置预算和告警，并禁止意外超额计费。
5. 镜像构建和安装验收默认使用 `ubuntu-24.04` 和 `ubuntu-24.04-arm` 原生托管 Runner，无需另行配置专用 Runner。
6. 如需使用其他 Runner，可选设置仓库变量 `LINKSENSE_INSTALLATION_RUNNER_AMD64` 和 `LINKSENSE_INSTALLATION_RUNNER_ARM64` 为对应架构的标签。Core 验收要求 Docker 至少 8 GiB，Full 要求至少 10 GiB；必须使用空的、独立的一次性 Docker 环境，不能指向共享或生产主机。Full 的容器内存上限合计超出可用内存时告警并继续，不降低各容器上限；并发或大文档仍可能耗尽内存。真实安装、修复、升级、OCR 和稳定性失败仍阻止发布，不能跳过。其他资源要求见 README。
7. 通过 PR 审核合入 `main`。发布准备任务强制检查同一提交的 CI 和 Security 结果；如仓库套餐支持，再配置相应分支保护或规则集。

GHCR 包必须允许匿名拉取。首次生成候选镜像后，组织所有者需检查下列包的可见性，并将尚未公开的包设为 Public：

- `linksense-api`
- `linksense-web`
- `linksense-migrate`
- `linksense-runner`
- `linksense-worker`
- `linksense-postgres`
- `linksense-redis`
- `linksense-gateway`
- `linksense-elasticsearch`
- `linksense-docling`
- `linksense-minio-client`
- `linksense-runtime-node`
- `linksense-runtime-api`
- `linksense-runtime-web`
- `linksense-runtime-worker`

公开镜像意味着任何人都可以下载并保留副本，因此该步骤需要明确确认。基线接受任务和最终产品发布任务都会先退出 GHCR，再检查各自全部引用是否可匿名拉取；未全部公开时安全失败。完成可见性调整后，仅重跑失败任务。

## 独立维护基础环境

维护位置仍是本仓库的 GitHub Actions 和 GHCR，无需额外服务器。维护任务只有手动入口，不会因为日常代码推送或产品发版自动重建环境，也不会创建产品 Release。

1. 修改 `deploy/baselines/Dockerfile.runtime`、基础环境锁文件或 `deploy/hardened/` 配方，合入 main 后等待 CI 和 Security（公开仓库包括 CodeQL）成功。
2. 由 `LINKSENSE_RELEASE_ACTOR` 运行 `Maintain image baselines`。它冻结厂商源摘要，原生构建四个运行环境和六个安全更新衍生镜像的两种架构，生成 SBOM/provenance，执行双架构扫描、存储升级测试和匿名可用性校验。
3. 仅下载成功任务的 `verified-baseline` artifact，将 `images.lock.json` 放入 `deploy/baselines/`。用 `node deploy/baselines/tools/baseline-images.mjs verify-proof deploy/baselines/images.lock.json` 确认来源成功，再用 `node scripts/images/baseline-adoption.mjs --write` 同步三个应用 Dockerfile 的默认摘要。
4. 提交清单和机械生成的 Docker 默认参数，运行相关测试后合入 main。清单是权威来源，部署测试会拒绝未同步的 Docker 默认值。直接 Docker/Compose 构建、开发启动和发布使用同一基线；无需在本地环境文件重复维护摘要。
5. 业务代码修改与版本号更新复用已有基线。环境配方变化却未维护基线时，发布和开发启动会在构建前明确失败，不隐藏地回退或重建。定期主动维护安全更新；固定摘要不意味着可以永久不升级。

首次接入或调整基线后，可手动运行 `Verify application images`，在两种原生架构上构建全部五个应用镜像。同架构的 Runner 和 Worker 共用一次 Bake，分别执行冒烟测试。工作流检查关键命令、Codex pin 与 Web/API 共同构建标识。这个验证工作流不会推送镜像、创建标签或发布 Release；它不替代正式发版时的 SBOM/provenance 和最终镜像安全扫描。

基线采用 `baseline-RUN_ID-ATTEMPT` 标签，与 `vMAJOR.MINOR.PATCH` 产品标签分离。基线扫描不代替产品发布时对最终 13 个镜像角色的重新扫描。详细边界见 [基线说明](../deploy/baselines/README.md)。

## 通过 GitHub Actions 发布 Agent 分包

每个新的 `@linksense/ai-adapter` 版本先发布分包，再发布产品或独立运行时。分包只通过 [Publish Agent Packages](workflows/release-agent-packages.yml) 发布。签名配置存放在 GitHub Actions；发布完成后的 OSS 同步由发布人自行执行，工作流不接触 OSS 凭据。签名密钥的配置见[独立发布 Agent Runtime](#独立发布-agent-runtime)。

| 配置名 | GitHub Actions 位置 | 用途 |
| --- | --- | --- |
| `LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN` | 仓库 Variable | 公开下载域名，只填主机名，不含协议、端口或路径 |

在仓库 **Settings → Environments** 中将 `agent-runtime-production` 环境限制为 `main` 分支。OSS 桶和上传凭据仅由发布人在本地同步时使用，不配置到 GitHub Actions：上传身份仅需目标桶 `linksense/agent-packages/*` 下的 [`oss:GetObject`](https://www.alibabacloud.com/help/en/oss/developer-reference/headobject) 和 [`oss:PutObject`](https://www.alibabacloud.com/help/en/oss/developer-reference/put-object) 权限。同步脚本使用固定版本 [ossutil](https://www.alibabacloud.com/help/en/oss/developer-reference/ossutil-overview)（官方 Linux x86_64 压缩包 SHA-256 `57ee4c56796a40144acd6b0b96b53b4ba75e5cec09c01d8d0313c09a5524022f`），升级时需同步核对。

CDN 通过 HTTPS 提供匿名下载，保留原始路径与文件字节。产品构建将公开域名写入 Controller 镜像。更换域名时需让旧域名继续服务仍在使用的镜像。轮换上传密钥只需更新发布人本地凭据。

分包构建使用 [Agent package builder](../deploy/agent-packages/README.md) 中独立固定的 Node 和 Worker 镜像。主分支 CI 会核对 builder 锁与当前已验证 Worker 运行时一致，因此产品基线更新后需单独更新 `deploy/agent-packages/builder.lock.json`。分包与产品共用发布队列，可以独立派发。

1. 发布人从通过 CI 和 Security 的 `main` 提交运行 **Publish Agent Packages**。工作流在 Linux amd64 和 arm64 上分别构建打包的 Agent，使用临时密钥离线验证下载、只读挂载和包级启动检查，再从通过测试的镜像取出归档并扫描。
2. `publish` 在受保护环境签署版本、大小和 SHA-256 清单，创建 `agent-packages-vX.Y.Z` GitHub Release，保留产品的 Latest 标记，并在运行摘要中提示发布人自行 mirror。
3. 工作流不上传 OSS。发布人在仓库检出目录中从 GitHub Release 下载全部附件，将固定校验的 `ossutil` 放到 `$RUNNER_TEMP/ossutil`，设置 `TAG`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET` 后运行 `scripts/agents/mirror-agent-packages.sh <附件目录>`：脚本先用公钥和版本信息复核签名、文件集合及每个归档，再并行上传归档到 `linksense/agent-packages/vX.Y.Z/`，最后上传 `agent-packages.json`。同步后确认 `https://$LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN/linksense/agent-packages/vX.Y.Z/agent-packages.json` 与 Release 中的清单逐字节一致。

如果同步失败，GitHub Release 仍可下载。检查桶权限、域名回源和 CDN 缓存后重跑 `scripts/agents/mirror-agent-packages.sh`。脚本会对已存在的文件按字节比对，仅上传缺失文件；内容冲突时停止，禁止覆盖、删除或复用版本号发布其他内容。产品和独立运行时在构建前验证对应版本的 GitHub 清单签名、组件版本及归档的元数据，并要求 CDN 返回完全相同的清单。两种架构仍需分别下载并验证实际归档。

Controller 优先访问 CDN，网络、超时、版本、签名或文件校验失败时从 GitHub Releases 重新获取同一版本的清单和归档。两处均失败时不启用新包。已验证的缓存继续复用。此流程只同步 Agent 分包，Worker 镜像和 `agent-runtime.json` 保持各自的发布路径。

## 独立发布 Agent Runtime

首次上线时先按上节维护并采用已移出 Codex 的 Worker 基线，再依次发布 Agent 分包和产品版本。将 Ed25519 公钥（SPKI DER，Base64）配置为仓库变量 `LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY`。在 GitHub 的 `agent-runtime-production` 环境中，仅允许名为 `main` 的分支，私钥（PKCS#8 DER，Base64）仅保存为该环境的 Secret `LINKSENSE_AGENT_RUNTIME_SIGNING_KEY`。只有公钥进入 Controller 镜像。正式镜像必须配置公钥。轮换签名密钥需要先部署包含新信任公钥的 Controller。

按[分包发布流程](#通过-github-actions-发布-agent-分包)发布并验证对应版本的 Agent 下载。同步 Worker 镜像到 ACR 时不会同步这些附件。

分支验证可手动运行 `Verify application images`。它在临时目录使用一次性密钥，无需发布。源码开发与 UAT 使用 `worker-dev`，直接解压同一套构建产物。

合入前可由发布维护者在功能分支手动运行 `Verify application images`。两种原生架构各自在临时 Runner 上构建 Node 和 Worker 基线、Controller 及最终 Worker，检查公钥、镜像分层和任务隔离。默认验证五个 Agent 的首次执行和冷启动续聊。填写 `previous_runtime_source`（相同握手协议和历史格式的祖先提交完整 SHA）会分别构建两版 Worker，验证升级和回退续聊。本次启动契约升至 v33，历史格式仍为 2。必须配套发布 API、Controller 和 Worker，禁止用独立运行时覆盖 v32 或更早版本。预检仅使用公钥，镜像留在临时 Runner 内。正式基线仍须由 `main` 上的 `Maintain image baselines` 生成并验证。

1. 在 `packages/ai-adapter/package.json` 递增独立的稳定 SemVer，同步组件版本、依赖锁与补丁。需要改变任务协议、工具协议、运行目录布局或双向历史兼容性时，先更新共享兼容声明并发布匹配的产品版本。
2. 由 `LINKSENSE_RELEASE_ACTOR` 在通过 CI 与 Security 的 `main` 提交上手动运行 `Publish Agent Runtime`，填写给管理员的更新说明。流程在原生 amd64 和 arm64 上构建并验证 Worker，以当前产品和上一兼容运行时的临时历史执行 Codex、Pi、DSH 续聊和回退测试，并依照应用镜像策略扫描两个架构。
3. 发布的 `agent-runtime-vX.Y.Z` 含签名清单 `agent-runtime.json`。清单固定多架构 `linksense-worker` 的 SHA256，GitHub 最新产品入口继续指向 `vX.Y.Z`。国内 ACR 复用[现有镜像同步脚本](../docs/development/acr-image-mirror.md)，传入同一版本资产 `agent-runtime-mirror.env` 作为 `--manifest`，按原始摘要复制 Worker。

## 首次导入时准备干净快照

先在当前项目上完成安全审计和发布验证，再在项目目录之外创建独立快照：

```bash
scripts/release/create-public-snapshot.sh /absolute/path/to/linksense-github
```

首次导入时，无论仓库是否私有，都使用同一套公开快照规则，避免需求文档或历史敏感内容进入 GitHub。初始化新仓库前至少检查：

```bash
test -f /absolute/path/to/linksense-github/AGENTS.md
test -f /absolute/path/to/linksense-github/LICENSE
test ! -e /absolute/path/to/linksense-github/requirements
test ! -e /absolute/path/to/linksense-github/training
test ! -e /absolute/path/to/linksense-github/design-qa.md
```

在快照上再次运行 `scripts/security/run-gitleaks.sh` 和完整验证，人工检查文件清单。不要复制原项目的 `.git` 目录或 GitLab 历史。此步骤用于首次导入；已有 GitHub 仓库切换为 Public 不需要重新初始化、复制快照或改写历史。

## 发布一个版本

1. 确认 `package.json` 的 `version` 为不带 `v` 的目标版本，并确认 `license` 为 `CPAL-1.0`。
2. 确认待发布代码已经推送到 GitHub 仓库的 `main`。
3. 等待该 `main` 提交的 `CI` 和 `Security` 全部成功；公开仓库还须确认 Security 中的 CodeQL 成功。发布工作流会复用这些结果，不再重复安装依赖、运行测试、扫描密钥、执行类型检查、Lint 和源码构建。
4. 从 GitHub Actions 的 `main` 手动运行 `Publish release`。默认发布触发时的提交；需要排除后续并行改动时，在 `source_sha` 输入已合入 `main` 的完整 40 位提交 SHA。工作流会验证该提交属于触发时 `main` 的历史，并将检查结果、全部构建与验收源码、安装资产及版本标签统一固定到它；后续推送不会改变本次发布源，也不会回退 `main`。工作流仍拒绝非 `main`、非 Private/Public 仓库、未授权发版人、已存在版本或非 CPAL-1.0 的输入。目标提交的检查尚未结束或失败时，发布会在准备阶段快速停止，不会创建标签、镜像正式版本或 Release。
5. `prepare` 在构建前检查基线配方指纹、已成功的维护任务及固定镜像索引的两种架构，下载固定提交的 tokenizer，生成并检查安装入口脚本。基线清单、运行环境/服务摘要、资源内容、版本、源码提交和生成时间保存为带校验和的 `release-inputs` artifact；失败时不会启动后续镜像构建，不重新解析厂商标签。
6. GitHub 托管 Runner 分别构建 `api`、`web`、`migrate`、`runner`、`worker` 的两种架构。所有镜像先发布为本次运行唯一的候选标签，生成 SBOM 和最小 provenance，并验证镜像内基础命令或 Nginx 配置可以运行。此检查不是完整业务或安装验收。
7. `storage-upgrade` 在准备完成后与镜像构建并行验证旧数据和权限。`image-indexes` 每次最多并行合并三组已验证架构镜像。`assets` 使用保存的发布输入和镜像摘要生成清单、许可证和资产校验和，不再重新解析上游标签或下载 tokenizer。`installation-smoke` 使用这套确切产物执行双架构 Core / Full 安装验收；`image-security` 使用冻结摘要执行双架构漏洞扫描。任一验收失败、HIGH / CRITICAL 漏洞或扫描失败都会阻止正式镜像标签和 Release 发布。
8. 首次发布时检查所有引用包均为公开；如果最终 job 已失败，只重新运行失败 job。
9. 最终 job 匿名验证全部安装镜像后，只为五个应用镜像按已验证摘要创建正式 `vMAJOR.MINOR.PATCH` 标签；服务镜像继续使用独立基线摘要，不重复打产品版本标签。仅当注册表明确返回标签不存在时才创建，创建后再次核对双架构摘要。已有标签指向其他摘要、平台缺失或查询异常都会阻断发布。
10. 创建 GitHub Release 草稿并上传资产，下载全部资产逐字节核对后才发布 Release。仓库可见性保持不变：Private 仓库仅授权用户可访问；Public 仓库发布后允许匿名下载。维护者仍应使用自己的模型服务和业务数据完成业务验收，再对外宣布该版本可用于生产。

不要删除或替换已发布标签，也不要复用版本号。错误版本应通过新版本修正。

## 安装、修复和升级门禁

`installation-smoke` 在原生 amd64 / arm64 上分别验证 Core、Full 的 Codex、Pi、DSH、Claude Code 和 AI SDK。Codex 从两种 CPU 模式分别安装；其余四种从 strict 安装，在同版本升级时也验证切换到 compatible。安装门禁核对 `.env`、API 和 Runner 容器中没有 Agent 环境变量，核对发行版安装默认启用受管 World（`durable_harness` ready）且首次管理员初始化默认预选 Codex durable harness（仍须完成模型测试，也可通过后台 API 切换验证其他 Agent），再检查数据库设置、Worker 和 `/api/v1/system/bootstrap` 返回的运行时；重复安装、修复和升级不替换已保存的选择，未保存过默认 Agent 的升级实例在系统初始化时自动启用 Codex。任务只读取本次候选镜像和安装附件，不创建 Release 或正式镜像标签。它通过本地 HTTPS 服务提供未经修改的候选附件，保留证书验证、清单校验和、真实 Docker Compose、数据库迁移和依赖服务。测试从仓库中的一键入口进入，实际下载并执行附件中的安装器，不以模拟 Docker 或 curl 代替安装。

验收包括：全新安装、管理员初始化和登录、未授权访问拒绝、重复安装、停止服务后的修复、损坏 tokenizer 权限后的修复、同版本升级不重启，以及上一已发布版本的数据升级。Full 还执行真实中英文 OCR、Hybrid Chunker、Elasticsearch 关键词和向量检索。修复及升级前后核对管理员身份、MinIO 对象、Redis 数据、用户文件、数据卷身份和密钥；升级产生的 PostgreSQL 备份必须可被 `pg_restore --list` 读取。

全新安装支持运行时选择的候选版本后，通过公开 API 完成首轮，再用已安装的 `linksense restart` 替换 Worker。重启后核对旧回复和数据卷，验证生成中收到正文、停止后上游模型连接关闭，以及在原会话继续追问。跨版本验收在上一正式版本完成首轮，执行真实升级后检查旧回复，再在同一会话追问。两项验收都要求追问在新的 Worker 上运行，核对其镜像摘要和运行时，并验证追问仍携带首轮的输入与回复；Codex 还必须沿用原生线程 ID。推理由隔离的测试模型提供，不使用外部模型凭据；这项检查不替代正式模型服务的业务验收。

准备阶段只下载一次上一正式版本的附件。各安装任务使用同一份运行制品，分别核对主机架构、版本和附件校验和。升级夹具使用该版本未经修改的镜像、配置、数据库迁移和状态写入函数，建立管理员与持久化测试数据，再通过本次真实 `upgrade.sh` 升级。夹具初始化不执行旧版有缺陷的 Full readiness / OCR 判断，因此它用于验证既有状态的升级，不代表旧版一键安装通过。目标版本的全新安装、升级和修复始终执行全部原生检查。首次发布没有上一正式版本时仅无升级夹具，其他检查照常执行。

正式安装验收保留 17 个组合。托管 Runner 有足够的 Docker 存储空间和 inode 时，直接执行验收。容量不足或无法测量时，清理预装的 SDK。安装器仍执行自己的资源和制品检查。

Full 的 Docling 基线使用 Serve 1.40.0、Core 2.108.0 和 Jobkit 3.10.0，文档契约固定为 DoclingDocument 1.12.0。Core 2.108.0 保留表格切分时计足标题 token 的修复，并包含后续的标题上下文保留修复；Full 安装验收会用一份带标题的长表格检查片段是否超限。基线镜像与后端契约必须一起更新。既有已索引文档保留原有索引与切块来源，解析器摘要变化后重试或重新处理会从原文件重新解析。索引重建沿用文档自身已保存的来源信息。

失败报告保存在 `installation-<edition>-<architecture>-<cpu-mode>-<harness>` artifact 中，包含阶段结果和脱敏输出，不上传 `.env`、初始化凭据、数据库备份或用户数据。验收程序仅允许空的专用 Docker daemon，并清理自己创建的测试资源。独立测试主机可复用相同入口；`LINKSENSE_SMOKE_AI_HARNESS` 只决定管理员初始化后在后台验证哪个 Agent，不传给安装器：

```bash
sudo env PATH="$PATH" LINKSENSE_SMOKE_AI_HARNESS=pi node scripts/release-installation-smoke.mjs \
  /path/to/candidate-assets full /path/to/reports /path/to/previous-release-assets
```

候选附件必须包含完整 `SHA256SUMS`、发布清单及所引用的可拉取镜像。不要在运行其他业务的 Docker daemon 上执行此命令。

## 镜像漏洞门禁

扫描使用 [Trivy v0.75.0](https://github.com/aquasecurity/trivy/releases/tag/v0.75.0) 的 Linux 二进制，下载地址和 SHA256 均固定在工作流中；先校验归档再解包执行，不读取上游的安装脚本或 `latest` 标签。升级扫描器时须同时更新固定版本、官方归档校验和和回归测试。

两个扫描任务均从本次运行的 `image-indexes` 和带校验和的 `release-inputs` 读取摘要，逐项检查索引内容与冻结摘要一致，并确认索引恰好包含一个 `linux/amd64` 和一个 `linux/arm64` 镜像。扫描对象是索引中对应架构的实际 manifest 摘要，不重新解析可变标签。

覆盖 `api`、`web`、`migrate`、`runner`、`worker`，以及清单中的 PostgreSQL、Redis、MinIO 服务端、MinIO 客户端、BusyBox、Nginx 网关、Elasticsearch、Docling，共 13 个镜像角色。MinIO 服务端和客户端即使复用同一摘要，仍分别记录扫描结果。扫描包含操作系统和语言依赖包；HIGH / CRITICAL 漏洞即使尚无修复版本也会阻断发布，不加载 `.trivyignore` 或环境变量中的扫描策略覆盖。

每次运行使用新的缓存目录，从官方 GHCR 下载漏洞数据库和 Java 索引数据库。数据库、镜像或网络下载失败、进程超时、缺失镜像或架构、报告缺失或不匹配都属于失败，不得通过跳过扫描续发。外部进程超时后会先请求终止，30 秒内仍未退出则强制结束，避免下载卡住时无限等待。正式镜像标签和 GitHub Release 发布都依赖整个扫描矩阵成功。

`Release image preflight` 支持在完整构建前对候选厂商镜像进行相同策略的双架构检查，输入为全部 13 个角色的 JSON 映射。此工作流只读取和扫描镜像，不发布版本。

SILO 的 `CVE-2026-39414` 已由厂商在维护分支修复，但其保留的 MinIO Go 模块名会产生误报。`deploy/security/silo-fixed.vex.json` 以 OpenVEX `fixed` 状态记录厂商证据，仅匹配具体源版本 `v0.0.0-20260916155009-2a4d51406b7e`，仅用于存储服务端扫描，并随报告保存。其他版本与其他漏洞不受此记录影响；真实 HIGH/CRITICAL 命中仍然阻止发布。

生产 Node 镜像继承经过安全更新的 Ubuntu 24.04 基线，保留 Node 24、Python 3.12 与原有 UID/GID。运行环境维护时可通过 `UBUNTU_MIRROR_URL`、`UBUNTU_SECURITY_MIRROR_URL` 配置源；日常应用构建不执行 apt/apk 更新。迁移镜像只增加专用锁定依赖、原有 Prisma 迁移和 seed，以及在构建时生成的客户端。

工具链自带的依赖可能落后于独立发布版本。迁移镜像和 Worker 从 `deploy/runtime/tooling-security/pnpm-lock.yaml` 安装经过完整性校验的包，将完整代码和许可证替换进指定 npm 分发目录；pnpm 12 为原生可执行文件，不再内置 `http-cache-semantics`，构建时会校验该库确实未被捆绑。保留 CLI 基础版本，未知工具或依赖版本会拒绝构建。原有 v1 缓存对象、公开/私有缓存准入、brace-expansion 依赖闭包和 CLI 基础运行均有验证，不通过修改版本字段伪装修复。

Worker 保留本地编译所需的 `linux-libc-dev`，而非删除编译能力。`verify-kernel-headers.mjs` 校验真实安装文件、包校验和与非可执行用户态头文件范围，并拒绝内核镜像、模块及内核构建头文件包。`worker-kernel-headers.vex.json` 仅校正已审查的 173 项 CVE 对 Ubuntu 24.04 `linux-libc-dev@6.8.0-146.146` 的归因，限定 amd64/arm64，仅用于 Worker 扫描。其他版本、未知 CVE、真正的运行库和内核包不会放行。该声明不评估宿主机内核；部署者仍必须维护宿主机内核的安全更新。

无论扫描成功还是失败，工作流都会尝试保存 `image-security-reports-amd64` 和 `image-security-reports-arm64`，保留 30 天。先查看 `summary.json` 定位角色、索引摘要、架构 manifest 摘要和失败类型，再查看对应的 `<ROLE>.json` 漏洞报告与 `<ROLE>.log`；数据库版本元数据和安装日志也一并保存。扫描失败不会撤销已生成的候选镜像，但不会创建正式版本标签或发布 Release。

漏洞准入以 [镜像安全策略](../deploy/security/README.md) 为准。维护者已明确接受的具体版本风险必须保留范围记录与回归检查，不能冒充已修复，也不能扩展为无期限忽略或宽泛放行。v0.3.13 的单项依赖风险接受见该策略；其他自有依赖漏洞仍需修复。仅网络、数据库可用性等临时故障可在输入 artifact 有效期内重跑失败任务，不要重试同一摘要绕过未获接受的真实漏洞。

## 节约 Runner 用量与失败恢复

### 安装器的平台兼容性与独立生命周期验证

`Installer platforms` 在安装器、相关测试和工作流变更的 PR/main 上运行，也可手动触发：

- 原生脚本：Ubuntu 22.04、24.04 amd64/arm64、macOS 15 Intel/Apple Silicon，运行真实系统 shell、权限与工具分支；Docker 交互使用测试替身，不声称 Docker Desktop 安装成功。
- 原生管理器在五台原生主机上执行单测和类型检查。Apple Silicon 主机还会核验 Zig 校验和，编译并检查 macOS 与 Linux 的 AMD64 和 ARM64 归档，生成安装入口并执行原生模拟安装。
- 发行版容器：Debian 12/13、CentOS Stream 9/10、Rocky 9、AlmaLinux 9。拉取后固定实际 digest，使用发行版工具执行同一套测试；不挂载 Docker socket，不声称目标系统内核或 Docker 服务已验证。
- 每个脚本矩阵任务上传 `platform.json` 和 TAP 结果，记录实际 OS、架构、Runner image、Node 和容器 digest，失败保持失败状态。脚本检查不安装整个工作区依赖。
- 网关回归在 Ubuntu 上使用固定摘要的真实 Nginx/BusyBox 容器：替换 Web 并占用旧 IP，先复现静态 DNS 导致的 502，再验证当前安装器的服务激活逻辑刷新网关后能够访问新 Web。失败会阻止该流程通过。

`Installer lifecycle` 仅手动触发，默认使用最新稳定 Release，也可输入 `vX.Y.Z`。它冻结该版本及前一稳定版附件，用当前提交的安装器/CLI 和共享 Compose 模型替换测试目录中的对应文件并重新计算校验和；保持发布的镜像、版本专用 Compose、tokenizer、运行时版本和运行时源 SHA 不变，不修改 GitHub Release。`installer-test.json` 将 `source-installer-with-published-runtime`、安装器提交和运行时提交分别记录。因此该流程验证当前脚本与已发布运行时的组合；正式发布仍由 `installation-smoke` 验证全部候选制品。

独立生命周期覆盖 Ubuntu 22.04 的 Core/Full，以及可选的 CentOS Stream 9 Core/Full VM 试点。它复用安装、重复安装、修复、同版本升级、冻结上一版数据升级和备份可读性断言。CentOS 使用官方日期固定且校验 SHA-256 的 cloud image、自己的内核、SELinux 和 Docker daemon；不使用特权发行版容器冒充真实宿主。VM 内只传测试源码和制品，不传 GitHub Token。测试要求空白可销毁 daemon，不能在日常或生产主机执行。

使用已发布镜像时，Full 的全新安装和旧数据升级在两台干净的同架构 Runner 上并行运行。两条路径均核对镜像占用。升级报告的 artifact 名称以 `-upgrade` 结尾。使用本地构建镜像或 CentOS VM 时，继续在同一宿主执行完整生命周期。

CentOS 嵌套 VM 依赖托管 Runner 的 KVM，GitHub 不保证嵌套虚拟化的稳定性；试点失败会使独立流程失败，目前不新增正式发布门禁。macOS 完整 Docker Desktop 生命周期不在本轮自动化覆盖范围，不能从脚本测试推断成功。运行结束后查看对应 `installer-*` artifact；环境/网络准备失败与应用验收失败应分别定位，不能放宽资源、安全或数据保护断言。

```bash
gh workflow run installer-platforms.yml --repo LingX-AI/linksense --ref main
gh workflow run installer-smoke.yml --repo LingX-AI/linksense --ref main -f centos_vm=true
```

- CI 和 Security 在目标 `main` 提交上通过一次即可，发布不重复执行完整测试、检查和源码构建。
- 镜像矩阵不因单个任务失败而取消其他架构或镜像任务，已经成功的构建结果留给续跑复用。
- 镜像缓存使用 GitHub Actions `mode=min` 缓存，不向公开 GHCR 推送中间构建层。仓库公开后不要将缓存视为私有存储，也不要向其中放入凭据。API 额外读取同架构 migration 的缓存，两者分别使用自己的依赖安装阶段。缓存导出最多等待 2 分钟；导出失败不使已成功构建的镜像失败。编译、测试、安全扫描、镜像推送和资产校验仍是必须通过的步骤。
- 只对上游镜像查询和 tokenizer 下载设置有界重试，不重试或忽略测试失败。
- 发布输入和中间 artifact 保留 3 天。期间发生网络或上传中断，在原工作流选择 **Re-run failed jobs**；不要重新 dispatch，也不要选择 Re-run all jobs，否则会重复构建。

也可使用已登录的 GitHub CLI，替换实际运行编号后执行：

```bash
gh run rerun RUN_ID --failed --repo LingX-AI/linksense
```

续跑复用成功任务保存的输入、镜像摘要和资产。草稿上传中断时先核对已有资产，再补传缺失资产，不覆盖已上传内容。已发布 Release 只校验、不修改。若标签指向错误提交、资产不一致，或 artifact 已过期，流程会停止；先人工排查，不能靠覆盖旧版本绕过校验。

用所有 job 的计费时长之和评估额度消耗，不能只看整个工作流经过了多久。后续发布需比较缓存命中、实际 job 耗时和失败次数，再决定是否继续合并构建任务；当前保留独立构建以控制内存峰值和失败重跑范围。

## 私有仓库的内部部署测试

私有 GitHub Release 无法供匿名一行脚本直接读取。内部测试时，用已登录的 GitHub CLI 下载完整 Release 资产目录：

```bash
gh release download v0.1.0 --repo LingX-AI/linksense --dir /srv/linksense-v0.1.0
```

然后把该目录原样放到受信任的内部 HTTPS 静态服务器，不要只复制四个入口脚本。安装器需要清单、清单校验文件、Compose 配置、许可证和其他受校验资产。内部执行时显式指定镜像源，例如：

```bash
curl -fsSL https://downloads.example.internal/linksense/v0.1.0/install-core.sh | \
  sudo LINKSENSE_RELEASE_BASE_URL=https://downloads.example.internal/linksense/v0.1.0 sh
```

`LINKSENSE_RELEASE_BASE_URL` 的显式值优先于清单中记录的私有 GitHub Release 地址，因此同一组经过校验的资产可通过内部 HTTPS 镜像测试，无需改写清单。

## 提前准备并切换为公开仓库

可以在仓库仍为 Private 时提前执行完整发布：运行 `Publish release`，完成镜像构建、安装资产校验并正式发布 Release。此时 Release 及安装资产仍需仓库访问权限，五个公开 GHCR 包中的新版本镜像则可匿名拉取。之后将仓库改为 Public，已有 Release 和资产随之开放，不需要再点击 Publish 或重新构建。

1. 先把本次发布流程改动合并、推送到 `main`，等待 CI 和 Security 通过。发布仍只有 `workflow_dispatch` 入口，此步骤不会构建发布镜像或创建 Release。
2. 公开前完成 Git 历史、远程分支、PR、Actions 日志与资产的敏感信息检查，确认贡献授权和许可证。选择没有发布任务运行的时间切换可见性。
3. 在约定时间将仓库改为 Public。已有 Release 和其资产随仓库一起公开，无需重建镜像、重打标签或重新发布；历史标题中的 `(private source)` 如需移除，可单独编辑标题，不修改资产或标签。
4. 等待 `public` 事件触发的 Security 完成并确认 CodeQL 成功。若未自动触发，在 Actions → Security → Run workflow 中选择 `main` 手动运行；之后检查分支保护、Dependabot、secret scanning 和 push protection 的实际启用状态。
5. 验证匿名访问 README 安装入口、最新 Release 资产和五个 GHCR 镜像，再进行独立环境的安装验收。当前最新 Release 与 `main` 可以是不同版本；改为公开不会把 `main` 自动变成最新 Release。
6. 后续需要新版本时，按上面的“发布一个版本”执行 `Publish release`。公开本身不要求发布新版本。

GitHub 官方说明：[仓库公开事件](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#public)、[修改可见性的影响](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)。
