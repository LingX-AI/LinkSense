# 冷启动验收

1. **固定测试条件。** 在可丢弃的 Linux VM 上记录架构、Docker Engine/Compose、磁盘、网络和镜像代理。从既没有镜像、BuildKit 缓存或项目数据，也没有 pnpm store 的环境开始。宿主工具和受信任证书的准备时间另记；不能通过清理共享 Docker 来制造空缓存。明确使用的发行版、源码提交和已验证镜像基线。
2. **安装：从获取指定版本的安装入口开始计时。** 使用正式 Core 安装器，记录各阶段耗时，到浏览器能打开初始化页为止与五分钟目标比较。安装成功后读取安装目录下的 `install-timings.env`，按阶段核对本次安装耗时。管理员初始化、配置模型和首次真实工具任务单独计时。首次工具任务验证文件生成及下载，而非仅检查 API 就绪；仅在获得授权后调用计费模型。Full 如需测量则另作一组，不与 Core 合并。
3. **开发：从 `git clone` 开始计时。** 在新检出中按[容器开发文档](../../deploy/development/README.zh-CN.md#容器开发与生产一致性)安装根依赖并直接执行 `pnpm dev`。记录依赖安装、镜像构建、基础设施、数据库和 `LINKSENSE_DEV_READY`。在测试检出中改动一个可见的 Web 源码文本，记录无需手动刷新即在浏览器看到变更的时间；从 clone 到这里才是五分钟目标。实际配置未通过镜像基线校验时，按[现有基线维护流程](../../deploy/baselines/README.md)处理，不跳过校验继续计时。
4. **区分缓存与兼容性。** 用独立空缓存环境分别测不导入和导入同架构的可信开发构建缓存；记录运行结果、命中阶段和失败，不把 `dev:benchmark` 预热后的数字混入冷启动样本。检查本地对象在应用重建后仍能下载；另用保留原配置的旧 MinIO 开发数据验证启动和历史文件下载，不更换存储后端。

## 发布镜像冷拉取对照

这个实验只测 `docker compose pull` 的总耗时和成败，不安装 LinkSense，不启动容器，不清理 Docker 资源。测试 Compose 的 1、2、3 路镜像请求并发，不改变 Docker Engine 的单镜像层并发。它使用发布清单原始引用，不运行安装器的镜像源回退或进度看门狗；Compose 的 1 路结果也不能当作安装器的拉取时长。[Compose 并发说明](https://docs.docker.com/reference/cli/docker/compose/#configuring-parallelism)

1. 在可丢弃的 Linux VM 上预装 GNU `timeout`、`sha256sum` 和项目要求的 Docker Engine、Compose。为每轮恢复同一份空 Docker 数据目录的 VM 快照，或创建同配置的新 VM。镜像列表为空只是防误用检查，不能证明没有部分层、BuildKit 缓存或远端代理缓存。
2. 从同一个**指定版本**的可信发布页取得 `release-manifest.env` 和 `release-manifest.env.sha256` 放在同一目录。替换下方第一行的目录、版本、版型、并发数和本机 Docker Unix socket；每轮只运行一次。固定架构、Engine/Compose 版本、磁盘和镜像代理或网络路线。

```bash
bash -s -- /path/to/release-assets v0.3.14 core 1 /var/run/docker.sock <<'BASH'
set -euo pipefail
fail() { printf '%s\n' "$*" >&2; exit 1; }
assets=$1 version=$2 edition=$3 limit=$4 socket=$5
case "$edition:$limit" in core:[123]|full:[123]) ;; *) fail 'Expected core or full and parallelism 1, 2, or 3.' ;; esac
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Use an explicit release version.'
[[ "$socket" = /* && -S "$socket" ]] || fail 'Use the local Unix socket of a disposable Docker daemon.'
unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_DEFAULT_PLATFORM

work=$(mktemp -d)
trap 'rm -f "$work/release-manifest.env" "$work/pull.yml"; rmdir "$work"' EXIT
cp -- "$assets/release-manifest.env" "$work/release-manifest.env"
read -r checksum filename < "$assets/release-manifest.env.sha256"
[[ "$checksum" =~ ^[0-9a-f]{64}$ && "$filename" = release-manifest.env ]] || fail 'Invalid manifest checksum file.'
(cd "$work"; printf '%s  release-manifest.env\n' "$checksum" | sha256sum --check -)

LC_ALL=C awk -F= -v edition="$edition" -v version="$version" '
function fail(message) { print message > "/dev/stderr"; exit 1 }
{ count[$1]++; value[$1] = substr($0, length($1) + 2) }
END {
  if (count["MANIFEST_FORMAT"] != 1 || value["MANIFEST_FORMAT"] != "2" ||
      count["RELEASE_VERSION"] != 1 || value["RELEASE_VERSION"] != version ||
      count["RELEASE_EDITION_SUPPORT"] != 1 || value["RELEASE_EDITION_SUPPORT"] != "core-full")
    fail("Unexpected release manifest identity.")
  roles = "LINKSENSE_API LINKSENSE_WEB LINKSENSE_MIGRATE LINKSENSE_RUNNER LINKSENSE_WORKER POSTGRES REDIS MINIO MINIO_CLIENT BUSYBOX GATEWAY"
  if (edition == "full") roles = roles " ELASTICSEARCH DOCLING"
  total = split(roles, selected, " ")
  print "services:"
  for (indexNumber = 1; indexNumber <= total; indexNumber++) {
    role = selected[indexNumber]
    key = "IMAGE_" role
    ref = value[key]
    digest = value[key "_DIGEST"]
    if (count[key] != 1 || count[key "_DIGEST"] != 1 || length(digest) != 71 ||
        ref !~ /^[a-z0-9][a-z0-9.-]*\/[a-z0-9][a-z0-9._\/-]*@sha256:[0-9a-f]+$/ ||
        ref ~ /\.\.|\/\// || substr(ref, index(ref, "@") + 1) != digest)
      fail("Missing, duplicate, or invalid pinned image: " key)
    gsub(/_/, "-", role)
    printf "  %s:\n    image: \"%s\"\n", tolower(role), ref
  }
}' "$work/release-manifest.env" > "$work/pull.yml"

docker_local() { timeout --kill-after=5s 30s docker --host "unix://$socket" "$@"; }
for resource in image container volume; do
  list_args=(ls -q)
  [[ "$resource" = volume ]] || list_args+=(--all)
  existing=$(docker_local "$resource" "${list_args[@]}")
  [[ -z "$existing" ]] || fail "Refusing pull benchmark: this Docker daemon already has $resource resources."
done
docker_local version --format 'engine={{.Server.Version}} platform={{.Server.Os}}/{{.Server.Arch}}'
docker_local compose version --short
printf 'pull-only version=%s manifest_sha256=%s edition=%s parallel=%s\n' "$version" "$checksum" "$edition" "$limit"

TIMEFORMAT='pull-only elapsed_seconds=%3R'
status=0
time timeout --kill-after=5s 2700s docker --host "unix://$socket" compose \
  --project-directory "$work" --env-file /dev/null --project-name linksense-pull-benchmark \
  --ansi never --parallel "$limit" -f "$work/pull.yml" pull --policy always || status=$?
printf 'pull-only status=%s\n' "$status"
exit "$status"
BASH
```

3. 对相同版型分别重复 1、2、3 路，轮换顺序，记录每轮退出码、耗时和失败原因。超时或失败也保留，不在同一 VM 上用续传结果冒充冷拉取；分享故障输出前先检查是否包含代理凭据。11 个 Core 引用，以及 Full 额外的 Elasticsearch 和 Docling 引用，应与[安装器的镜像清单](../../deploy/release/linksense-installer.sh)一致。
4. 对照实际安装器的拉取阶段、安装到就绪和首次真实工具任务耗时。只有在目标网络上证实收益，再评估将并发接入安装器；接入后仍需验证固定 digest、镜像回退、总超时和中断后续装。

## 2026-12-04 验证记录

- **开发启动：** 新配置的 `pnpm dev` 默认使用 Core 和持久化本地文件存储，不依赖外部 MinIO、Elasticsearch 或 Docling；保留 Docker Worker 隔离。已有 `.env` 不覆写，已有 MinIO 配置继续使用原后端；Full 和生产等价流程保留外部 MinIO。开发预检区分配置与存储故障，API 启动失败仅提示无效配置字段名，不输出值。
- **宿主依赖：** 干净检出使用同一份已预热 store，`pnpm --filter link-sense install --frozen-lockfile --ignore-scripts` 链接 132 个包，全工作区安装链接 2223 个。这个结果验证缩小了宿主安装范围，不代表空缓存下载耗时。Linux 空缓存对照仅完成 Node 校验，未得到 pnpm 耗时。
- **构建缓存：** 可选导入 `LINKSENSE_DEV_BUILD_CACHE_REF`，仅用于 API、Runner 和 Web 的开发镜像构建，仍以当前检出为准。Compose 静态验证通过；缓存未发布，未测真实命中率。
- **发布镜像：** 开发服务器上使用隔离的 Docker/containerd 存储测 `v0.3.14` Core，GHCR 直连，Docker Hub 直连失败后使用临时代理。1、2、3 路并发各测一次，均在 330 秒上限超时。测试资源已清理，没有更改共享 Docker 或现有服务。结果不足以判断并发收益，所以未改变正式安装器的拉取并发。Pi 的 AIO 原型仍依赖兼容 S3 的 Silo，只把三项基础服务放进一个容器，且未通过完整安装；没有纳入正式方案。
- **回归和阻塞：** `pnpm test:deployment` 866/866，API 4972/4972，API 类型检查、lint 和构建通过。`node scripts/baseline-adoption.mjs --check` 仍因既有基线与 pnpm 12 配方不匹配而失败。按[镜像基线维护流程](../../deploy/baselines/README.md)采纳匹配的双架构基线后，再验收从 clone 到首次热更新。安装到初始化页和首次真实工具任务也没有五分钟端到端证据。国内镜像需要单独满足[接入条件](../research/linksense-domestic-release-mirror-2026-12-04.md)，未作为本轮已完成的优化。
