# P0 安装基线测试机规格

用途：在干净、国内网络的 Linux 主机上分别跑 Core 和 Full 的完整安装链路，记录各阶段耗时、失败点和人工操作次数。此文档给运维准备机器使用。

## 机器规格

| 项目 | Core 基线机 | Full 基线机 |
| --- | --- | --- |
| CPU | 4 vCPU | 8 vCPU |
| 内存（Docker Engine 可见） | **≥ 8 GiB 硬门槛**，建议主机 16 GiB | **≥ 10 GiB 硬门槛**，聚合预算约 21 GiB，建议主机 24 GiB |
| 磁盘 | 60 GiB SSD（建议 80 GiB 以上） | 120 GiB SSD（建议 160 GiB 以上） |
| 架构 | x86_64（amd64）优先 | x86_64，且 CPU 需支持 x86-64-v2 |
| 操作系统 | Ubuntu 24.04 LTS | Ubuntu 24.04 LTS |
| Docker | Engine ≥ 24（API 1.45+），Compose ≥ 2.24.4；建议 Docker 28.x + Compose 2.30+ | 同左 |
| 权限 | 可 sudo 的普通用户 + SSH 公钥登录 | 同左 |
| 时间同步 | NTP 正常 | NTP 正常 |

说明：

- 内存门槛按 Docker Engine 实际可见内存计算，不是物理内存名义值。Core 的 8 GiB 和 Full 的 10 GiB 是安装器硬门槛；Full 建议 24 GiB 是覆盖聚合预算和峰值余量。
- 建议 Core 和 Full 各一台，或至少一台可恢复到初始快照的机器；每次冷启动前恢复快照。两台不要同时拉镜像，避免带宽互相影响。
- 不要用 WSL、Docker Desktop 或已有业务负载的机器，计时没有代表性。当前 `linksense-devops-server`（WSL2，1 vCPU / 5.2 GiB）就是这样，装不了 Core。

## 初始状态

每轮计时前确认：

- 全新系统，未安装过 LinkSense，没有 `/opt/linksense` 或 `install-state.env`。
- `docker image ls`、`docker ps -a`、`docker volume ls` 为空；没有 BuildKit 缓存和预拉取镜像。
- 80/443 或安装器选定端口未被其他服务占用。
- 没有正在运行的其他容器、构建任务或大流量下载。
- 已安装 `curl`、`script`（util-linux）、`cmp`；能访问 Docker Engine 的本地 Unix socket。
- 记录系统镜像、内核、CPU 型号、磁盘类型、Docker/Compose 版本、时区。

## 网络要求

第一轮不设代理，直连测试；失败时再记录代理配置另跑一轮。需要放行出站 443：

- `github.com`
- `raw.githubusercontent.com`
- `objects.githubusercontent.com`
- `ghcr.io`
- `registry-1.docker.io`
- `production.cloudflare.docker.com`
- `huggingface.co`（仅 Full tokenizer）

入站：SSH 22；Web 端口按安装器输出（通常 80/443 或指定端口）。

请运维同时提供：出口带宽、到 GitHub 和 GHCR 的延迟/丢包、DNS 配置、是否有透明代理或镜像加速。当前 WSL 机器上 Docker Hub registry 不可达（`registry-1.docker.io` 连接失败），这类信息要提前记录，否则会被误判成安装器失败。

## 访问与凭据

- SSH 公钥登录，公钥由我方提供；测试用户需能非交互执行 `sudo`，或约定安全的 sudo 凭据传递方式。
- 用于“配模型 → 首个工具任务”阶段的测试模型渠道地址和密钥，通过安全渠道单独提供，不要发在聊天或写进仓库；并确认允许产生计费调用。
- 如果不提供模型凭据，基线只能测到初始化页，不能覆盖“装完到能用”的最后一段。

## 计时与记录

- Core、Full 分别从空快照开始，顺序执行，避免网络争抢。
- 从执行安装入口命令开始计时，记录：下载、预检、拉镜像、就绪、创建管理员、配置模型、首个工具任务。
- 每轮保存完整安装日志和 `STAGE_TIMINGS` 输出；`install-timings.env` 落盘属于 P0 的代码改动，落地后一并收集。
- 每个版型至少 1 次冷启动；建议 2 次，报告波动范围。
- 失败轮保留：失败阶段、错误码、重跑是否续装、人工执行了哪些命令。

## 当前机器结论

`linksense-devops-server`（192.168.2.116）是 WSL2：

- 1 vCPU / 5.2 GiB，低于 Core 8 GiB、Full 10 GiB 硬门槛，安装器会在内存预检直接拒绝。
- 系统为 Ubuntu 26.10，不在当前 CI 支持矩阵（22.04/24.04）。
- 未安装 Docker；GitHub 可达（约 3.9 s），GHCR 可达，Docker Hub registry 连接失败。

因此这台机器只能用于网络诊断或功能试跑，不能作为 P0 正式基线。若确实要用它，至少需要在 Windows 侧 `.wslconfig` 设置 `memory=12GB`（Full 建议 16GB）、`processors=4`，执行 `wsl --shutdown` 后重启；即便如此，笔记本 WSL 的计时也不能和云主机基线混用。
