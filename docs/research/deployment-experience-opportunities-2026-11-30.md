# 部署体验优化方案

日期：2026-11-30
依据：`main@afa79570` 的安装器、CLI、发布工作流与文档。合并了两份独立分析，并逐条回到源码核对。
状态：历史方案稿。本文记录 2026-11-30 当时的审查结论与实施计划，当时未改代码，也未实机跑过完整安装，不表示当前分支的完成状态。

已确认的产品决策（2026-11-30）：

- Core→Full 原地转换要做，同时支持 Full→Core。
- Full→Core 默认保留知识库数据和卷；只有显式 `--purge-knowledge-data` 并二次确认才删除。
- Web 第一期只做能力说明、preflight 展示和转换命令引导，不在浏览器里直接执行转换。

## 1. 判断

安装链路的基础已经扎实：7 阶段安装、9 阶段升级（排空 + 迁移前备份）、预检、`install.pending` 断点续装、`--check-network` 双通道诊断、GHCR 镜像回退与固定摘要、六语言 CLI、双架构双版本生命周期 CI。最近的镜像瘦身让 Full 减了约 3.5 GB。

剩下的问题不在缺检查，而是集中在用户旅程的四个断点：

| 断点 | 现状（已核对） |
| --- | --- |
| 第一步 | 入口命令约 250 字符；bootstrap、manifest、release 资产只从 GitHub 下载（`install-core.sh:3-13`），国内常常失败 |
| 装完到能用 | 模型渠道只能在管理后台手动添加，API 没有 bootstrap 通道 |
| 长大 | 安装器拒绝 Core→Full 转换（`linksense-installer.sh:1810`），而推荐路径是"先装 Core 评估" |
| 出事与收尾 | 失败只打印 `FAILED ... stage`（`linksense-installer.sh:267`）；CLI 没有 `diagnose`、`uninstall`、`restore`；对外 HTTPS 要用户自己配 |

## 2. 对综合稿的复核

综合稿的方向成立，它的三处修正也成立：不用 `curl | sh`、token 不进 URL、HTTPS 不算中等投入。复核后再补三处修正：

1. **"24 GiB 与 10 GiB 不一致"其实是下限和预算两回事。** 安装器对 Full 的硬性门槛是 Docker 内存 ≥ 10240 MiB（`linksense-installer.sh:1186`），不满足就拒绝安装。另一侧是按各服务限额、一个 Worker（4096 MiB）和 ES/Docling（10240 MiB）算出的预算，不足时只告警（`:1187-1190`）。`Install.md:35` 的 24 GiB 对应的是预算这一侧。文档应分别写明"最低 10 GiB（不满足则拒绝）"和"建议约 24 GiB（不满足会告警）"，而不是二选一。
2. **自有镜像源不算小改动。** `release.yml` 只把资产发到 GitHub Release，仓库里没有同步到 linksense.org 或 R2 的步骤，docs 站的托管方式也不在仓库里。要做的事包括：新增发布 job、选定域名和存储、保证 `latest` 指针与 GitHub Release 同时切换、bootstrap 增加回退源。它仍放在 P1，但是 P1 里最大的一项，需要先定托管位置。
3. **`--check-network` 里的 raw 引用要分开处理。** `linksense-host.sh:347` 探测 raw.githubusercontent 是在测 GitHub 可达性，这本身就是诊断，应保留，另外再加一个自有源探测。需要改走镜像的只有 bootstrap 里为旧版本拉诊断模块的固定 commit 地址（`install-core.sh:27`、`install-full.sh:27`、`upgrade.sh:27`）。

另外，P0 实测必须在国内主机上做。现有的 `installer-smoke` 和 `installer-platforms` CI 跑在 GitHub 的海外 runner 上，测不出国内网络的情况。

## 3. 分阶段方案

### P0 建立基线（先做，决定后续排序）

| 项 | 做什么 | 验收 |
| --- | --- | --- |
| 实机计时 | 在干净的国内云主机上分别跑 Core 和 Full：复制命令 → 下载 → 预检 → 拉镜像 → 就绪 → 创建管理员 → 配置模型 → 首个工具任务 | 每段的耗时、失败点、人工操作次数记成表，作为前后对比的基线 |
| 耗时落盘 | 把已有的 `STAGE_TIMINGS`（`linksense-installer.sh:20,366`）写入 `$INSTALL_DIR/install-timings.env` | 安装和升级后文件存在且格式稳定；`installer-smoke` 收集该文件 |

在拿到这份数据之前，不做并行拉镜像：各镜像共享基础层，并行不会减少总字节数，进度显示反而会变差。

### P1 小投入、高价值

