# LinkSense 国内发行镜像：可行性与接入条件

核对日期：2026-12-04。源码基线 `eace2338a45b46fa0ca5f0ac5cfbc9fb415b4c4a`，发布样本 `v0.3.14`。本轮没有登录 ACR、推送镜像、修改云端访问控制或启用默认回退。

## 结论

保留 GitHub Release 和 GHCR 为原始发布源，将**同一版经过验证的镜像与发行附件**同步到国内，是合理的分发优化。它解决下载路径的可达性，不缩小镜像，也不能代替冷安装计时。

- 控制台导出显示深圳的 `rainbow/linksense` 仓库为公开，但当时实例公网入口未开启；提供的地址是 VPC 入口。分别从本机和授权开发服务器测试，公开和 VPC 域名均未解析成功。这里只确认两个测试环境无法访问；没有验证已授权 VPC 内的推拉能力。
- ACR 企业版需要分别确认实例公网入口、访问控制、仓库可见性与实例的公开匿名拉取配置。仓库标为“公开”不等于已能从外部免登录拉取。公网拉取还会产生 OSS 外网流出费用。[公网访问控制](https://help.aliyun.com/zh/acr/user-guide/configure-access-over-the-internet) · [VPC 访问范围](https://help.aliyun.com/zh/acr/use-cases/access-enterprise-edition-instances-across-regions-or-from-idc) · [匿名拉取](https://help.aliyun.com/zh/acr/getting-started/use-a-container-registry-enterprise-edition-instance-to-push-and-pull-images) · [计费](https://help.aliyun.com/zh/acr/product-overview/billing-description)

## 最小接入范围

1. **安装附件与镜像分开分发。** 国内 HTTPS 下载入口提供版本化的安装脚本、清单及其校验和、Compose、修复/升级脚本等原始附件。GitHub 完全不可达时，用户必须先能从这个入口拿到启动脚本；已经开始执行的脚本才能做自动回退。复用现有 `LINKSENSE_RELEASE_BASE_URL`，不重写 GitHub 资产或清单。首次验收以已安装受支持 Docker Engine 和 Compose 的主机为范围；旧客户端的自动适配目前还可能访问 Docker 下载站和 GitHub，不能宣传为完全离线安装。[安装入口](../../install-core.sh) · [附件与工具来源](../../deploy/release/linksense-installer.sh) · [Docker 工具适配](../../deploy/release/linksense-host.sh)
2. **按发布清单复制镜像，不二次构建。** 已校验的 `v0.3.14` Core 清单有 11 个引用：GHCR 的 9 个，以及 Docker Hub 的 Silo、BusyBox。Full 另需 Elasticsearch、Docling 和 5 个固定校验和的 tokenizer 文件。优先验证 Core；公开再分发前复核第三方镜像的许可证、声明和源码提供义务。`LINKSENSE_IMAGE_MIRRORS` 目前只替换仓库前缀并保留余下路径，不能把这些引用直接指向一条 `rainbow/linksense` 路径。建议在同一 ACR 命名空间按组件分仓，建立与源引用对应的固定映射，保留原镜像摘要。[发布样本](https://github.com/LingX-AI/linksense/releases/tag/v0.3.14) · [现有镜像映射](../../deploy/release/HOST-ADAPTATION.md#registry-mirrors-for-release-images) · [第三方声明](../../THIRD-PARTY-NOTICES.md) · [ACR 仓库惯例](https://help.aliyun.com/zh/acr/user-guide/main-features-of-a-repository)

> 2026-12-04 更新：已按单仓库 `rainbow/linksense` 实现，新增 `LINKSENSE_IMAGE_MIRROR_REPOSITORY` 按 digest 拉取；release workflow 用 `skopeo copy --preserve-digests` 复制全部清单镜像，不再需要按组件分仓。接入说明见 [ACR image mirror](../development/acr-image-mirror.md)。
3. **在现有发布工作流的发布成功之后同步。** 当前用 `GITHUB_TOKEN` 发布；该令牌产生的 `release.published` 事件不会启动另一个工作流，因此优先使用同一流程的后置任务。ACR 制品订阅按标签周期同步，不能替代对完整版本的就绪确认。按固定摘要复制（例如 `skopeo copy --all --preserve-digests`），对比目标的索引和 `amd64`、`arm64` manifest 摘要；已有版本摘要不同则拒绝覆盖。保留镜像内的构建证明；如果存在索引之外的签名或 SBOM，还要单独验证能否从目标取得。只在全部镜像、附件和匿名读取均通过后推进国内入口的可用版本。同步异常不撤回已发布的 GitHub 版本，也不让国内入口指向不完整版本。[现有发布工作流](../../.github/workflows/release.yml) · [GitHub 事件规则](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#triggering-a-workflow-from-a-workflow) · [ACR 制品订阅](https://help.aliyun.com/zh/acr/user-guide/subscribe-to-image-tags) · [Skopeo 参数](https://github.com/podman-container-tools/skopeo/blob/main/docs/skopeo-copy.1.md)
4. **把“三次检测”做成三项有总时限的预检。** 依次确认宿主可获取实际版本附件、Docker Engine 能拉取 GHCR 的固定摘要探针镜像、Docker Engine 能拉取 Docker Hub 的固定摘要探针镜像。复用现有 `--check-network` 的 Gateway 和 BusyBox，不增加三轮大镜像试拉；仅有 `/v2/` 的 `401` 或终端 curl 成功都不算 Docker 拉取成功。某条源失败时换到对应的已验收国内源，不关闭 TLS 或放宽摘要校验。同一次操作确定版本后，不在两个 `latest` 之间来回切换。预检是抽样，正式拉取仍检查所有所需摘要。[现有预检](../../deploy/release/HOST-ADAPTATION.md#run-the-network-check) · [Docker Registry 认证](https://docs.docker.com/reference/api/registry/auth/)

## 启用前要验证

- 先轮换已在对话中出现的凭据。同步身份仅对目标仓库授予必要的推拉权限，不给普通安装用户推送权限。优先 GitHub OIDC + 受限 RAM 角色；若用固定凭据，由维护者直接设置在 GitHub Actions 受保护环境的 Secrets，不能写入代码或命令行参数。[RAM 仓库权限](https://help.aliyun.com/zh/acr/user-guide/repository-access-control) · [阿里云 OIDC Action](https://github.com/aliyun/configure-aliyun-credentials-action)
- 确认公开分发范围，并取得可从普通国内网络匿名访问的 ACR 公网入口和国内 HTTPS 附件地址。云端网络、权限及可能的流量费用确认后再启用；已知不可达的地址不写入默认配置。
- 首次对固定版本在清洁的 Docker 环境验证两种架构的镜像直拉，验证原版与镜像 SHA-256，测试阻断 GitHub/海外仓库后的 Core 安装、同版本修复、续装和从旧版升级。记录初始化页与首次真实任务的耗时。旧版安装器不会因新入口上线自动获得新增行为，保持已有版本及摘要不变；在目标版验证成功前不宣称旧版具备自动回退。[冷启动验收](../development/cold-start-verification.md)
