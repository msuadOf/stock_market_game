# WS1m 实施计划（2026-12-04）

## 范围

仅写入 `.tmp/ws1m-pal-current/**` 与 `agents/libos-closure-20261204/ws1m/**`。不修改源码、测试、配置或既有证据；不执行 commit/push/stash/checkout。

## 构建

1. 验证 `/home/baiyifan/.cache/.wasm-pack/wasm-bindgen-c97badb92cad7f7c/wasm-bindgen --version` 为 `wasm-bindgen 0.2.122`。
2. 设置 `WASM_BINDGEN` 与 `CARGO_BUILD_JOBS=16`，通过 `scripts/run-long-validation.mjs 300000` 执行 `packages/libos/tests/pal-browser/build.sh .tmp/ws1m-pal-current`。
3. 构建后核对 `sysroot/lib/rustlib/src/rust/library/std/src/panicking.rs` SHA-256 为锁定值，记录 WASM/JS SHA、UTC 构建起止时间与最新 Rust 源码 mtime。

## 四 shard 语义验收

- 沿用 WS1i case 数组：`5 0 1 2 3 4 20..51 6 6 6 6 6 8 9 53..66`。
- 按索引模 4 分片；性能 case 7/52 不进入数组。
- 四进程并发，CPU 亲和分别为 `0,1`、`2,3`、`4,5`、`6,7`；外层 supervisor 300000ms。
- 同时采样 supervisor 进程树的进程数、线程数与 CPU 利用率；保留原始日志、退出码、计划与汇总 JSON。

## 汇总

核对四个 shard exit 均为 0，68 scenario、55 唯一 case，caseIds 与 WS1i 最终摘要一致；记录 Chromium、摘要、时间、并发、CPU/线程利用与未决问题，输出 `report.md` 和 `summary.json`。
