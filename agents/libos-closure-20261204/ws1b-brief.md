# WS1b 派工：R+C 池消费者 panic 故障传播

> 历史记录：本派工单保留当时的调查与实施要求，不作为当前 API 或完成状态的依据。
> 当前合同以 `packages/libos/src/thread_facade.rs` 与
> `agents/wasm-tombstone-followup/browser-fixture/README.md` 为准。

## 背景
WS1 已把 deferred 浏览器合同迁移到 R+C 池，正常、饱和、关闭、启动失败通过；consumer panic 仍观察到正常 `childExit`，没有 `WASM_POOL_FATAL`。

当前路径：
- `packages/libos/src/pal/wasm_pool/thread.rs::libos_pal_enter` 捕获 panic，调用 `early_panic()`，在**执行器实例**发布 `PANICKED` 与本地 ROOT。
- JS 执行器随后正常发送 `done`。
- Control Worker 调用 `libos_pal_complete(token, 0)`，当前只处理 `BEFORE_FAULT`，没有把共享 task word 上的 `PANICKED/TRAPPED` 提升到 Control 实例故障域。
- 因此页面看到正常 `childExit`。

## 目标
修复两类真实 panic 的传播，同时保持正常任务、硬 trap、取消、启动/退出交错与 Native 语义不变：
- deferred consumer panic：owner 仍在，join/close 必须返回真实 panic，不能伪装正常退休。
- 默认 child-death panic：无人接收的任务 panic 必须进入 `WASM_POOL_FATAL`，不能只发普通 `childExit`。

## 文件范围
- `packages/libos/src/pal/wasm_pool/thread.rs`
- `packages/libos/src/pal/contracts.rs` 或 `packages/libos/tests/pal-browser/**`（仅测试）
- 必要时 `packages/libos/browser/pal-*.mjs`（仅故障通道接线）
- 不改 WS1 夹具断言，不改 engine/交易规则。

## TDD
1. 保留 WS1 红态：`--deferred-lifecycle-contract` consumer panic 无 `failure-pending`。
2. 先加/改能红的 PAL 合同：共享 task word 为 `PANICKED/TRAPPED` 时，Control 完成路径必须发布对应根因并唤醒等待者。
3. 实现最小修复。
4. 重跑全部 PAL 浏览器语义 case（排除性能 7/52）与 deferred lifecycle。

## 验收
```sh
WASM_PKG=<rebuilt-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs --deferred-lifecycle-contract

node scripts/run-long-validation.mjs 300000 -- \
node packages/libos/tests/pal-browser/run.mjs <wasm> /usr/bin/chromium-browser \
  /data1/baiyifan/workplace/stock_market_game/apps/web/node_modules/@playwright/test/index.mjs \
  5 0 1 2 3 4 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 41 42 43 44 45 46 47 48 49 50 51 53 54 55 56 57 58 59 60 61 62 63 64 65 66 6 6 6 6 6 8 9
```

## 设计修正（2026-12-04，WS1b 超时后）

不得把所有任务 panic 都升级为整池 fatal。现有 `public_handle_contract` 明确要求：有 join owner 的任务 panic 返回原 payload，其他任务继续运行。

正确语义：
1. 执行器 panic 只写共享 task word 的 `PANICKED`，不直接杀整池。
2. Control 收到最终回执时检查 task 是否仍有 join owner：
   - **owner 仍在**：物理退出确认后把 task word 推进为“已完成但失败”的终态，唤醒 owner；owner 的 join 返回本地 `Panicked`，池保持健康。
   - **owner 已 drop**：无人接收的 panic 才发布 Control 根因并终止池故障域。
3. 硬 trap、回执丢失、Control 故障仍按现有路径终止整池。
4. deferred consumer panic 属于 owner 仍在的情况：夹具应在释放后显式 join/close Reclaimer，断言真实 panic 返回、sentinel 保留、incomplete/未正常退休；普通 executor `childExit` 是合法物理退出，不再被误当失败。
5. 保留 `public_handle_contract`、PAL case 3/46/50 的既有语义，不得为了 deferred 合同破坏它们。

此前超时代理的 PAL 改动已撤回，日志保留在 `ws1b/`，不作为完成证据。

## 实现提示
- `libos_pal_complete` 消费 Control 的 Arc 前可用 `Arc::strong_count` 判断是否仍有 join owner。
- 为“物理退出已确认的 panic/trap”增加独立终态，join 返回本地失败；不要复用 `COMPLETE`。
- deferred 夹具在释放 panic 后显式调用新的 verification stage（如 `join-consumer-panic`），通过 `close_wasm_reclaimer()` 获取真实 `JoinFailure::NativePanic` 与 sentinel。
- 断言普通 `childExit` + 明确 join 失败 + 未正常退休；可再提交一个 survivor 任务证明池未被误杀。

## 回传
- 根因、最小修复、红绿日志、全部 PAL case 结果、deferred lifecycle 结果、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1b/`。
