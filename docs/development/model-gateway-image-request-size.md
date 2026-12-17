# 模型网关请求体积与图片历史

## 原因和边界

`view_image` 查看过的图片会作为内联图片继续出现在 Codex 的模型请求中。原始图片数据可能在原生上下文整理之前就超过 HTTP 请求体积限制，因此再次点击“继续”仍然携带相同的大请求。网关健康检查成功并不代表这个请求能够通过。

网关的默认请求上限从 32 MiB 调整为 **128 MiB（134,217,728 字节）**。HTTP 的 Content-Length 与分块读取、WebSocket 的输入消息与队列，以及最终转发的请求均保留有界检查。认证与模型授权在图片解码之前完成。

## 图片处理

支持图片的模型在请求不超过 32 MiB 且未超过转发上限时直接使用原内容。超过任一阈值时，网关只处理当前请求里的 `input_image`，包括旧会话的工具输出。原文件、持久化会话历史、图片顺序和工具调用关联保持不变。

复用项目现有版本的 Sharp。内联图片 URL 的目标总预算为 16 MiB，单张目标为 1 MiB，并根据请求中其他内容的体积进一步分配。先尝试无损 WebP，仍超过预算时使用质量 85、65 的编码。保持显示尺寸、透明通道与原有 detail；应用 EXIF 方向，避免去除元数据后图片转向。保持尺寸是为了保留截图坐标，参见 [OpenAI 图片输入文档](https://developers.openai.com/api/docs/guides/images-vision)。

单图预算是优化目标，最终请求仍须通过转发上限检查。远程图片不会在网关下载，文件引用和文本中的图片字符串不作转换。只解码 Base64 编码规范且具有对应签名的 PNG、JPEG、GIF 和 WebP，解码上限为 64 Mi 像素。

同一 Runner 进程最多同时处理两张图片。相同用户的重复图片按内容摘要复用正在进行的编码和已完成的结果。内存缓存最多保留 512 项、合计 64 MiB，条目在写入 15 分钟后过期。进程重启或更换 Worker 后重新计算。缓存不保存原图或失败结果。图片数量增加导致单图预算收紧时，已有结果如果仍然过大，就从下一个质量档继续尝试。

每批图片有 30 秒压缩时间，每次编码给 Sharp 设置的超时最多为 5 秒。压缩超时后保留已完成的最小结果，未经过解码的内联原图（包括小图）须通过严格解码校验。整批最多额外留 5 秒完成校验。只有校验通过且总大小合规才会继续发送。日志记录关联请求和超时图片数量或失败原因，不记录图片内容和解码器诊断。

| 本地错误码 | 触发条件 |
| --- | --- |
| `model_request_image_timeout` | 压缩超时且请求仍超限（413），或未能及时完成安全校验（422） |
| `model_request_image_invalid` | 图片格式、签名或解码校验失败（400） |
| `request_body_too_large` | 接收或转发请求超过体积上限（413） |

这些错误发生在请求内容发往模型之前。模型渠道实际返回的错误仍按上游响应分类。

## 升级和验证

先构建共享包，更新 Web 的多语言提示和包含 Runner 的执行镜像。本次没有数据库或会话格式迁移。原始请求在 128 MiB 内的旧会话会自动走新的处理路径，不需要编辑历史记录。超过接收上限的历史仍会被拒绝，上游模型自己的请求和上下文限制仍适用。

回归测试模拟了带 77 张历史图片的请求超时后在原会话中两次继续任务，还覆盖跨用户缓存隔离、并发和取消、损坏图片拦截、三种模型协议、HTTP 与 WebSocket 体积检查、尺寸和像素保留、权限及六种语言的错误提示。部署冒烟测试会实际加载原生编码器并完成图片转换。

```sh
pnpm --filter '@linksense/ai-adapter...' build
pnpm --filter @linksense/runner test
pnpm --filter @linksense/runner typecheck
pnpm --filter @linksense/runner lint
pnpm --filter @linksense/runner build
pnpm --filter @linksense/web exec vitest run src/i18n.test.ts src/lib/public-copy.test.ts
node --test scripts/runner-runtime-smoke.test.mjs scripts/deployment.test.mjs
```
