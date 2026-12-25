# 豆包工作独立客户端与 LinkSense Desktop 对照

> **对照基线已变（2026-12-11）。** 本文的 LinkSense 对照基线 `c6ffff23` 对应的 `apps/desktop`（Go + MyGo）已于 2026-12-11 删除，“手机遥控”“远程任务”等条目描述的是已移除的旧端能力（远程控制 v1 不做）。现行实现是 `apps/desktop-next`（Electron），见 [Desktop README](../../apps/desktop-next/README.md)。豆包工作侧的现场观察仍然有效。

调研日期为 2026 年 12 月 9 日。界面记录来自本机打开的豆包工作独立客户端。安装包 `Info.plist` 显示 `2.39.25`，运行中的设置界面显示 `2.40.3`。飞书官方说明将独立 PC、豆包内和飞书内列为不同入口，企业能力视登录身份与开通范围而定。LinkSense 的对照基线为 `feat` 的 `c6ffff235ed8ad9baa8194ee7f1c637a3dd03435`，文中源码链接指向本轮改动所在的工作树。[豆包工作官网][D1] · [独立端与飞书入口说明][D3]

## 功能对照

| 功能 | 豆包工作独立端现场观察与公开资料 | LinkSense 现成能力与适配判断 |
| --- | --- | --- |
| 新任务与运行位置 | 现场看到新任务快捷键 `⌘N`，输入区可选择本地电脑或云电脑，也可从文件夹创建项目。官方介绍另有可观察、可接管的虚拟桌面。[字节发布说明][D2] | 保留新任务中可发现的运行位置和独立历史。云端直接复用 LinkSense Runner 与 Web 会话，本机选择一个文件夹交给本机 Codex。沿用「本机 / 云端」命名。项目与虚拟桌面属于已确认的范围外。[工作台路由][L1] · [位置选择][L2] · [Runner 调用][L4] |
| 运行权限与模型 | 现场看到本机有「始终询问 / 按需询问 / 允许所有」菜单。官方确认模型选择与授权内操作。具体审批触发规则和沙箱实现未实测。[飞书能力概览][D4] · [授权边界][D3] | 已有「按需确认 / 仅限沙箱」与 LinkSense 服务端模型目录。可借鉴随任务展示权限的方式，保留两种策略及就地「允许一次 / 拒绝」。[桌面手册][L5] · [本机任务组件][L6] |
| 执行与产物 | 现场看到右侧会话摘要，含产物、技能和最近文件。字节公开说明覆盖从任务过程到文件产出，腾讯 WorkBuddy 官方文档也把任务产物与文件夹入口放在右侧。[字节发布说明][D2] · [WorkBuddy 首个任务][W2] | 优先复用本机任务概览的 Codex 实时计划、运行上下文、文件变更和审查。文本产物就近预览，其他格式交给系统文件管理器。云端下载走同一 Web 会话。[任务概览][L7] · [预览降级][L8] · [云端页面][L3] |
| 手机遥控 | 现场看到同账号启用、可选保持唤醒及扫码到豆包手机入口。飞书确认跨端发起、查看、补充任务与授权下的手机控制。本次观察未连接手机或启用控制。[全端任务说明][D3] · [飞书能力概览][D4] | 已有 Desktop 主动选择一个目录并连接、用手机扫码打开同实例 Web、同账号登录，以及启动、继续最近远程任务和停止。可以提高已有入口的可发现性，并明确连接、授权目录、断开与离线状态。保留 HTTPS 和仅限沙箱边界。[Desktop 远程界面][L9] · [桌面手册][L10] · [API 权限范围][L11] |
| 入门与角色模板 | 现场看到新任务提示推荐和独立工作台角色模板画廊。官方说明描述了按职业角色提供的工作伙伴库，画廊与伙伴的映射关系未核实。[核心功能说明][D3] | 本机已有三个示例，点击仅填草稿并把焦点交回输入区，适合继续作为轻量引导。更完整的能力和应用从 Web 打开。[示例清单][L12] · [填充交互][L13] · [Web 路由][L14] |
| 自动任务 | 现场看到新建按钮与示例。飞书官方描述可视化配置、云端调度、历史和结果。腾讯 WorkBuddy 亦有手动、对话和模板创建。[豆包定时任务][D3] · [WorkBuddy 定时任务][W3] | 复用 Web `/automations` 的创建、模板与历史。有相关上下文时可在系统浏览器打开。调度继续由 Web 服务负责。[Web 路由][L14] · [现有模板][L15] |
| 技能、插件、连接与 AI 同事 | 现场看到技能及插件目录和 AI 同事入口，后者在观察账户提示组织开通。官方说明技能、授权连接与组织协作范围。[豆包核心功能][D3] · [飞书 AI 同事协作][D5] | Web `/capabilities` 已有技能、插件和连接管理，应用也可在 Web 使用。保持 Web 可发现性，桌面继续聚焦任务。组织协作中的 AI 同事和云端应用有各自的产品语义。[Web 路由][L14] |
| 云盘 | 现场看到上传和最近项。飞书官方描述云盘或云文档可作为任务结果去向，未核实独立端云盘的版本、共享或保留规则。[成果与自动任务说明][D3] | Web `/knowledge-bases?tab=artifacts` 已有任务产物库，可与知识材料分开打开。本机侧继续显示所选目录内的任务变更与产物。[资源库实现][L16] · [本机概览][L7] |
| AI 浏览器 | 现场可见入口。官方另描述授权的浏览器操作能力。[授权边界][D3] | 用户已明确排除独立浏览器产品。桌面云会话遇到只能在 Web 完成的浏览器审批时，已有系统浏览器交接。[Web 交接][L17] |
| 设置 | 独立端设置在原窗口内打开。左侧搜索和分类，右侧展示当前分区和行级控件。现场输入「模型」可定位默认模型。 | 搜索式弹窗保留背景任务和草稿。分类覆盖连接、模型、远程控制、Codex、外观和更新。默认模型复用账户配置。[设置实现][L18] |

