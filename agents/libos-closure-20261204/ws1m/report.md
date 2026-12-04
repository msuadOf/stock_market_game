# WS1m 实施报告（2026-12-04）

## 结论

使用当前锁定 sysroot 从当前源码重建 PAL browser artifact 成功，最终四 shard 语义验收全部通过：

- 构建 exit：`0`。
- 四 shard exit codes：`0,0,0,0`；supervisor exit：`0`。
- scenario：`68`；唯一 case：`55`。
- caseIds 与 WS1i 最终摘要完全一致。
- 性能 case `7/52` 按派工排除；其余默认语义 case 全部执行，包括 41/42/43 的全部 sink 变体。
- sysroot `panicking.rs` SHA-256 与锁定值一致。

本报告是实施结果；独立 subagent 复核不在本实施者职责内，仍需由未实施改动的 reviewer 完成。

## 构建与 artifact

- 构建目录：`.tmp/ws1m-pal-current`。
- 构建命令：`WASM_BINDGEN=/home/baiyifan/.cache/.wasm-pack/wasm-bindgen-c97badb92cad7f7c/wasm-bindgen CARGO_BUILD_JOBS=16 node scripts/run-long-validation.mjs 300000 -- sh packages/libos/tests/pal-browser/build.sh .tmp/ws1m-pal-current`。
- wasm-bindgen：`wasm-bindgen 0.2.122`。
- 固定 Rust 工具链：`nightly-2026-09-05`；`CARGO_BUILD_JOBS=16`。
- 构建时间：`2026-12-04T20:04:31Z` 至 `2026-12-04T20:05:06Z`。
- 最新 Rust 源码：`packages/libos/src/pal/wasm_pool/thread.rs`，mtime `2026-12-05T02:36:21.4595566400 +0800`。
- WASM mtime：`2026-12-05T04:05:06.638915418 +0800`；JS mtime：`2026-12-05T04:05:06.639915448 +0800`，均晚于最新 Rust 源码。
- sysroot `panicking.rs` SHA-256：`6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482`。
- PAL WASM SHA-256：`1f5057f09baa9096f509269aac4e95fcd7d772498e4b04a80d233c3cfc346bf8`。
- PAL JS SHA-256：`2cb37328f857224b5a4d8051c910e764bae213c4bc00c986cbe3add3e3f42f84`。
- Chromium：`Chromium 157.0.8103.38 snap`，路径 `/snap/bin/chromium`。

WASM/JS 摘要与 WS1i 最终 artifact 相同；本轮是当前源码与当前锁定 sysroot 的重新构建和重新执行，不复用旧测试结果。

## 四 shard 语义验收

最终有效执行时间：`2026-12-04T20:07:44Z` 至 `2026-12-04T20:08:03Z`。四进程并发，CPU 亲和与 scenario 数如下：

| shard | CPU affinity | exit | scenario |
|---|---|---:|---:|
| 0 | `0,1` | 0 | 19 |
| 1 | `2,3` | 0 | 19 |
| 2 | `4,5` | 0 | 15 |
| 3 | `6,7` | 0 | 15 |

- 唯一 caseIds：`0,1,2,3,4,5,6,8,9,20..51,53..66`，共 55 个。
- case 41：`full`、`contended` 两个 scenario。
- case 42/43：各 `normal`、`full`、`closed`、`blocked`、`contended` 五个 scenario。
- case 6 按 WS1i 分片重复五次；这些重复是 scenario 参数，不增加唯一 case 数。
- 排除性能 case：`7,52`。

## 并发与 CPU/线程利用

- 外层监督：`node scripts/run-long-validation.mjs 300000 -- node agents/libos-closure-20261204/ws1m/run-shards.mjs`。
- shard 并发：4；构建并发：`CARGO_BUILD_JOBS=16`。
- CPU/线程采样间隔：500ms；最终有效采样数：37。
- 最终采样窗口：18.009659s。
- 四 shard 进程树合计平均 CPU：254.14%（100% 等于一个逻辑 CPU 满载）。
- 各 shard 平均 CPU：90.45%、60.80%、50.14%、52.75%。
- 进程树峰值：43 个进程、567 个线程。
- `/proc/stat` 的 CPU 计数为宿主口径，不能直接按本容器 8 CPU 归一化；原始差值保留在 `shard-supervisor.json` 的 `hostSystemJiffyDelta`，未用于宣称容器系统利用率。
- 原始逐采样进程/线程/CPU jiffies：`cpu-samples.json`。

最终有效采样使用顶层 `cpu-samples.json` 与 `shard-supervisor.json`。`attempt1/`、`attempt2/` 保留采样脚本修正前的两次成功运行原始证据，未用于最终汇总。

## 证据索引

- 机器可读汇总：`summary.json`。
- 构建原始日志与退出码：`build.log`、`build.exit`。
- 摘要与时间：`artifact-sha256.txt`、`artifact-stat.txt`、`latest-rust-source.txt`、`build-start-time.txt`、`build-end-time.txt`。
- wasm-bindgen 与 Chromium：`wasm-bindgen-version.txt`、`chromium-version.txt`。
- 分片计划与日志：`pal-semantics-plan.txt`、`pal-semantics-shard-{0..3}.log`。
- 分片退出码：`pal-semantics-shard-{0..3}.exit`。
- supervisor 与 CPU 原始采样：`shard-supervisor.json`、`cpu-samples.json`、`semantics-supervisor.log`、`semantics-supervisor.exit`。
- 汇总自检：`summary-check.log`、`summary-check.exit`。
- 证据清单：`evidence-sha256.txt`。

## 未决问题

1. 独立 subagent 复核尚未执行，需由未实施本批改动的 reviewer 审查本报告、`summary.json` 与原始证据。
2. 本轮未执行默认浏览器门禁或性能 case 7/52；这是 WS1m 派工明确限定的范围，不代表这些门禁在本轮被重新验证。
