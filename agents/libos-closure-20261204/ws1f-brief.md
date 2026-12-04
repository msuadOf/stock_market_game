# WS1f 派工：unwind 验证包的 primary tombstone

## 阻塞
WS1e 后默认门禁只剩 primary tombstone `state: absent`。根因：
- `scripts/wasm-panic/patch-std.mjs` 只在 `panic="abort"` 调用 `wasm_tombstone_early`。
- 验证包使用 `panic="unwind"`，因此 primary panic 不发布 tombstone。
- 不能删除/放宽 primary 断言。

## 修复要求
1. `patch-std.mjs` 在 wasm32 的 abort/unwind 两种构建都调用 `wasm_tombstone_early`；abort 随后 `intrinsics::abort()`，unwind 继续标准 unwind。
2. PAL executor 的 early panic 仍不得立即发布 DEAD，避免抢占 `WASM_POOL_FATAL`。
3. primary / 非 PAL 辅助 Worker 的 early panic 必须发布 tombstone 与 DEAD。
4. 用 `early_panic()` 返回值或等价显式状态区分“当前是否 PAL executor task”，不得靠猜测。
5. 保持无人接收 PAL panic 由 Control → pal-pool 先报 `WASM_POOL_FATAL` 再发 DEAD。

## 文件范围
- `scripts/wasm-panic/patch-std.mjs`
- `scripts/wasm-panic/patch-std.test.mjs`
- `packages/libos/src/wasm_tombstone.rs`
- `packages/libos/src/pal/wasm_pool/thread.rs`（仅状态查询/返回值）
- 必要测试

不得修改 join lifecycle、engine 业务、交易规则、AGENTS/ROLE/memory。

## 验收
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 scripts/wasm-panic/patch-std.test.mjs

WASM_PKG=<rebuilt-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs
```

## 回传
- 根因、最小修复、红绿日志、默认门禁结果、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1f/`。
