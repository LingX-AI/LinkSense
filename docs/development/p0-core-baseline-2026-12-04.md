# P0 Core 安装基线（2026-12-04）

测试机：`linksense-devops-server`（192.168.2.116），WSL2。该机器不是干净云主机，数据用于功能和网络参考，不作为正式云主机基线。

## 环境

| 项目 | 值 |
| --- | --- |
| CPU | 8 vCPU |
| 内存 | 10.1 GiB（Docker `MemTotal=10845855744`） |
| 磁盘 | 97 GiB，测试后使用 18 GiB |
| 系统 | Ubuntu 26.10，内核 7.3.0-11-generic，x86_64 |
| Docker | 29.7.2（API 1.55） |
| Compose | 2.40.3 |
| 初始状态 | 无镜像、容器、卷、网络和旧安装 |

网络预检：

- GitHub：200，约 4.8 s
- raw.githubusercontent.com：301，约 2.4 s
- ghcr.io：401（可达）
- registry-1.docker.io：连接被重置
- production.cloudflare.docker.com：403，约 6.1 s

成功运行使用的镜像映射：

```sh
LINKSENSE_IMAGE_MIRRORS="ghcr.io=ghcr.nju.edu.cn;ghcr.io=ghcr.dockerproxy.net;docker.io=docker.m.daocloud.io"
```

> 这是 2026-12-04 的历史测试记录，当时使用了临时第三方镜像。后续版本已移除第三方默认回退，默认改用公司 ACR `rainbow/linksense`；镜像仍按 release manifest 的固定 digest 校验。

所有镜像仍按 release manifest 的固定 digest 校验。

## 运行结果

| 运行 | 网络/镜像源 | 结果 | 耗时 |
| --- | --- | --- | --- |
| 官方网络，首次 | 无镜像 | 主机失联中断，停在 Stage 3 后 | 无有效数据 |
| 官方网络，续装 | 无镜像 | Stage 4 拉取 `docker.io/pgsty/silo` 失败 | 657 s |
| 镜像源，续装 | 含 Docker Hub 镜像 | 成功，但复用 7 个已拉镜像 | 178 s |
| 镜像源，冷启动 | 含 Docker Hub 镜像 | 成功 | **803 s** |

官方网络失败详情：Docker Hub 连接被重置，安装器重试 3 次后在 Stage 4/7 停止；已拉取 7 个镜像，没有启动服务。这说明只配置 GHCR 默认回退不足以完成 Core 安装，Silo 仍依赖 Docker Hub。

## 冷启动阶段耗时（镜像源辅助）

| 阶段 | 耗时 | 说明 |
| --- | ---: | --- |
| 启动到 Stage 1 | 11 s | 含 bootstrap 下载 3.3 s |
| Stage 1 宿主预检 | <1 s | 与 Stage 2 同一秒开始 |
| Stage 2 校验发布输入 | 10 s | |
| Stage 3 安装身份与配置 | 65 s | |
| Stage 4 拉取镜像 | 637 s | 占总耗时 79% |
| Stage 5 准备卷与资源 | 2 s | |
| Stage 6 启动与就绪 | 78 s | |
| Stage 7 记录状态 | <1 s | |
| **合计** | **803 s（13 分 23 秒）** | |

镜像拉取观察：

- API 直接走 GHCR，约 165 s。
- Web 直连 GHCR 失败（约 32 s）后切到 nju 镜像。
- migrate、runner、worker 走 nju 镜像。
- postgres 走 nju 失败后切回 GHCR 直连。
- Redis 走 GHCR 直连。
- Silo 直连 Docker Hub 立即失败，切到 DaoCloud 后约 48 s。
- BusyBox 走 DaoCloud；minio-client 和 gateway 走 GHCR 直连。
- 镜像合计约 10.8 GB（worker 5.02 GB、api 2.87 GB、runner 1.01 GB、migrate 827 MB、postgres 436 MB）。

## 验证

- `linksense status`：v0.3.14，Core，ready
- `linksense doctor`：通过
- 健康检查：`readiness=ready`
- Mac 访问 `http://192.168.2.116:18081`：200，约 0.26 s
- 新 CLI `linksense diagnose` 对真实安装生成归档，权限 0600，默认不含日志；对 `.env` 中初始化凭据、JWT、Postgres、MinIO、主密钥五个值扫描，均未出现在归档中
- `timings.txt` 显示 `install-timings.env` 不存在

注意：目标机安装的 v0.3.14 自带 CLI 还没有 `diagnose`，上述验证使用工作区的新 CLI 临时复制执行，正式可用需要发版。

## 发现

1. **Docker Hub 是 Core 的硬依赖。** `docker.io/pgsty/silo` 不可达时安装无法完成；默认 GHCR 回退不覆盖 Docker Hub。
2. **v0.3.14 不输出/不落盘阶段耗时。** 本报告的阶段数据由日志行时间戳推导；当前源码已实现 `install-timings.env`，下一版发布后可直接读取，不再需要从日志推导。
3. **镜像拉取占 79% 冷启动时间。** 与方案判断一致，并行拉取不是优先项，镜像瘦身和镜像源更有效。
4. **宿主 Docker 安装时间未计入。** 本次 Docker 通过 Ubuntu 包安装（docker.io 29.7.2、docker-compose-v2 2.40.3），属于宿主准备。
5. **管理员创建、模型配置、首个工具任务未执行。** 缺少测试管理员和模型凭据。
6. **Full 未运行。** 10.1 GiB 刚过 10 GiB 硬门槛，但聚合预算约 21 GiB 会告警，不能代表 Full 容量基线。

## 复现

1. 准备 Ubuntu 24.04 或同等级 Linux，至少 8 vCPU / 16 GiB 主机内存（Docker 可见 ≥8 GiB）。
2. 安装 Docker Engine 和 Compose V2，确认无镜像、容器、卷和旧安装。
3. 国内网络配置可信镜像映射，至少覆盖 `docker.io` 和 `ghcr.io`。
4. 下载官方 `install-core.sh`，从下载开始计时。
5. 安装成功后执行 `linksense status`、`linksense doctor`、`linksense diagnose`。
