# WS1 最终独立复核（M1–M4 关闭验证）

- 复核者：`step/step-5`，未参与 WS1h/WS1i 实施。
- 只读，不修改文件；可运行验证。
- 输入：
  - `agents/libos-closure-20261204/ws1-unified-review.md`
  - `agents/libos-closure-20261204/ws1h/report.md`、`ws1h.diff`
  - `agents/libos-closure-20261204/ws1i/report.md`、`ws1i-full.diff`
  - 当前工作树对应文件。

## 必答问题
1. M1：`messageerror` 是否不再等待不可信 Control ack；startup/fatal/close 的异步清理错误是否显式聚合；现有 Node 门禁是否全绿且无 unhandled rejection。
2. M2：`panic=abort` 的 PAL executor 是否先 pool fault 再 DEAD；hard trap 是否仍不伪造 panic/DEAD；是否有实际 abort WASM 证据。
3. M3：detached panic 是否保留真实 executor worker/slot/gen/token 与 payload；hard trap 是否明确分类；消息丢失/替换负控是否有效。
4. M4：PAL artifact 是否由当前源码重建；55 个唯一 case/68 个 scenario 的全语义结果是否可信；排除 7/52 的边界是否明确。
5. WS1h 的修复是否被 WS1i 改坏；owner-aware panic、consumer payload/survivor、primary tombstone、forced executor 终止是否仍成立。
6. 大 A 语义、必要性、最小范围、跨层一致性与额外复杂度。
7. 是否仍有合并阻塞。

## 验证建议
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 packages/libos/tests/pal-browser/*.test.mjs
cargo test --locked -p libos --features verification-harness
WASM_PKG=<current-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=<current-playwright> \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs
```

## 输出
`agents/libos-closure-20261204/ws1-final-review.md`：先结论，分必须修/建议修/可接受，最后给可否合并。
