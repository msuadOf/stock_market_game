# Codex 简报：Native PAL 第六次独立复核（2026-11-25）

全部输出中文，专业名词与代码名保持英文。你是复核者，不是实施者：只允许新建最终报告 `agents/libos-server-decouple-20261122/codex-rereview6-native-pal-20261125.md` 和 `.tmp/rereview6-native-pal/` 下的文件，不改源码、测试、文档。不派生 subagent。git 写操作由 Claude 做。本任务不是只读沙箱，必须真的写出报告。**尽早落盘**：每答完一个问题就把结论追加进报告；被平台中断时已落盘内容即进度。

## 对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。这是 Linux 线程原语层（Rust）内部模块，复核线程退出路径的并发正确性。先读第五次复核草稿 `codex-rereview5-native-pal-20261125.md`、第六轮简报 `codex-brief-fix6-native-pal-20261125.md` 与报告 `codex-report-fix6-native-pal-20261125.md`，以及 `.tmp/fix6-native-pal/` 日志与 `.tmp/rereview5-native-pal/` 夹具。范围：`packages/libos/src/pal/{mod,ports,native,wasm_pool,contract_tests,fatal_tests}.rs`。之前复核已确认的可接受项不重复，除非第六轮改动触及。

## 请回答（是 / 否 / 不确定 + 证据与行号）

1. 完成通知单次失败分支是否已不触碰 fd 1/2：自己用 `/dev/full` 与读端持锁管道各实测一次并保存日志；确认目标线程写完成槽、正常退出，两个 joiner 得到同一 `WorldAborted`，detach 正常。
2. `native.rs` 生产路径（非 `cfg(test)`）是否还有任何向可能阻塞描述符的输出；逐处列行号。
3. 新增静态 64 位可恢复诊断槽与 `FATAL_DIAGNOSTIC`：Release CAS 发布者占用、读取约定、是否有撕裂/误导；`unsafe` 前提是否成立；是否必要复杂度。
4. 第六轮新增两条回归与改过的断言：是否真的卡在声称位置；"计数断言移到 TLS 通知之后"是否合理、有无弱化既有断言。
5. 注释与文档（`ports.rs` `RawJoin::join`、`mod.rs` glibc ≥2.27 说明、`FATAL_DIAGNOSTIC` 注释）是否与实现一致，有无把 Native 专有能力写进跨平台承诺。
6. 范围：是否触及交易、撮合、结算、存档语义；有无顺手加入的东西。
7. 压力批次（报告称 300 轮分三个完整批次与 64 线程 60 轮）可信吗；不可信就自己重跑。

## 亲自运行（日志放 `.tmp/rereview6-native-pal/`）

先记录 `uptime` 与 `/proc/pressure/io`；机器不独占，勿占满。
- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，共享 300000ms deadline）
- `cargo clippy -j 16 -p libos --all-targets`（关注 `src/pal/`）
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`（不修改该测试，只记录观测）
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/rereview6-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥100 轮（16 线程）与 ≥30 轮（64 线程），每轮留日志。

## 报告

先结论，分"必须修 / 建议修 / 可接受"，每条给文件、行号、场景、建议；没有就写"未发现"。最后给"可否合并"：可以 / 修完必须项后可以 / 不可以，附理由。不确定处标"未确认"，不编造。不用 `nohup`、`setsid`、`&`；任一步 30 分钟无进展停下写清卡点。
