# WS1b 调查记录（2026-12-04）

## 当前实现
- `thread.rs::early_panic` 捕获 RawThread 入口 panic 后直接 `WasmPoolPal::report(PANIC)`，因此所有 RawThread panic 都进入 Control 故障域。
- `libos_pal_complete(token, 0)` 只把 `BEFORE_FAULT` 推进为 `COMPLETE`；共享任务字上的 `PANICKED/TRAPPED` 没有“物理退出已确认”的独立终态。
- `WorkerHandle` 的内层闭包自行 `catch_unwind` 并把 payload 写入 Packet，所以 public_handle_contract 的 panic 不一定走 `early_panic`；PAL case 3 的 RawThread panic 会走。
- deferred Reclaimer 由 `close_wasm_reclaimer()` 持有并消费 `WorkerHandle<()>`；释放故障后必须显式 close，才能通过 `JoinFailure` 观察真实 panic。

## 设计结论
- 不能把全部 panic 升级为 fatal。
- `libos_pal_complete` 在消费 token Arc 前用 `Arc::strong_count` 判断 owner 是否仍在。
- 有 owner：把 `PANICKED/TRAPPED` 推进为独立失败终态并唤醒；join 返回本地失败。
- 无 owner：发布 Control 根因，终止池故障域。
- hard trap、回执丢失、Control 故障仍走既有 fatal 路径。

## 工作区
- 工作区已有大量无关修改；`thread.rs`、PAL JS、deferred Rust 当前无未提交 diff。
- `agents/wasm-tombstone-followup/browser-fixture/pkg` 是指向 `.tmp/libos-closure-verify/pkg` 的 symlink；浏览器夹具运行时会独占使用。
- 现有 `ws1b/green-*.log` 来自设计修正前方案，不能作为本轮完成证据。
