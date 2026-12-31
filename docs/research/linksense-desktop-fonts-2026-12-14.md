# LinkSense 桌面端简体中文字体选型

2026-12-14 · 仅供评审，未改动应用。

建议 **macOS 跟随系统，用苹方简体搭配 SF**。Windows 保留系统字体作为基准，先用 **OPPO Sans 4.0** 试排简体中文界面。它能在一个原版文件中提供三档需要的字重，且包内许可明确提到软件捆绑。如果不希望增加字库体积，Windows 优先采用系统方案。

## 实际渲染

[桌面样式](../../apps/desktop-next/src/renderer/src/styles.css) 把 Inter 放在最前，[Web 样式](../../apps/web/src/index.css) 顺序为苹果系统字体优先。[现有字号](../../apps/desktop-next/src/shared/desktop-density.css) 保持不变。正文和导航用常规字重，选中项使用 500，标题使用 600。代码保留等宽字体。只讨论简体中文界面，日文等其他语种沿用对应的系统回退。

用 macOS 15.8.1 上的本地 LinkSense 0.1.0 包在隔离目录内试排。Electron 44.12.2，简体中文，窗口 1010 × 654，2 倍屏。通过 Chromium 的 `CSS.getPlatformFontsForNode` 核对了「模型」页标题、当前菜单和混排样句。实际中文已经命中苹方。切换到 `system-ui` 后，英文和数字从 Inter 换为系统 SF，中文保持苹方。五种方案下该页侧栏标签和设置行均未横向溢出。

下表仅比较同一条 14px、400 字重的样句「已完成 12 项任务，正在为 LinkSense 生成本周的进度报告。」三款国产字体同时排中英文。宽度使用 DOM Range 在 Mac 上测得，不能据此推算所有文本的宽度或 Windows 显示效果。体积为试用的原版 TTF 总量，未测安装包压缩增量或启动开销。

| 方案 | 样句宽度 | 所需额外字库 |
| --- | ---: | --- |
| 现版 Inter 与苹方 | 378.2 px | 沿用现有文件 |
| macOS 系统 | 376.0 px | 调用本机字体 |
| OPPO Sans 4.0 | 363.3 px | 21.7 MiB，单个可变字体，字重轴 100–700 |
| vivo Sans SC VF | 376.6 px | 42.4 MiB，OS 版简体，字重轴 100–850、光学尺寸轴 10–22 |
| 阿里巴巴普惠体 3.0 | 372.2 px | 24.2 MiB，55 Regular、65 Medium、75 SemiBold |

## 系统字体

- macOS 简体中文用本机 [PingFang SC](https://developer.apple.com/fonts/system-fonts/)，正文 Regular，选中项 Medium，标题 Semibold。英文和数字沿用系统 [SF Pro](https://developer.apple.com/fonts/)。仅调用本机字体。
- Windows 11 的英文和数字可用 Segoe UI Variable，简体中文以 [Microsoft YaHei UI](https://learn.microsoft.com/en-us/windows/apps/design/signature-experiences/typography) 为基准。它有 Light、Regular、Bold 三档。按 [微软授权说明](https://learn.microsoft.com/en-us/typography/fonts/font-faq)，不把系统字体复制进安装包。

## Windows 候选与许可

| 字样与观察重点 | Windows 安装包和源码分发 |
| --- | --- |
| [OPPO Sans 4.0](https://www.coloros.com/article/A00000074/) 优先看小字号字距和数字辨识度 | 从左侧官网点击下载，包内 `OPPO Sans 4.0 License Notice.txt` 第 2 节明确允许除字体软件外的应用嵌入原版字体并随应用分发、销售。须在软件里醒目标注，副本保留版权声明和协议。禁止修改字体，禁止单独分发或单独售卖。 |
| [vivo Sans](https://developers.vivo.com/doc/d/314fa33cbaec4a93be351cd44757d9d9) 字面率 91%，看多行消息是否拥挤 | [官方包](https://developersstatic.vivo.com/developers/1cdcaef3b39848f290bf90346642ed1d/20241022/vivo%20Sans.zip) 内许可协议第 2 节允许分发和销售使用该字体创作的 App。须在软件里注明，保留版权声明和协议。禁止改编和单独分发。未明示允许随包分发字库原件，建议先确认。 |
| [阿里巴巴普惠体 3.0](https://www.alibabafonts.com/) 对照 55 Regular、65 Medium 和 75 SemiBold | [法律声明](https://www.yuque.com/yiguang-wkqc2/hgpff0/nus9wiinq4aeiegy) 允许免费商用，未明确授权安装包或源码仓库再分发。转换、拆分、转授权需书面许可。 |
| [思源黑体简体中文版](https://github.com/adobe-fonts/source-han-sans/releases) 作为开源备选 | [OFL 1.1](https://github.com/adobe-fonts/source-han-sans/blob/release/LICENSE.txt) 允许随包、单独再分发及修改。保留版权声明和许可，字体继续按 OFL 分发，不得单卖，修改版未经书面许可不得沿用保留名 Source。 |

OPPO、vivo 的许可均可撤销。建议不在公共仓库单独提供这些字库，也不自行裁剪或转码。若要求字体能随源码单独再分发，优先评估思源黑体。

## 定稿前验证

Windows 实机尚未验证。建议在 100%、125%、150% 系统缩放下对照系统字体和 OPPO Sans 4.0，检查 13px 导航、14px 正文、数字与标点、长模型名截断，以及设置和聊天之间的字重一致性。另测离线启动首帧、字库加载前后的换行和内存占用。
