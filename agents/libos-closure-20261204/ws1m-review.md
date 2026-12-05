# WS1m 独立复核报告（2026-12-04）

## 结论

**通过，可合并。** 指定证据支持 WS1m 的核心结论：当前锁定 sysroot 的 `panicking.rs` 实际 SHA-256 为 `6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482`；PAL browser artifact 在 WS1m 构建目录中由当前源码路径重新编译；最终四 shard 全部以退出码 `0,0,0,0` 完成，共 `68` scenario、`55` 唯一 case，caseIds 与 WS1i 最终摘要逐项一致，性能 case `7/52` 均未执行。

复核者未参与实施。本次仅执行只读文件检查、`sha256sum` 和 JSON/文本解析，未重跑浏览器，除本报告外未写入任何文件。

## 必须修

无。

## 建议修

1. **补充不可变源码快照标识。** 当前证据通过构建日志中的当前源码路径、最新 Rust 源码 mtime、artifact mtime、构建前后 Git 状态无 delta，支持“当前源码完成重建”；但没有记录提交 ID 或源码树内容 manifest SHA。建议后续验收同时记录 `git rev-parse HEAD` 与参与构建源码的内容摘要，把路径/时间绑定升级为内容绑定。该项不影响本次派工验收，因为派工只要求记录最新 Rust 源码时间。
2. **明确 CPU 聚合算法。** `cpu-samples.json` 的逐采样 `cpuJiffies` 是采样窗口增量，短命进程消失后不能直接用末次减首次。汇总实际采用“每个 PID 观测到的最大累计 jiffies 之和”，可复现 `4577` jiffies 与 `254.14%`。建议在报告或采样脚本说明中明确这一算法，避免后续复核误读为简单末值减首值。

## 可接受

### 1. sysroot、artifact 与当前源码绑定

- 实际执行 `sha256sum` 得到：
  - sysroot `panicking.rs`：`6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482`；
  - PAL WASM：`1f5057f09baa9096f509269aac4e95fcd7d772498e4b04a80d233c3cfc346bf8`；
  - PAL JS：`2cb37328f857224b5a4d8051c910e764bae213c4bc00c986cbe3add3e3f42f84`。
- 上述三项与 `artifact-sha256.txt`、`summary.json` 完全一致；sysroot 值同时等于 `expectedSysrootSha256`。
- `build.log` 显示本轮从 `.tmp/ws1m-pal-current/sysroot/...` 编译 `std`，并从 `/data1/baiyifan/workplace/stock_market_game/packages/libos` 编译 `libos` 和 `pal-browser-contract`，最终 `Finished release profile ... in 33.05s`；`build.exit` 为 `0`。
- 最新 Rust 源码记录为 `packages/libos/src/pal/wasm_pool/thread.rs`，mtime `2026-12-05T02:36:21.4595566400 +0800`；WASM/JS mtime 分别为 `2026-12-05T04:05:06.638915418 +0800`、`2026-12-05T04:05:06.639915448 +0800`，均晚于源码。
- WS1m 初始与最终 Git 状态文件内容相同，`git-status-delta.txt` 为空；当前工作区状态仍与最终记录一致，未见实施期间源码状态变化。
- WASM/JS 与 WS1i 最终 artifact 哈希相同不构成复用旧结果：本轮有新构建目录、新编译日志、新构建时间，且最终四份 shard 日志均与 `attempt2/` 对应日志哈希不同。相同哈希与确定性重建相符。

### 2. case、scenario 与排除边界

逐行解析四份最终 shard 日志得到：

| shard | scenario | CPU affinity | exit |
|---|---:|---|---:|
| 0 | 19 | `0,1` | 0 |
| 1 | 19 | `2,3` | 0 |
| 2 | 15 | `4,5` | 0 |
| 3 | 15 | `6,7` | 0 |

- scenario 总数：`68`；唯一 case 数：`55`。
- caseIds：`0,1,2,3,4,5,6,8,9,20..51,53..66`，与 WS1i `pal-semantics-summary-final.json` 的 `caseIds` 数组完全一致。
- `7`、`52` 均未出现在最终 shard 日志中，与派工排除边界一致。
- case `6` 出现五次，属于 scenario 重复，不增加唯一 case 数。
- sink 变体完整：case `41` 为 `full/contended`；case `42`、`43` 各为 `normal/full/closed/blocked/contended`。
- 四份日志首行均记录当前 WASM SHA、Chromium `157.0.8103.38` 和对应 affinity；所有 scenario 行均有 `receipt` 字段。
- `summary.json` 的 shard 参数、sink、数量、caseIds、排除项与原始日志逐项一致。

### 3. 退出码与证据完整性

- `build.exit`：`0`。
- `pal-semantics-shard-{0..3}.exit`：`0,0,0,0`。
- `semantics-supervisor.exit`、`shard-supervisor.exit`：均为 `0`。
- `summary-check.exit`、`evidence-sha256-check.exit`：均为 `0`。
- 独立执行 `sha256sum -c agents/libos-closure-20261204/ws1m/evidence-sha256.txt`，清单中 `81` 项全部 `OK`；检查日志同样有 `81` 个 `: OK`。

### 4. CPU/线程采样

从 `cpu-samples.json` 的 `37` 个样本独立重算：

- 采样墙钟：`18.009659191s`；
- 按 PID 最大观测 jiffies 汇总：`4577` jiffies；
- 四 shard 合计平均 CPU：`254.14139998203146%`；
- 各 shard 平均 CPU：`90.45146178080165%`、`60.80070635357754%`、`50.13976058199135%`、`52.74947126566089%`；
- 峰值进程数：`43`；峰值线程数：`567`；平均线程数：`297.7027027027027`；
- `/proc/stat` 差值：`229064` host jiffies。

以上与 `shard-supervisor.json`、`summary.json` 完全一致。采样时间、根 PID 和日志内容均属于本次最终执行，未发现用 `attempt1/` 或 `attempt2/` 替代最终结果的迹象。

### 5. 大 A 语义与范围

WS1m 是构建与验收证据批次，未修改生产代码、交易规则、API、存档或 UI 契约，因此不改变中国大陆 A 股交易语义。本轮排除性能 case 的限制已在报告和 summary 中明确记录，没有将未执行项目表述为通过。

## 可否合并

**可以合并。** 未发现必须修问题；两条建议属于证据可追溯性和文档表述增强，不阻断 WS1m 验收结论。
