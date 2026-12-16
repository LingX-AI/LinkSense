# Codex App Server 兼容处理与 Agent Runtime 边界

2026-12-14 · PR #132 · 调研基线 [6b95cde8][base] · 候选运行时 0.2.2

**保留原生 Codex 执行路径。** 已按实际二进制的上限减少上下文分片，并让 Codex 直接按目标回合分叉。两项改动都能随 Worker 独立交付。把整个进程池搬到 `@linksense/ai-adapter` 不会扩大独立更新的范围。

## 哪些代码随什么更新

[任务分流][routing]和[子进程入口][child]显示，Pi 和 DeepSeek Harness 使用适配包提供的会话。Codex 主任务由 [Runner 进程池][pool]通过 [stdio JSON-RPC][client] 启动，公共知识库也用[这套原生客户端][knowledge]。`createHarness("codex")` 是包对外提供的工厂，不能用它的启动测试证明生产回合可用。

| 责任 | 建议归属 | 交付边界 |
| --- | --- | --- |
| Codex CLI、Pi 依赖、DeepSeek Harness 依赖 | 按架构签名的 Agent 分包 | [Controller 校验和挂载][archive]。仅替换 Codex 分包不能修改 Runner 的协议处理。 |
| 原生字段、传输限制、协议错误识别 | 当前 [Runner 的 codex 模块][native]。多个调用方确需独立复用时，再提取不加载 Pi 的 Codex 子入口。 | [Worker 镜像][docker]包含 Runner 与适配包。保持[任务、工具、目录及历史格式][compat]兼容时可独立更新。 |
| 授权、租约、去重、审计、业务事件持久化、UI | Runner、API、Web 各自负责 | 仅 Worker 内部变化可独立交付。需要新 Controller、公钥或不兼容产品契约时，按[发布流程][release]同步产品。 |

版本核对使用 [固定版本][pins]、[OpenAI 文档][openai]和 0.172.0、0.177.4 实际导出的实验性 JSON Schema。扫描 Runner 原生客户端的请求调用点得到 21 个方法，两版均有定义。两版 `thread/fork` 均包含 `beforeTurnId`。0.177.4 为 start、resume 和 fork 新增可选 `useSearchMcp`，不能据此移除业务工具授权。

## 已接入的原生能力

1. **上下文预算**。旧实现超过 3,200 字节即拆分。Codex 0.177.4 按[每项 10,000 个近似 token][context]、[每个 4 字节][truncate]从中间截断。现在不超过 40,000 个 UTF-8 字节就原样发送。超限仍须分片，并保留原信任级别、内容摘要、顺序和分片头预算。见[实现及单测][budget]。这是传输上限，模型总上下文仍另受限制。
2. **编辑和重新生成**。非首轮使用实验性 [`beforeTurnId`][fork] 排除目标及后续回合，移除按上一轮 ID 推算分叉点的逻辑。保留终态和历史前缀校验。服务端若忽略边界，停止后续操作，保持原线程绑定。普通分支仍包含选中回合，使用 `lastTurnId`。首轮仍新建独立线程，实测对首轮执行 fork 虽得到空历史，却保留父线程关系。见[实现与错误路径测试][regen]、[上游边界处理][fork-source]。缺少持久化起点的合成历史 ID 不能当作原生分叉锚点。

## 为什么保留下列处理

| 场景 | 复核结果与处理 |
| --- | --- |
| 启动去重和中断恢复 | [`clientUserMessageId`][user-id]关联用户消息。真实进程连续两次收到相同 ID，产生了两个不同回合和两次推理。保留[启动记录][start]、运行时代次和原回合核对。不能补发整轮输入。 |
| 压缩、Goal、Plan | [手动压缩][compact]只确认收件，实测响应为 `{}`，后续通知才带原生回合 ID。保留通知关联和历史核对。[激活 Goal][goal]可能触发续跑，显式首轮先建立暂停目标。[批准计划接口][plan]面向新线程首轮，不能替代现有线程的计划确认。 |
| 长历史 | 9 轮样本的完整 `thread/read` 响应约 41 KB。只取末轮的 `itemsView: notLoaded` 约 595 字节，但没有用户消息 ID。重启后 `full` 分页可找回全部 9 轮，[旧存储读取][pages]仍可能逐页重建历史。保留 resume 的 `excludeTurns` 和需要模型提供方、完整前缀、消息身份的读取。不能把字节差当成端到端提速。 |
| 模型和插件 | [未知模型的默认窗口][model]仍为 272,000，显式配置受模型上限约束。保留[自定义模型目录][catalog]。[`plugin/reconcile`][reconcile]的变更清单不能证明当前会话已加载指定版本的技能，保留[安装及读取校验][plugin]。 |
| 重连提示和表单 | [错误通知][retry]提供 `willRetry`，次数来自[可变提示文本][reconnect]。次数只能辅助展示，不能驱动重试。将来若调整事件契约，优先把[文本识别][web]收回协议层。业务表单 `linksense/form/request` 与原生 `item/tool/requestUserInput` 是不同通道，不能靠换驱动补齐其他 Agent 的写入确认。 |

