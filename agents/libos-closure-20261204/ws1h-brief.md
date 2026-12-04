# WS1h 派工：修复异步 release 与 abort DEAD 空档

## 前置
- WS1 统一复核 M1/M2 阻塞，报告见 `ws1-unified-review.md`。
- 实施 subagent：`step/step-5`。
- 不得修改 detached panic 夹具断言、engine 业务、交易规则、AGENTS/ROLE/memory、性能采集器。

## M1 · 异步 release / messageerror
修复 `packages/libos/browser/pal-pool.mjs`：
1. `messageerror` 标记 `controlFailed=true`，不再等待 Control abort ack。
2. `release()` 的清理错误必须被 await 并显式聚合/交付；startup catch 必须 await。
3. fatal 路径先完成清理，再 reject `terminated`/`close`，避免清理失败被静默吸收。
4. abort ack 超时仍必须尝试 terminate Control，并把超时作为清理错误报告。
5. 补充 abort ack 超时、清理失败、startup 清理失败、messageerror 不等待 ack 的测试。
6. 现有 `pal-browser/messageerror.test.mjs` 必须恢复全绿，无 unhandled rejection。

## M2 · panic=abort 的 DEAD 空档
- `wasm_tombstone_early` 在 PAL executor + `panic="abort"` 时登记共享 task 的 panic 状态，但不提前发布 DEAD。
- Control 的 executor `onerror`/transportFailure 路径读取该状态：
  - panic abort：先发布 pool fault，再 `signalDeath=true`，最终发布 DEAD。
  - hard trap：不发布 panic DEAD，保持现有 hard trap 合同。
- 不要用统一 `signalDeath=true` 掩盖 hard trap。
- 增加实际 `panic="abort"` WASM 构建与浏览器验证，确认无人接收 panic 的 `WASM_POOL_FATAL` → DEAD 唤醒顺序。

## 文件范围
- `packages/libos/browser/pal-pool.mjs`
- `packages/libos/browser/pal-control.mjs`
- `packages/libos/src/wasm_tombstone.rs`
- `packages/libos/src/pal/wasm_pool/thread.rs`
- `packages/libos/src/pal/wasm_pool.rs`
- 相关 Node/Rust 测试与 abort 验证夹具

## 验收
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 packages/libos/tests/pal-browser/*.test.mjs

cargo test --locked -p libos --features verification-harness
# 另构建 panic=abort verification-harness WASM，并运行 child-death/owner 相关浏览器合同
```

## 回传
- M1/M2 根因与修复、红绿日志、abort 实测证据、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1h/`。
