# 桌面端 Fleet 性能门禁与组件夹具

Orca 式的“大舰队”压力场景现在可以直接在本机复现：`apps/desktop-next/scripts/fleet-performance-benchmark.mjs` 用真实 `Thread` 组件渲染合成的多工作区、多任务、多标签状态，并把空闲、流式、任务切换、突发渲染的操作预算变成可重复的门禁。

## 运行方式

在 `apps/desktop-next` 下执行（macOS 需要把 `$HOME/Library/pnpm` 加入 `PATH`）：

```bash
pnpm benchmark:fleet --gate
pnpm benchmark:fleet --updates 120 --switches 40 --burst 25 --out .artifacts/fleet-result.json
pnpm benchmark:fleet --compare .artifacts/fleet-baseline.json
```

- 默认执行 `idle`、`streaming`、`switching`、`burst` 四个场景；`--soak-seconds N` 可额外跑内存浸泡。
- `--out` 保存结果 JSON，后续可用 `--compare` 对比基线；默认场景参数为 240 个工作区 × 8 个任务 = 1920 个任务行、180 个标签、120 次流式更新、40 次切换、25 个突发任务。
- 不加 `--gate` 时只输出报告，不因预算超限返回非零退出码。

## 门禁预算

`evaluateGate` 对以下指标设硬上限，任一失败即 `--gate` 返回非零：

| 场景 | 指标 | 预算 |
| --- | --- | --- |
| idle | store 发布 / 订阅唤醒 / Thread commit / 无变化发布 | 全部为 0 |
| streaming | store 唤醒与发布 | ≤ 更新数 + 3（默认 123） |
| streaming | Thread commit | ≤ 更新数 × 2 + 4（默认 244） |
| streaming | commit p95 / 单次最大 | ≤ 34 ms / ≤ 150 ms |
| switching | 平均切换耗时 | ≤ 80 ms |
| switching | store 唤醒 | ≤ 切换数 × 2（默认 80） |
| switching | 无变化发布 | 0 |
| burst | 成功渲染任务数 | 等于突发任务数（默认 25/25） |
| burst | 总耗时 | ≤ 任务数 × 250 ms（默认 6250 ms） |
| soak | 堆增长（启用时） | ≤ 96 MB |

`test/performanceBudget.test.ts` 保留纯预算逻辑的单元测试，确保阈值和比较规则本身不会回退。

## 最近一次实测（2026-12-23，本机）

`pnpm benchmark:fleet --gate` 通过：

- idle：commits 0、publications 0、wakeups 0，DOM 节点 7374，堆 57.51 MB。
- streaming（120 次更新）：wakeups 121、publications 121、commits 241、p95 10 ms、max 14.1 ms、long tasks 0。
- switching（40 次切换）：平均 54.17 ms、commits 64、wakeups 0。
- burst（25 个任务）：25/25 成功，883.4 ms。
- gate：`pass: true`，无失败项。

数字会随机器负载变化，提交性能相关改动时请以本机 `--gate` 结果为准，不要把上表当作绝对性能承诺。

## 组件夹具截图

同一套开发依赖还提供无头组件夹具截图，适合检查紧凑布局在 720 / 390 / 320 宽度及 light/dark 主题下的实际渲染：

```bash
pnpm fixtures:shot --fixture runtime-activity --width 720 --theme light --out .artifacts/fixtures
pnpm fixtures:shot --fixture cloud-goal --width 390 --theme dark --out .artifacts/fixtures
```

可用夹具位于 `test/component-fixtures/*.fixture.tsx`（包括 `session-recovery-banner`、`browser-annotations`、`runtime-activity`、`compaction-activity`、`cloud-goal`）。参数值直接跟在选项后，不要额外传入 `--` 分隔符。截图输出目录不入库，检查后请清理临时目录或写入 `.artifacts/`。

## 注意

- 这些脚本是 opt-in 工具，不属于 `pnpm test`；`pnpm test` 只跑纯逻辑与组件契约测试。
- 修改性能热点、侧栏/线程订阅、任务切换或流式合并逻辑后，至少运行一次 `pnpm benchmark:fleet --gate`。
- 夹具和性能脚本都不访问云端或用户凭据，不产生需要清理的持久 side effect。