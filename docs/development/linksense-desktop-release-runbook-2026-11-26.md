# LinkSense macOS 工作台发布与验收手册

> **已取代（2026-12-11）。** 本手册描述的 `apps/desktop`（MyGo/Go）应用及其 `desktop:*` 构建、白盒、签名更新流程已随该应用删除，文中的 `../../apps/desktop/README.md` 链接不再有效。现行桌面应用是 `apps/desktop-next`（Electron），开发与打包入口见 [Desktop README](../../apps/desktop-next/README.md) 和根 `desktop-next:*` 脚本；删除范围与遗留见 [删除记录](./linksense-desktop-parity-2026-12-11.md)。本文仅保留为旧发布流程的历史记录，其中与签名、公证、Gatekeeper 验收相关的通用要求仍可参考。

当前发布对象是 Apple Silicon 上的 LinkSense 工作台。产品行为、开发命令与更新源配置见 [Desktop README](../../apps/desktop/README.md#desktop-workbench)。[旧版云端工具桥接](linksense-desktop-v1-cloud-local-tools-2026-11-26.md) 有单独的历史验收记录。

## 1. 准备

1. 在 Apple Silicon Mac 上使用 Xcode Command Line Tools、Go 1.27.3 和仓库指定的 Node.js、pnpm。Computer Use 验收需要可交互的 macOS 登录会话。
2. 对外签名发布时，`security find-identity -v -p codesigning` 须列出有效的 `Developer ID Application` 身份，并用 `xcrun notarytool store-credentials linksense-desktop-notary` 配置公证 profile。内部 ad hoc 包可跳过该项，但不能作为正式外部分发包。
3. 在已批准的测试环境应用 `20261201193000_add_desktop_local_model_usage` 迁移，部署匹配的实例描述、API 和 Web 授权页。准备一个普通测试账号和管理端配置的实际模型。
4. 如需发行自动更新，选择发布版本和相应渠道，按 [README 的签名更新流程](../../apps/desktop/README.md#releasing-a-verified-candidate) 配置更新目录、公钥、签名私钥引用和安装页。

## 2. 构建并核验

通用 ad hoc 包不固定服务器：

```sh
pnpm desktop:build -- --platform darwin/arm64
```

内部或企业固定实例包显式传入服务器：

```sh
pnpm desktop:build -- --platform darwin/arm64 --server-url http://127.0.0.1:18173
```

Developer ID 通用发布包使用已配置的签名身份：

```sh
LINKSENSE_DESKTOP_MACOS_SIGNING_IDENTITY='Developer ID Application: Organization (TEAMID)' \
  pnpm desktop:build -- --platform darwin/arm64 --macos-release
```

1. 用 `hdiutil verify` 校验 DMG，再只读挂载。核对 app 为 ARM64，资源内包含固定版本的 `agent-desktop`、macOS helper、运行时 manifest 与预加载脚本。检查没有随包分发的 Codex、Node 或 Runner。通用包必须没有固定 origin，固定实例包必须只含预期 origin。
2. 用 `codesign --verify --deep --strict` 验证 app。正式包再检查 TeamIdentifier，对 app 与 DMG 分别运行 `xcrun stapler validate`，在干净 Mac 上验证 Gatekeeper 和首次打开。
3. 记录源版本、构建命令、DMG 大小、SHA-256 和签名结果。发布使用这里核验的同一份产物。

## 3. 验收工作台

用 WorkBuddy 验收时，在 Web 管理端的「模型服务 → 模型渠道」添加 `openai_compatible` 渠道。Base URL 使用服务端可访问的 `/v1` 基础地址，协议选择「Chat Completions 转换」。在渠道中启用对话模型 `workbuddy/deepseek-v4.1-flash`，在桌面设置点击「刷新模型列表」，再到本机任务选择该模型。密钥通过管理端配置。

1. **服务器、登录和本机 Codex**。通用包首次启动输入 origin，通过现有同源 API 网关验证 `/api/v1/system/desktop-instance`，确认完整域名和实例名称后保存。HTTP 必须二次确认，跨 origin 重定向必须失败。`linksense-desktop://connect?origin=...` 只能预填并进入确认页。随后由系统浏览器完成 `linksense-desktop://auth/callback` 回调。登录和会话恢复均不出现系统凭据弹窗。完全关闭后重启，确认应用通过本地加密会话恢复登录，数据目录中没有明文凭据。退出登录后再次启动，确认应用回到登录页。旧版本升级后重新登录同一实例和账号，核对本机历史仍可打开。覆盖 Codex 缺失、版本低于 `0.174.0`、选择可执行文件以及兼容 CLI 握手后可用四种状态。
2. **本机任务与模型**。在 Web 管理端配置模型，在桌面设置刷新后确认出现在本机任务的模型列表。选目录，执行一次流式回复和带审批的实际文件操作，检查本机产物预览，并重启后续聊。停用当前模型后保留草稿并显式重选。在测试库核对新增推理用量的 `conversation_id` 和 `turn_id` 为空。Privacy Masking 或敏感数据保护开启时，检查模型请求被拒绝。
3. **会话和实例隔离**。分别在 Desktop 新建本机与云端任务。用同一实例和账号从 Web 打开同一云端会话 ID，确认 Desktop 和 Web 都能读取、继续和停止这条会话。确认本机会话仍无法通过 Web 列表、搜索和直链读取。断开服务器后，在有效离线授权期内查看本机历史和文件，恢复网络后继续执行。切换服务器后检查原 runtime 已停止，凭据和 `CODEX_HOME` 按实例和账号隔离。
4. **交互**。核对浅色、深色、系统全屏，以及 720×540、900×600、1200×800 的侧栏展开和收起。顶栏不显示 Logo 或字标，原生窗口按钮、搜索与侧栏切换不重叠。新任务的文件夹、模型和发送按钮无需滚动即可命中。运行中任务覆盖审批、Computer Use、长标题、长文件名、focused 与 docked 产物预览，左右底边误差不超过 1px。用键盘打开和关闭预览，确认焦点回到原文件操作。配置了签名更新源时，再检查渠道切换、更新验证、安装失败后的整包下载和本机回合运行期间的安装拦截。
5. **诊断与可靠性**。导出诊断后确认只有固定状态、版本、权限、稳定错误码和无内容性能指标，缺失指标为 `null`。报告不得包含服务器 URL、账号或会话标识、路径、文件名、提示词、命令、输出、截图或原始日志。运行 `desktop:acceptance` 时必须完成已安装 Codex 的 schema allowlist、异常帧、进程退出、审批与问题清理、长历史和恢复测试。
6. **浏览器控制**。在 HTTPS 实例的 Desktop 授权一个目录，在同账号的 Web 控制页发起、继续和停止任务。确认 Web 仅能读取控制状态和目录名称。断开连接后确认 Web 无法发起新任务。

## 4. 验收 Computer Use

先在专用测试窗口验证辅助功能权限缺失、拒绝和授权后的行为。随后从本机任务运行以下流程：

1. 模型提出观察请求后，由用户批准并选定一个窗口。查看观察结果，确认只包含选中窗口，邻窗不受影响。
2. 分别批准一次点击和 Unicode 文本输入。在确认前检查操作对象及完整输入，在目标窗口读回结果。再拒绝一次操作，确认没有产生输入。
3. 在任务进行时停止电脑操作，确认后续请求失去窗口访问，当前 Codex 回合仍可继续。检查选窗取消、授权到期和回合结束后的撤销。

`pnpm desktop:whitebox` 覆盖原生 WKWebView 流程。`pnpm desktop:whitebox:os` 检查系统浏览器和 Launch Services。`pnpm desktop:whitebox:engine` 用固定版本引擎操作隔离的 AppKit 窗口。三者为开发验收，正式签名包仍需在授权的系统账号上执行上述流程，并用目标 LinkSense 测试实例的真实模型复核推理。