**需要单独决定的风险**。实测预热但没有写入历史的线程和不存在的线程都返回 `-32600` 及相同的缺失历史错误。[普通续聊][missing]遇到该错误允许重建线程。如果原生历史确实丢失，界面旧消息不能证明模型还拥有旧上下文。分叉、压缩和恢复已有保护。建议区分从未执行的预热记录和已有持久化回合的记录，再决定后者的提示和恢复方式。本次未更改旧会话恢复策略。

## Vercel Harness 能复用到哪里

[版本 1.0.211 的桥接清单][bridge]仍带 Codex 0.172.0，LinkSense 的[依赖补丁][patch]只对齐 Codex 0.177.4 和 ws 8.23.1。对照[已发布源码][provenance]，可参考其[按游标重连][cursor]和[消息去重][dedupe]。有三项差异会影响直接替换。

- [原生驱动][driver]支持启动、恢复、干预和中断，缺少 LinkSense 当前使用的 Goal、分叉和历史核对。[手动压缩][vcompact]也未实现。
- [内置工具审批][approval]只接受全放行，驱动的服务端请求处理覆盖 `item/tool/call`，无法直接保留 Plan 的只读限制和交互式提问。
- 仅在**显式恢复挂起回合**且无法接回进程或回放已结束的日志时，[继续逻辑][cont]可能另发 `Continue.`。该行为会创建新回合，有重复使用工具的风险。普通连接重试和正常轮间续聊没有这个结论。

## 2026-12-16 复核