| # | 项 | 做什么 | 验收 |
| --- | --- | --- | --- |
| 1 | 阶段化失败提示 | 在 `on_exit` 里按 `LAST_STAGE` 映射到下一条可执行命令（`--check-network`、`LINKSENSE_IMAGE_MIRRORS`、改装 Core、重跑同一安装器续装），文案补齐六语言 | 每个阶段都有测试覆盖：失败后打印对应提示；六语言 key 集一致 |
| 2 | 文档对齐内存门槛 | 按第 2 节第 1 条，在 Install.md、overview、README 中分别写清最低门槛和建议值 | `readme.test.mjs` 等文档测试通过，数值与安装器一致 |
| 3 | `linksense open` | macOS 执行 `open "$PUBLIC_BASE_URL"`，Linux 打印地址；macOS 安装成功后自动打开一次。不预填凭据 | CLI 测试覆盖两种平台分支 |
| 4 | `linksense diagnose` | 复用 `command_doctor`（`linksense-cli.sh:589`），输出脱敏 tar：版本与摘要、docker info、compose ps、doctor 结果、timings。只有显式加 `--logs` 才附带日志 | 测试断言 tar 中不含任何 `.env` 密钥字段 |
| 5 | `linksense uninstall` | 默认 `--keep-data`，删卷必须显式 `--purge` 并二次确认；不碰无关的镜像和卷 | 生命周期 CI 跑"安装 → 卸载 → 重装"，`--keep-data` 后重装能保留数据 |
| 6 | `linksense upgrade --check` | 只读比对最新 Release，只有显式调用时才联网 | 无网络时给出明确错误，不改动任何状态 |
| 7 | 代理探测建议 | `--check-network` 失败时扫描本机回环的常见端口（7890/10808/10809），只打印可复制的重试命令，不自动使用 | 测试覆盖"有监听"和"无监听"两条路径 |
| 8 | 自有下载源 | release job 把 bootstrap、manifest、资源同步到自有域名；bootstrap 先试 GitHub，失败后回退到自有源（或反过来，由 P0 数据决定）；替换三处固定 raw 地址 | 国内主机上不设代理即可完成下载阶段；manifest 校验和不变 |

第 1–7 项都只改脚本和文档，互不依赖，可以并行。第 8 项需要先决定托管位置（见第 5 节）。

### P1.5 Core ↔ Full 双向转换（已确认）

见第 3.1 节。

### P2 中等投入（各自单独立项）

| 项 | 做什么 | 前置条件 |
| --- | --- | --- |
| 安装时配置模型渠道 | 安装器可选地交互式写入第一个模型渠道，走既有的凭据加密路径，密钥只经 stdin 输入 | 安全评审；API 需要新增受初始化凭据保护的一次性 bootstrap 入口 |
| `linksense domain set` + 反代 recipe | 只改 `PUBLIC_BASE_URL` 和 scheme，并重渲染网关；同时提供官方 Caddy 和 nginx recipe，含 SSE 与上传大小配置 | 确认 MinIO 公共 URL 等派生配置随之更新；自动签发证书后续再做 |
| 离线/内网安装包 | CI 产出 `docker save` 镜像、manifest、tokenizer 和脚本打成的 bundle，安装器加 `--from-bundle`，复用摘要校验 | 内网客户占比足够；确认 bundle 的分发渠道和体积 |
| `linksense restore` 与备份管理 | 列出、恢复、清理升级产生的备份 | 属于破坏性操作，需要单独设计并确认数据风险 |

### 3.1 Core ↔ Full 双向转换（详细设计）

#### 目标与边界

- 安装器新增 `convert` 动作：`linksense convert --to full|core`；同一个转换不附带版本升级。
- 转换到 Full 时使用**当前已装版本**的 Full manifest 和镜像。这样转换前后业务代码版本一致，降低变量。
- Web 第一期只展示能力差异、preflight 结果和可复制命令，不执行转换。

#### 已核对的复用点

| 能力 | 位置 | 复用方式 |
| --- | --- | --- |
| 共同服务与数据卷 | `compose.common.yml` | Postgres/Redis/MinIO/用户卷原样保留，不搬库 |
| Full 附加服务 | `compose.full.yml` | Core→Full 时新增 ES、elasticsearch-init、Docling、tokenizer 卷 |
| 版本开关 | `apps/api/src/config.ts:261,638` | 运行时 `LINKSENSE_EDITION` 从 core 切 full 后启用知识库配置 |
| 升级机器 | `linksense-installer.sh:1920` | 复用资源校验、排空、备份、`*.pending` 续跑、迁移、readiness、Full 探针 |
| 状态与 CLI | `install-state.env`、`linksense-cli.sh` | 成功后才改 `STATE_EDITION`；新增 `convert` 和 `convert --check` |

#### 转换流程

