# LinkSense 桌面端的 macOS 权限引导

2026-12-14 · 基于本地 `feat` 的 `dae8055f` 和当前工作区、Electron 44.12.2、agent-desktop 1.4.0。

## 落地结果

已在现有 Electron 桌面端接入 [PermissionFlow 2.11.4](../../apps/desktop-next/native/permission-guide/Package.swift)，保留 `agent-desktop status` 读取权限。设置页和本机任务通过[同一套控件](../../apps/desktop-next/src/renderer/src/ComputerAccess.tsx)分别引导辅助功能和屏幕录制。自动化按需显示。主进程从正在运行的宿主解析应用路径，只接受主窗口主框架发来的白名单请求。[引导进程](../../apps/desktop-next/src/main/computer-guide.ts)启动后有时间上限，按需复查，不再运行批量申请命令。完成引导后用户仍需决定是否允许本次操作。

本地 arm64 包最低版本已统一为 macOS 13。已用独立应用数据目录和替身程序验证拒绝、关闭、撤销、复查、引导启动失败和恢复原审批状态。真实系统设置拖拽、授权后的实际读控件和截图、正式签名更新后是否保留授权仍需实机验收。构建和复测方式见[桌面端说明](../../apps/desktop-next/README.md#macos-computer-use-permissions)。

## 接入前的调研记录

下文记录改动前的实现与选型依据，代码行号和验证项以当时的工作区为准。

**建议保留现有授权检测，先完善 LinkSense 的引导入口和返回状态。** 如果产品要求每次只引导一项权限，并且悬浮面板也要显示 LinkSense 品牌和用户所选语言，建议让 Swift PermissionFlow 负责这个面板。

### 改动前的入口

[设置 → 设备与权限 → 计算机使用](../../apps/desktop-next/src/renderer/src/Settings.tsx#L215-L331) 有两个操作。主进程[只接受主窗口主框架的请求](../../apps/desktop-next/src/main/index.ts#L296-L325)，再由 [ComputerHost](../../apps/desktop-next/src/main/computer-host.ts#L95-L122) 调用随包提供的 [Vercel Labs agent-desktop 1.4.0](../../apps/desktop-next/scripts/prepare-computer-runtime.mjs#L17-L32)。

| 入口 | 实际行为 | 影响 |
| --- | --- | --- |
| 打开系统设置 | [`permissions --guide`](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/crates/macos/src/system/permissions/permission_guide.rs#L20-L59) 自动选择缺失的辅助功能和屏幕录制，按顺序打开对应面板 | 两项都已有权限时会返回 `not_needed`，不保证打开设置。两项都缺时不能只选其中一项 |
| 请求权限 | [`permissions --request`](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/crates/macos/src/system/permissions/mod.rs#L121-L155) 依次尝试请求辅助功能、屏幕录制和自动化 | 当前版本[没有命令必须使用对 System Events 的自动化权限](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/docs/install.md#permissions)，不建议把它设为默认前置条件 |

内置 [macOS 原生面板](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/crates/macos/src/system/permissions/permission_guide_bridge.m#L427-L555) 支持拖入应用、跟随系统设置窗口、定时检查和自动进入下一步。它显示宿主图标和名称，部分固定英文说明仍写着 `agent-desktop`。上游[先识别负责启动的进程，再回溯应用包](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/crates/macos/src/system/permissions/permission_guide.rs#L130-L167)，因此打包验收要从 Finder 启动 LinkSense 并核对实际被授权的应用。

### 当时需要补齐的行为

1. **区分运行时可用和权限就绪。** [状态解析](../../apps/desktop-next/src/main/computer-status.ts#L45-L63) 在运行时正常应答时返回 `available: true`，即使辅助功能被拒绝。当前界面只据此显示「此 Mac 已就绪」。建议按任务实际需要显示状态，操作应用看辅助功能，截图看屏幕录制。自动化列为按需。
2. **区分引导启动和授权完成。** 当前 `launch()` 忽略输出，350 毫秒后只查一次状态。[命令结果](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/crates/core/src/commands/permissions.rs#L12-L30) 中的 `data.guide` 可以是 [`started`、`already_running`、`not_needed`](https://agent-browser.dev/desktop/commands/system#permissions)，应分别提示并处理启动失败。命令中的权限字段直接在 `data` 里，不能照搬 `status` 的 `data.permissions` 解析。
3. **回到 LinkSense 时复查。** [现有刷新逻辑](../../apps/desktop-next/src/renderer/src/Settings.tsx#L122-L134) 依赖进入设备页或手动刷新。建议在引导返回或窗口重新获得焦点时调用一次 `computerStatus()`，合并重复请求。原生面板[已有自己的检测](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/crates/macos/src/system/permissions/permission_guide.rs#L86-L111)，桌面端无需长期开启轮询。
4. **按操作触发。** 本机任务第一次需要操作应用或截图时，提示用途并允许取消。单项授权优先打开对应设置页，只有用户主动选择完整配置时才走现有两步引导。授权完成后让用户回到原任务，保留[任务操作审批和锁屏撤销](../../apps/desktop-next/src/main/computer-mcp.ts)，不自动重放写操作。云端任务不请求本机权限。

## Electron 怎么接入 PermissionFlow

[Electron 的 systemPreferences](https://www.electronjs.org/docs/latest/api/system-preferences) 能检查或提示辅助功能，能查询录屏状态。`askForMediaAccess` 只支持麦克风、摄像头。[原生文件拖拽](https://www.electronjs.org/docs/latest/tutorial/native-file-drag-drop) 和 [node-mac-permissions](https://github.com/codebytere/node-mac-permissions) 也各自提供部分能力。这些 API 没有提供跟随系统设置的完整面板。

**Electron 要复用 PermissionFlow 的悬浮窗，需要额外接入 macOS 原生代码。** [Electron 官方示例](https://www.electronjs.org/docs/latest/tutorial/native-code-and-electron-swift-macos) 用 Objective-C++ 桥接 JavaScript 和 SwiftUI。[上游 v2.11.4](https://github.com/jaywcjlove/PermissionFlow/releases/tag/v2.11.4) 只提供 [Swift 库](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/Package.swift#L1-L61)，没有可直接导入的 Electron 模块。构建至少需要 Swift 6.1 工具链，权限面板仅支持 [macOS 13 及以上](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/README.zh.md#L139-L148)。[MIT 许可](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/LICENSE#L1-L13) 允许修改和商用分发，随包分发代码或其实质部分时须保留版权与许可声明。

### MyGo 和 Swift 库的差别

[MyGo 插件](https://mygo.run/docs/plugins/permissionflow) 把检查、请求、等待和引导分别封装为 `Check`、`Request`、`Wait` 和 `Guide`。页面通过应用自己的 Go 绑定调用。[插件声明](https://github.com/egoist/mygo/blob/ecab2f8b2c1d9c9572da6a5d6168bf96fd425290/plugins/permissionflow/NOTICE.md#L3-L10) 写明，MyGo 参考了 PermissionFlow 的交互并用 Go 独立实现。

Swift 的 [`authorize`](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/Sources/PermissionFlow/PermissionFlowController.swift#L56-L90) 通过主执行器打开系统设置，按需显示 [AppKit 与 SwiftUI 悬浮窗](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/Sources/PermissionFlow/UI/FloatingDropPanel.swift#L1-L12)，随后返回。辅助功能、屏幕录制和输入监控支持[拖拽引导](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/Sources/PermissionFlow/PermissionFlowPane.swift#L45-L76)，摄像头与麦克风不显示面板。[窗口跟踪](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/Sources/PermissionFlow/Tracking/SettingsWindowTracker.swift#L86-L103) 先读取窗口位置，已有辅助功能权限时再监听窗口变化，[默认不会为跟踪弹出授权请求](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/Sources/PermissionFlow/PermissionFlowConfiguration.swift#L10-L25)。

若用独立辅助程序展示面板，应通过 `suggestedAppURLs` 显式传入 `LinkSense.app`。未指定时会尝试使用[当前宿主的应用包](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/Sources/PermissionFlow/PermissionFlowController.swift#L141-L158)。注册候选应用就可能触发 `onDrop`，因此应由实际使用权限的进程复查授权结果。库内的[屏幕录制、输入监控和摄像头状态检测需另行注册](https://github.com/jaywcjlove/PermissionFlow/blob/65434c9ae04dba97cf52c1dffbe3e4e62b547c82/README.zh.md#L436-L463)。

上游支持[配置显示语言和候选应用](https://github.com/jaywcjlove/PermissionFlow/blob/v2.11.4/README.zh.md#本地化)。建议由主进程限定允许引导的权限类型，并从已安装的应用包解析路径。Swift 只展示引导，实际权限继续交由 LinkSense 调用的运行时复核，同一次点击只显示一套面板。

### 建议的交互

```text
本机任务要操作应用
  ├─ 已有辅助功能权限 → 按当前任务的审批规则执行
  └─ 尚未授权 → 说明原因 → [前往授权] [暂不使用]
                          ↓
             系统设置 + 可拖拽的 LinkSense.app
                          ↓
                  返回时由运行时复查
                  ├─ 已授权 → 回到原任务
                  └─ 仍缺失 → 保留草稿，允许重试

用户需要截图 → 以相同方式单独检查屏幕录制
```

### 调研阶段的验证与发布前检查

- 已核对本地 arm64 包、内置命令版本、`permissions --help` 和上游固定版本源码。运行 `node --test --experimental-strip-types test/computerStatus.test.ts`，3 项通过。另用[上游权限样例](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/tests/fixtures/contract/inventory-permissions_without_and_with_the_guide.json) 复核了运行时可用与辅助功能缺失同时成立的情况。
- [打包配置](../../apps/desktop-next/electron-builder.yml#L47-L56) 仍声明 macOS 12.0。本地 arm64 包的 Info.plist 是 12.0，主程序与 Electron Framework 的 Mach-O 最低版本均为 13.0，与 [Electron 44 官方要求](https://www.electronjs.org/blog/electron-44-0) 一致。建议发布前统一为 13.0。
- 未触发真实授权、未编译 Swift 桥接。正式验收需覆盖只缺一项、两项均缺、全部已授权、取消、重复点击、撤销后返回，以及实际任务读控件与截图。当前 [ComputerHost](../../apps/desktop-next/src/main/computer-host.ts#L20-L38) 仅在 macOS 启用。