## 实施优先级

1. **先说清任务会在哪里运行。** 桌面默认开本机新任务，切换模式进入不同历史视图。云任务走现有 Runner，与同一 LinkSense 实例、同一账号下的 Web 共用 `/conversations/:id`。不同前端打开的是同一条会话。云端功能不足或旧服务端缺少 `desktop_cloud_tasks` 时沿用「在网页中打开」。本机任务走私有 App Server，历史保存在实例 ID、origin 与账号隔离的 `CODEX_HOME`。模型经远程网关调用和本机历史隔离同时成立。[工作台路由][L1] · [云端页面][L3] · [Runner 调用][L4] · [桌面手册][L5]
2. **让运行中和交付后的下一步容易找到。** 复用 composer 的文件夹、模型和权限控件，示例留在其后。运行计划、审批、执行上下文和产物继续围绕当前任务展示。先核对窄窗口里主操作可达、详情推出后焦点可返回、无预览格式能够打开文件位置，再考虑增加导航。[本机任务][L6] · [任务概览][L7] · [产物预览][L8] · [WorkBuddy 新建任务][W1]
3. **把远程控制作为对本机的单独授权。** Web `/desktop/remote` 依赖电脑在线、当前登录同一 HTTPS 实例和账号，以及桌面明确选择目录。浏览器只显示连接、目录名称与最近远程任务状态，可启动、续跑和停止。执行及历史仍在本机，浏览器没有通用的本机历史或文件入口。验收关注授权前、成功、失联、撤销四种状态，以及浏览器扫码登录后仍能回到控制页。[桌面手册][L10] · [Desktop 远程界面][L9] · [API 权限范围][L11]
4. **设置就在当前任务上打开。** 搜索定位分区，关闭后返回原任务。沿用现有 Web 导航访问自动化、资源库和能力管理。[Web 路由][L14] · [设置实现][L18]

豆包的手机连接、长任务、自动化运行、云盘和企业权益记录来自界面观察与官方资料。LinkSense 的代码对照用于确定实现范围，安装版验证单独记录。

[D1]: https://www.doubao.com/work
[D2]: https://www.bytedance.com/newsroom/introducing-doubao-work?locale=zh
[D3]: https://www.feishu.cn/content/article/7677519271848610746
[D4]: https://www.feishu.cn/hc/zh-CN/articles/257240089464-%E5%BF%AB%E9%80%9F%E4%BA%86%E8%A7%A3%E9%A3%9E%E4%B9%A6-ai
[D5]: https://www.feishu.cn/hc/zh-CN/articles/953442967119-%E5%9C%A8%E7%BE%A4%E8%81%8A%E4%B8%AD%E4%B8%8E-ai-%E5%90%8C%E4%BA%8B%E5%8D%8F%E4%BD%9C
[W1]: https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Task-Bar
[W2]: https://www.codebuddy.cn/docs/workbuddy/FirstTask
[W3]: https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide
[L1]: ../../apps/web/src/App.tsx#L321
[L2]: ../../apps/web/src/features/desktop-workbench/execution-picker.tsx#L18
[L3]: ../../apps/web/src/features/desktop-workbench/cloud-task.tsx#L18
[L4]: ../../apps/api/src/modules/conversations/service.ts#L10036
[L5]: ../../apps/desktop/README.md#product-boundary
[L6]: ../../apps/web/src/features/desktop-workbench/local-task.tsx#L127
[L7]: ../../apps/web/src/features/desktop-workbench/local-task-overview.tsx#L33
[L8]: ../../apps/web/src/features/desktop-workbench/local-artifact-preview.tsx#L138
[L9]: ../../apps/web/src/features/desktop-remote/desktop-remote-control.tsx#L36
[L10]: ../../apps/desktop/README.md#browser-control
[L11]: ../../apps/api/src/modules/desktop-remote/routes.ts#L23
[L12]: ../../apps/web/src/features/desktop-workbench/local-task.tsx#L137
[L13]: ../../apps/web/src/features/desktop-workbench/local-task.tsx#L1699
[L14]: ../../apps/web/src/App.tsx#L517
[L15]: ../../apps/web/src/pages/automation-pages.tsx#L182
[L16]: ../../apps/web/src/pages/knowledge-base-pages.tsx#L204
[L17]: ../../apps/web/src/pages/conversation-pages.tsx#L6621
[L18]: ../../apps/web/src/features/desktop-workbench/desktop-settings.tsx
