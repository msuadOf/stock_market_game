# WS1m 派工：PAL 当前 sysroot 全语义重建

- 实施者：`step/step-5`。
- 工作目录：主工作区。
- 唯一 writer 范围：仅 `.tmp/ws1m-pal-current/**` 与 `agents/libos-closure-20261204/ws1m/**`；不得修改任何源码、测试、配置或既有证据。

## 目标
关闭 WS1 集成复核 B1：用当前 `prepare-pal-sysroot.mjs` 锁定的受控 sysroot、当前源码重建 PAL browser artifact，并重跑 55 个唯一 case、68 scenario（排除性能 case 7/52）。

## 实施要求
1. 使用 `packages/libos/tests/pal-browser/build.sh .tmp/ws1m-pal-current`，设置 `WASM_BINDGEN=/home/baiyifan/.cache/.wasm-pack/wasm-bindgen-c97badb92cad7f7c/wasm-bindgen`，先验证版本 `0.2.122`。
2. 记录 sysroot `panicking.rs` SHA-256，必须为 `6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482`。
3. 记录 PAL WASM/JS SHA-256、构建时间、最新 Rust 源码时间、Chromium 版本。
4. 按 WS1i 的 case 分片并行运行四 shard，CPU 亲和 `0,1` / `2,3` / `4,5` / `6,7`，排除 7/52。
5. 所有长命令由 `scripts/run-long-validation.mjs 300000` 监督；记录实际并发参数与进程树 CPU/线程利用。
6. 保留全部原始日志、退出码、计划与汇总 JSON；失败不得覆盖旧证据。

## 验收
- 构建 exit 0。
- 四 shard exit codes 0,0,0,0。
- 68 scenario、55 唯一 case，caseIds 与 WS1i 摘要一致。
- sysroot 摘要与当前锁定值一致。
- 输出报告 `agents/libos-closure-20261204/ws1m/report.md`。