1. **身份与前置检查**：读取可信 `install-state.env`；目标 edition 不得等于当前 edition；Linux root / macOS 当前用户；校验版本对应的 Full manifest。
2. **只读 preflight**：内存/磁盘/inode/CPU、Docker/Compose、目标镜像与 tokenizer 可达性、备份空间。`--check` 到此结束并输出结构化结果。
3. **准备目标资产**：拉取并校验目标镜像；Core→Full 下载 tokenizer。
4. **排空与备份**：复用升级排空，创建并验证 PostgreSQL 备份，写 `conversion.pending`。
5. **切换运行时**：
   - Core→Full：生成 ES/Docling 密钥，写 Full 专属环境，初始化卷，运行迁移，启动知识库服务。
   - Full→Core：停止 ES/Docling，保留知识库表、MinIO 知识库桶、ES 数据卷和 tokenizer 卷；切换 `LINKSENSE_EDITION=core`。
6. **验证与落盘**：Core→Full 必须通过 Full 安装探针；成功后更新 `STATE_EDITION` 和 manifest 摘要。失败不自动回滚，保留备份和 pending 状态，重跑同一命令续跑。

#### Full→Core 数据语义

- 默认只停用，不删除：知识库数据库记录、MinIO 对象、ES 索引卷、tokenizer 卷都保留，重新转换为 Full 后可继续使用。
- Core 下 Web 隐藏或替换知识库操作入口；相关 API 返回稳定的“当前部署版本不支持”错误码，而不是通用 500/404。
- 只有 `linksense convert --to core --purge-knowledge-data` 加二次确认才删除知识库专属数据。该分支属于破坏性变更，需要单独的失败路径和恢复测试。

#### Web 第一期

- 管理后台新增“部署版本”区域：当前 Core/Full、当前版本、目标版本能力说明、最近 preflight 结果、转换命令。
- Core 的知识库入口显示能力页，说明 Full 功能、资源门槛和升级路径；普通成员看到只读说明，管理员看到 preflight 和命令。
- 前端使用现有 `/api/v1/system/bootstrap` 的 `knowledge.enabled`；如需向普通成员展示 edition，在 bootstrap 只增加 `edition`，不暴露任何主机敏感信息。
- preflight 走管理员接口。API 容器没有宿主机 root 和 Docker socket，因此需要一个**最小、只读的宿主机 preflight 入口**：由已安装的管理 CLI/受控文件输出预检结果，API 只读取和返回；不提供任意命令执行。
- 页面展示固定的 `linksense convert --to full` / `--to core` 命令与备份/停机提示，不提供“立即转换”按钮。

#### 验收

- 脚本单测：入口参数、目标 edition、pending 续跑、默认保留数据、purge 确认、失败提示。
- API：管理员/非管理员、Core/Full、preflight 不可用、错误码与脱敏。
- Web：Core 能力页、Full 正常入口、六语言、移动端布局、命令复制、preflight 失败态。
- 生命周期 CI：Core 安装 → 创建业务数据 → 转 Full → 创建知识库 → 转 Core（数据仍在但不可用）→ 再转 Full（知识库可用）。
- 覆盖从转换功能加入前的版本升级，以及中断后的续跑；不得要求重装或重建业务数据。

### 暂缓 / 不做

- 并行拉镜像：等 P0 数据再说。
- `curl | sh` 管道安装：违背"下载后审阅再执行"的安全姿势。入口改为短域名 + 两步命令；Linux 下 bootstrap 自动带代理白名单用 sudo 重入。
- 把 token 放进 URL：会泄漏到浏览器历史和代理日志。
- 安装遥测：与隐私立场不符。
- 第三方镜像源承载脚本或 manifest：会削弱信任锚点。
- Windows/WSL 支持声明：没有实机验证前不写进支持范围。

## 4. 建议排期

1. 先做 P0 实测和 P1 #1–#7，同时启动 #8 的托管决策。
2. 并行推进 P1.5：先做安装器双向转换和只读 preflight，再接 Web 能力页。
3. 拿到 P0 数据后复测，确定 #8 的回退顺序和 P2 先后。P2 默认顺序：模型 bootstrap → domain set → 离线包 → restore。

## 5. 需要决策的事项

| 事项 | 影响 |
| --- | --- |
| 自有下载源放在哪里（linksense.org 静态目录 / Cloudflare R2 / 其他） | 决定 P1 #8 的实现和成本 |
| 是否允许安装器写入模型凭据 | 需要安全评审结论 |
| 内网/离线客户的实际占比 | 决定离线包的优先级 |

## 6. 通用验收

- 新增的用户可见文案补齐六语言，key 集一致。
- 破坏性命令默认不动数据，要求显式参数并二次确认。
- 涉及发布链路的改动（下载源、bundle、manifest）进入双架构、双版本的生命周期用例，并覆盖"从改动前版本升级"的场景。
- 以上结论基于源码与文档核对，P0 实测是补齐证据的第一步。