以 [Codex 0.178.0](https://github.com/openai/codex/releases/tag/rust-v0.178.0) 的二进制、导出协议和 0.177.4 创建的会话复测。Runner 调用的 21 个请求均保留。Vercel 的 Codex 适配器 1.0.213 仍内置 CLI 0.172.0，[当前补丁](../../patches/@ai-sdk__harness-codex@1.0.213.patch) 同步 CLI、WebSocket 依赖和安装锁。

- **运行中补充消息**。原生 `turn/steer` 可能发送 [`response.interrupt`](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/codex-api/src/endpoint/responses_websocket.rs#L1118-L1147)。网关只允许同一连接中上游声明的响应 ID 和 `discard_partial_items`，每个响应最多转发一次。完成帧与中断交错时继续传递原生回执。下一次创建响应后，旧 ID 失效。
- **网关额度**。HTTP 429 仅在同时匹配[原生错误类型和代码](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/app-server/README.md#L1127-L1135) 时交给 Codex 生成提示。v31 事件继续使用 `usageLimitExceeded`，让旧 API 和回退后的 Worker 能消费待投递事件。原生历史保留 `gatewaySpendLimitExceeded`，重试和终态取自原生通知。
- **历史与恢复**。实测 40,001 字节仍截断，同一 `clientUserMessageId` 仍可产生两个回合，手动压缩仍需等通知。保留现有分片、幂等和通知关联。新增的 `thread/images/read` 依赖分页读取生成的引用，当前 `thread/read` 调用不生成此类引用。
- **其他适配器**。Pi 1.10.0 的短历史压缩仍以异常表示，Vercel Pi 1.0.214 仍丢弃压缩结果，保留摘要校验。DeepSeek Harness 0.3.0-rc.2 直接使用 Vercel ACP 的手动压缩能力声明。未打补丁的 ACP 在模型结束前没有输出文本，也未提供工具原名字段，保留流式输出补丁并补入标准 `name`。私有配置继续限制 Plan 写入与 Goal 轮次。

## 如何复核

- [旧历史脚本][history]用 0.154.0、0.172.0 各自写入两轮，再用 0.177.4 读取和续聊。两组均通过上下文完整性、目标前分叉、普通分叉、原线程保持、Goal、中断和重启检查。每组 6 次本地模型请求，无外部推理。
- 在独立空 HOME 中直连 0.177.4，40,000 字节原样到达，40,001 字节被截断。同一组 8 项输入（4,000、4,001、8,192、39,999、40,000、40,001、60,000 字节及 36,000 字节中文）经 LinkSense 处理后从 95 项减少到 12 项，额外文本从 11,038 减至 1,222 字节。计量只包含各项 value，不含键、JSON 包装和历史。
- [Worker 升级测试][worker-test]在候选镜像新增上述预算和分叉边界检查。分支验证[复用候选 Runner，置换旧依赖][candidate]，与实际旧二进制的本地历史测试互补。没有验证客户机器上的非标准历史或真实外部模型质量。

[base]: https://github.com/LingX-AI/LinkSense/tree/6b95cde81392280e18b9148af0767d35efdcb682
[routing]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/server.ts#L2034-L2074
[child]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/harness/child.ts#L84-L95
[pool]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/process-pool.ts#L5948-L5974
[client]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/codex/json-rpc-client.ts#L91-L193
[knowledge]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/public-knowledge/runtime.ts#L623-L684
[archive]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/controller/agent-packages.ts#L94-L129
[native]: ../../apps/runner/src/codex/
[docker]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/deploy/docker/Dockerfile.runner#L126-L164
[compat]: ../../packages/shared/src/agent-runtime.ts
[release]: ../../.github/RELEASING.md#独立发布-agent-runtime
[pins]: ../../packages/ai-adapter/src/versions.ts
[openai]: https://developers.openai.com/codex/app-server/
[context]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/context/world_state/additional_context.rs#L29-L77
[truncate]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/utils/string/src/truncate.rs#L1-L102
[budget]: https://github.com/LingX-AI/LinkSense/commit/a66f8278b60006830370ae554004e903c76cdf4b
[fork]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L631-L642
[regen]: https://github.com/LingX-AI/LinkSense/commit/bd080359133048e97a86021a27579fcb6bc7b46c
[fork-source]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/thread_rollout_truncation.rs#L154-L264
[user-id]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server/src/request_processors/turn_processor.rs#L761-L783
[start]: ../../apps/runner/src/start-operation.ts
[compact]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L1286-L1295
[goal]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/ext/goal/src/runtime.rs#L510-L558
[plan]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L1980-L1990
[pages]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server/src/request_processors/thread_processor.rs#L3512-L3575
[model]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/models-manager/src/model_info.rs#L20-L135
[catalog]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/codex/model-catalog.ts#L73-L130
[reconcile]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/plugin.rs#L202-L240
[plugin]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/codex/native-plugin-manager.ts#L363-L445
[retry]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/notification.rs#L60-L72
[reconnect]: https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/responses_retry.rs#L137-L198
[web]: ../../apps/web/src/features/conversations/use-codex-retry-notice.ts
[missing]: https://github.com/LingX-AI/LinkSense/blob/23d473cd9f17f9f6e13cea00c88163185c55bd5e/apps/runner/src/process-pool.ts#L6293-L6343
[bridge]: https://github.com/vercel/ai/blob/2c6308e770ace7cbce9d83e953e123571b5119ba/packages/harness-codex/src/bridge/package.json#L6-L9
[patch]: https://github.com/LingX-AI/LinkSense/blob/76aa78f1ccb9b8747885b4716413a992ddbcd029/patches/@ai-sdk__harness-codex@1.0.211.patch
[provenance]: https://registry.npmjs.org/-/npm/v1/attestations/@ai-sdk%2fharness-codex@1.0.211
[cursor]: https://github.com/vercel/ai/blob/2c6308e770ace7cbce9d83e953e123571b5119ba/packages/harness/src/utils/sandbox-channel.ts#L574-L641
[dedupe]: https://github.com/vercel/ai/blob/2c6308e770ace7cbce9d83e953e123571b5119ba/packages/harness/src/bridge/index.ts#L127-L164
[driver]: https://github.com/vercel/ai/blob/2c6308e770ace7cbce9d83e953e123571b5119ba/packages/harness-codex/src/bridge/codex-app-server-driver.ts
[vcompact]: https://github.com/vercel/ai/blob/2c6308e770ace7cbce9d83e953e123571b5119ba/packages/harness-codex/src/codex-harness.ts#L1036-L1048
[approval]: https://github.com/vercel/ai/blob/2c6308e770ace7cbce9d83e953e123571b5119ba/packages/harness-codex/src/codex-harness.ts#L246-L264
[cont]: https://github.com/vercel/ai/blob/2c6308e770ace7cbce9d83e953e123571b5119ba/packages/harness-codex/src/codex-harness.ts#L985-L1032
[history]: ../../scripts/codex-history-upgrade-smoke.mts
[worker-test]: ../../scripts/agent-runtime-history-smoke.mjs
[candidate]: ../../scripts/verify-agent-runtime-candidate.sh
