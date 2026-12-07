# LibOS Performance Run 47638427299 归档摘要

- Run：https://github.com/msuadOf/stock_market_game/actions/runs/47638427299
- HEAD：`261db6417c9f0aef2d4e9a61f24cbd23f0d14a21`
- Job：`146046942148`（`performance`，`2026-12-06T10:26:13Z` 至 `2026-12-06T10:38:36Z`）
- 最终状态：`completed` / `failure`（Run 更新 `2026-12-06T10:38:37Z`）
- 失败步骤：`Judge product end-to-end budget`（`2026-12-06T10:38:33Z` 至 `2026-12-06T10:38:33Z`）
- 精确失败：adjudicator 的 bounded command 退出码 `1`；`comparison.json` 的 `pass=false`，失败项为 `throughputLossPct`、`p50RisePct`、`cpuPerTickRisePct`。失败步骤没有额外 stderr 文本。
- 失败日志：`failed.log`
- Step 时间表：`step-times.tsv`
- 最终状态与完整 step 原始数据：`final-run.json`
- Job API 原始响应：`jobs.json`
- 轮询原始记录：`poll.jsonl`
- 归档目录：`agents/libos-closure-20261204/perf-action-47638427299/`

## 证据核对

| 证据 | 状态 | 文件 |
|---|---|---|
| 产品三对采集 | 已产生；Native、Browser 各 pair-1/2/3，每对 52 个 measured ticks | `_temp/libos-performance/end-to-end/native.json`、`browser.json` |
| 六份 pair evidence | 已产生；authority 均为 1 Group、Shanghai/Shenzhen 双 Desk、5 次 player accepts、288 个 NPC orders | `end-to-end/*-pair-*-evidence.json` |
| Summary | 已产生；Native 3 runs、Browser 3 runs | `_temp/libos-performance/summary.json`、`summary.txt` |
| Native boundary | 已产生 | `_temp/libos-performance/boundary-native.json` |
| Browser boundary | 已产生 | `_temp/libos-performance/boundary-browser.json` |
| Browser contracts | 已产生；`clock-duration`、`worker-delivery`、`coordinator-delivery` 全部通过 | `_temp/libos-performance/boundary-browser-contracts.json` |
| 30% comparison | 已产生；`pass=false` | `_temp/libos-performance/comparison.json` |
| 5% not-asserted | Native、Browser boundary 均为 `budgetEvaluation.verdict=not-asserted` | `boundary-native.json`、`boundary-browser.json` |

以上文件均位于 artifact 解压目录 `artifacts/libos-performance-47638427299-1/` 下。机器可读核对结果见 `verification.json`。

## 性能数据（仅报告本 Run 实测）

- Native 三对中位数：吞吐 `88.442325 tick/s`，tick p50 `3,381,136 ns`，tick p95 `14,169,476 ns`，CPU/tick `3,076,923.08 ns`。
- Browser 三对中位数：吞吐 `50.347592 tick/s`，tick p50 `8,390,000 ns`，tick p95 `10,970,000 ns`，CPU/tick `61,923,076.92 ns`。
- Summary 明确标注：`烟测汇总：跨端性能仅供观察`。
- 本 Run 的 30% comparison 已实际执行，但未通过；不能宣称性能达标。
- 本 Run 的 5% boundary 预算为 `not-asserted`；不能宣称该预算达标。

## 四项 30% 门槛

判定值取 `comparison.json` 的 `medianRegressionPct`，即三对 Native/Browser 配对回归百分比的中位数。

| 门槛 | 观测值 | 上限 | 结果 |
|---|---:|---:|---|
| `throughputLossPct` | `39.8814%` | `30%` | 失败 |
| `p50RisePct` | `141.3183%` | `30%` | 失败 |
| `p95RisePct` | `-23.4987%` | `30%` | 通过 |
| `cpuPerTickRisePct` | `1606.2500%` | `30%` | 失败 |

## Artifact

- 名称：`libos-performance-47638427299-1`
- ID：`15982939057`
- GitHub 大小：`750326` bytes
- GitHub digest：`sha256:8f2e35a5a0ee64bd8dc6e62e2f4091b13f03df5b7d276b69822701ad31648dfd`
- 下载退出码：`0`
- 本地路径：`artifacts/libos-performance-47638427299-1/`
- 本地文件 SHA-256 清单：`artifacts-sha256.txt`（29 个文件）
- SHA-256 校验退出码：`0`
- 未重复下载旧 Run artifacts。

## 未决事项

- Browser 端到端性能未通过四项中的三项 30% 门槛：吞吐、p50、CPU/tick。
- 5% boundary 预算未断言，不能宣称该预算达标。
- Summary 标注为烟测汇总，跨端性能仅供观察；本 Run 不构成最终性能验收结论。
