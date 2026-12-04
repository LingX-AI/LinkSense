# LinkSense macOS 工作台发布与验收手册

当前发布对象是 Apple Silicon 上的 LinkSense 工作台。产品行为、开发命令与更新源配置见 [Desktop README](../../apps/desktop/README.md#macos-workbench)。[旧版云端工具桥接](linksense-desktop-v1-cloud-local-tools-2026-11-26.md) 有单独的历史验收记录。

## 1. 准备

1. 在 Apple Silicon Mac 上使用 Xcode Command Line Tools、Go 1.27.3 和仓库指定的 Node.js、pnpm。Computer Use 验收需要可交互的 macOS 登录会话。
2. `security find-identity -v -p codesigning` 须列出有效的 `Developer ID Application` 签名身份。用 `xcrun notarytool store-credentials linksense-desktop-notary` 配置公证 profile。凭据由登录钥匙串或发布 runner 的秘密存储提供。
3. 在已批准的测试环境应用 `20261201193000_add_desktop_local_model_usage` 迁移，部署匹配的 API 和 Web 授权页。准备一个普通测试账号和管理端配置的实际模型。发布包构建时注入对应的 LinkSense HTTP(S) origin。
4. 如需发行自动更新，选择发布版本和相应渠道，按 [README 的签名更新流程](../../apps/desktop/README.md#releasing-a-verified-candidate) 配置更新目录、公钥、签名私钥引用和安装页。

## 2. 构建并核验

回环测试环境使用 ad hoc 开发包：

```sh
pnpm desktop:build -- --platform darwin/arm64 --server-url http://127.0.0.1:18173
```

Developer ID 发布包使用已配置的签名身份和测试实例：

```sh
LINKSENSE_DESKTOP_MACOS_SIGNING_IDENTITY='Developer ID Application: Organization (TEAMID)' \
  pnpm desktop:build -- --platform darwin/arm64 --server-url https://linksense.example.com --macos-release
```

1. 用 `hdiutil verify` 校验 DMG，再只读挂载。核对 app 为 ARM64，资源内包含固定版本的 `agent-desktop`、macOS helper、运行时 manifest 与预加载脚本。检查没有随包分发的 Codex、Node 或 Runner。
2. 用 `codesign --verify --deep --strict` 验证 app。正式包再检查 TeamIdentifier，对 app 与 DMG 分别运行 `xcrun stapler validate`，在干净 Mac 上验证 Gatekeeper 和首次打开。
3. 记录源版本、构建命令、DMG 大小、SHA-256 和签名结果。发布使用这里核验的同一份产物。

## 3. 验收工作台

用 WorkBuddy 验收时，在 Web 管理端的「模型服务 → 模型渠道」添加 `openai_compatible` 渠道。Base URL 使用服务端可访问的 `/v1` 基础地址，协议选择「Chat Completions 转换」。在渠道中启用对话模型 `workbuddy/deepseek-v4.1-flash`，在桌面设置点击「刷新模型列表」，再到本机任务选择该模型。密钥通过管理端配置。

1. **登录和本机 Codex**。打开干净安装，系统浏览器完成 `linksense-desktop://auth/callback` 回调。已登录的浏览器可复用自己的会话。完整退出和重启桌面端后，检查本机 `0600` 的凭据存储能恢复账号。退出登录后再次启动，确认桌面不再恢复会话。覆盖 Codex 缺失、版本低于 `0.172.0`、选择可执行文件以及兼容 CLI 握手后可用四种状态。
2. **本机任务与模型**。在 Web 管理端配置模型，在桌面设置刷新后确认出现在本机任务的模型列表。选目录，执行一次流式回复和带审批的实际文件操作，检查本机产物预览，并重启后续聊。停用当前模型后保留草稿并显式重选。在测试库核对新增推理用量的 `conversation_id` 和 `turn_id` 为空。Privacy Masking 或敏感数据保护开启时，检查模型请求被拒绝。
3. **会话隔离与云端阅读**。确认 Web 的列表、搜索和直链无法读取这台 Mac 的任务。桌面端能打开有权限的云端会话，读取历史和 SSE 增量，断线恢复后消息不重复。检查产物的预览、取消另存为、下载内容与在浏览器打开同一会话。断开服务器连接后，有效离线授权期内可查看本机历史和文件，恢复网络后再执行任务。
4. **交互**。核对浅色、深色、宽窄窗口和系统全屏。原生窗口按钮、蓝色 L、搜索与侧栏切换不重叠。用键盘打开和关闭预览，确认焦点回到原文件操作。记录实测窗口和输入响应。配置了签名更新源时，再检查渠道切换、更新验证、安装失败后的整包下载和本机回合运行期间的安装拦截。

## 4. 验收 Computer Use

先在专用测试窗口验证辅助功能权限缺失、拒绝和授权后的行为。随后从本机任务运行以下流程：

1. 模型提出观察请求后，由用户批准并选定一个窗口。查看观察结果，确认只包含选中窗口，邻窗不受影响。
2. 分别批准一次点击和 Unicode 文本输入。在确认前检查操作对象及完整输入，在目标窗口读回结果。再拒绝一次操作，确认没有产生输入。
3. 在任务进行时停止电脑操作，确认后续请求失去窗口访问，当前 Codex 回合仍可继续。检查选窗取消、授权到期和回合结束后的撤销。

`pnpm desktop:whitebox` 覆盖原生 WKWebView 流程。`pnpm desktop:whitebox:os` 检查系统浏览器和 Launch Services。`pnpm desktop:whitebox:engine` 用固定版本引擎操作隔离的 AppKit 窗口。三者为开发验收，正式签名包仍需在授权的系统账号上执行上述流程，并用目标 LinkSense 测试实例的真实模型复核推理。
