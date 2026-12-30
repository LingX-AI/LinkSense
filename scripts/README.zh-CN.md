# 工程脚本

[English](./README.md) | 简体中文

在仓库根目录运行 `pnpm dev` 启动开发环境，运行 `pnpm dev:stop` 停止开发环境。其他命令见 [package.json](../package.json)。直接调用脚本时，可按下表查找对应目录。

| 目录 | 用途 |
| --- | --- |
| [dev](dev/) | 开发环境、启动和停止进程、热更新、Web 格式化 |
| [installer](installer/) | 安装包组装、终端管理器、跨平台测试和安装升级验收 |
| [deployment](deployment/) | Compose、生产部署控制、服务和任务生命周期检查 |
| [images](images/) | 镜像基线、构建缓存、依赖补丁和构建产物校验 |
| [release](release/) | 版本清单、镜像合并与发布、镜像同步和源码快照 |
| [agents](agents/) | Agent 包构建、分发、运行时历史兼容验证 |
| [runtime](runtime/) | Worker 隔离、Codex、插件与会话测试 |
| [benchmarks](benchmarks/) | 响应延迟、知识库负载和启动缓存测量 |
| [database](database/) | 数据库迁移测试和应用环境转换 |
| [security](security/) | 密钥检测、依赖审计和镜像安全策略 |
| [repository](repository/) | 仓库结构、贡献者、许可证、README 和 CI 检查 |
| [fixtures](fixtures/) | 测试模型、测试服务和旧版解析器 |

## 运行测试

首次运行部署测试前，执行 `pnpm --filter '@linksense/ai-adapter...' build`。部分用例还需要 Docker CLI、Compose 和 Buildx。

- `pnpm test:deployment` 递归执行本目录的 `*.test.mjs`。单独验证对话测试模型可用 `node --test scripts/release-installation-smoke.test.mjs`。
- `uv run --no-project python -m unittest discover -s scripts/images -p 'test_patch_*.py'` 运行镜像补丁测试。
- 完整安装升级验收会启动容器、写入安装状态并重启服务。只在可丢弃的隔离环境中按[发版指南](../.github/RELEASING.md)执行。

## 放置新脚本

按用途选择子目录，把测试放在同一功能目录。新增安装平台测试时，同步检查[平台测试清单](installer/installer-platform-tests.mjs)和[工作流触发路径](../.github/workflows/installer-platforms.yml)。

顶层保留跨版本发版入口与构建时使用的固定路径。[发版工作流](../.github/workflows/release.yml)可以检出早于当前工作流的源码。[镜像基线](../deploy/baselines/tools/baseline-images.mjs)还会校验部分脚本及 `deploy/runtime` 的路径和内容，其中的字体说明直接引用 `worker-fonts.test.mjs`。移动这些文件前需同步验证历史版本发版流程和基线指纹。
