# 桌面端空间回收脚本

`apps/desktop-next/scripts/desktop-reclaim-space.mjs` 是 Orca “reclaim space”思路在 LinkSense Desktop 上的保守实现：默认只预演，不删除；只处理确定可重建的缓存，并在应用运行时拒绝清理。

## 使用

```bash
cd apps/desktop-next
pnpm reclaim:space                         # dry-run，输出平台默认 userData 下的候选
pnpm reclaim:space --json                  # 机器可读输出
pnpm reclaim:space --min-age-days 14       # 仅清理超过 14 天的云预览
pnpm reclaim:space --keep-previews 50      # 至少保留最新 50 个云预览
pnpm reclaim:space --no-browser-cache      # 只检查云预览缓存
pnpm reclaim:space --data-dir /path/to/userData --apply
```

`--apply` 前必须先退出 LinkSense Desktop。脚本检测到 Electron 的 `SingletonLock`/`SingletonSocket` 时会返回错误并以退出码 2 结束，不做任何删除。

## 清理范围

只包含两类：

1. `<userData>/cloud-preview/preview-*`：应用自身的云端预览缓存。默认保留最新 100 个且最近 7 天内的预览；超过任一条件的条目才会进入计划。
2. Chromium 可重建缓存目录：`Cache`、`Code Cache`、`GPUCache`、`GPUPersistentCache`、`DawnGraphiteCache`、`DawnWebGPUCache`、`GraphiteDawnCache`。

明确不触碰：`Local Storage`、`IndexedDB`、`Session Storage`、Cookies、`Partitions`、`linksense.db*`、凭据、`codex`/`home`/`runtime`、项目文件以及符号链接目标。发现符号链接时直接跳过，不跟随、不删除。

## 安全机制

- **默认 dry-run**：只读盘点，报告预计释放字节数。
- **锁文件**：`<userData>/.reclaim-space.lock` 以 `wx` 独占创建，执行结束在 `finally` 中删除；发现活跃锁返回 `RECLAIM_SPACE_LOCKED`，超过 1 小时的陈旧锁自动回收后重试。
- **运行保护**：获取锁后再次检查应用单实例锁，避免清理期间应用启动。
- **路径边界**：每个候选项在删除前验证仍位于 userData 目录内，并再次拒绝符号链接。
- **幂等**：重复执行无剩余候选时返回 0 字节、无操作。

## 验证

`test/desktopReclaimSpace.test.ts` 覆盖：只选择陈旧预览/可重建缓存、dry-run 不修改文件、apply 幂等、保留最新预览与受保护目录、运行中拒绝清理、活跃锁拒绝与陈旧锁恢复。

对真实本机数据目录执行只读预演（2026-12-23）：

```bash
pnpm reclaim:space --json
```

脚本安全返回浏览器缓存候选，未删除任何文件。