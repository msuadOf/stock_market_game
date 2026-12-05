# WS1j 派工：关闭最终复核 B1–B3

## 前置
- WS1 最终复核报告：`ws1-final-review.md`。
- M2/M4 已关闭；本任务只修 B1/B2/B3。
- 实施 subagent：`step/step-5`。
- 不得修改 engine 业务、交易规则、AGENTS/ROLE/memory、WS2/WS3 文件。

## B1 · fatal/abort 后 close 误 resolve
`pal-pool.mjs` 的 `finishing` 是清理完成 promise，但自身 resolve；`close()` 直接返回它，导致 fatal 先到时 close 成功。

修复：
- 区分“清理完成”与“操作失败”。
- fatal/abort 后调用 `close()` 必须等待同一清理完成后 reject 聚合后的 `closeError`。
- 补 fatal-before-close、abort-before-close 负控。

## B2 · abort Worker.onerror 丢 panic payload
`pal-control.mjs::transportFailure()` 只读 panic 状态，不读诊断。

修复：
- 在 `libos_pal_fatal_task` 覆盖任务状态前，按 executor 相同边界读取 `libos_pal_panic_message*`，严格 UTF-8 解码并保留截断标志。
- onerror 路径把真实 payload 传入 `detachedFatal`。
- 诊断地址/长度越界、非法 UTF-8、截断均有显式行为与负控；不得静默 fallback。
- 更新现有 `control-abort.test.mjs` 中把“panic 诊断缺失”当预期的错误断言。

## B3 · token 断言与当前 abort 证据
- `child-death-contract.mjs` 断言真实 `token=\d+`。
- 单测增加 token 缺失/替换负控。
- 用当前源码重建 `panic=abort` verification-harness WASM，重跑 child-death 六场景，保存新 artifact SHA 与原始退出码。
- 同时重跑默认浏览器门禁与 PAL Node 门禁，确认 B1/B2 未破坏既有行为。

## 文件范围
- `packages/libos/browser/pal-pool.mjs`
- `packages/libos/browser/pal-control.mjs`
- `packages/libos/tests/pal-browser/release-errors.test.mjs`
- `packages/libos/tests/pal-browser/control-abort.test.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/{run.mjs,child-death-contract.mjs,child-death-contract.test.mjs}`
- 必要测试

## 验收
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 packages/libos/tests/pal-browser/*.test.mjs
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 agents/wasm-tombstone-followup/browser-fixture/child-death-contract.test.mjs
# 当前源码 abort WASM：child-death 六场景 + 默认门禁
```

## 回传
- B1/B2/B3 根因与修复、红绿日志、当前 abort 证据、默认门禁结果、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1j/`。
