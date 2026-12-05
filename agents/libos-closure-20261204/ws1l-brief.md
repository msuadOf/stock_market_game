# WS1l 派工：关闭 WS1k 复核 M1/M2

## M1 · 限定 as_str 覆盖到 abort
- 在 `Payload<A>` 的 `as_str()` 方法上增加 `#[cfg(panic = "abort")]`，确保 unwind 仍使用 `PanicPayload::as_str()` 默认实现，WS1k 不改变 unwind 行为。
- 更新 patch 测试：断言方法带 abort cfg；unwind 不得出现该方法覆盖。
- 在报告中明确：early hook 扩展到 unwind 是 WS1f 的既存改动，已被 WS1f/WS1 统一复核接受，不属于 WS1k 新增范围。

## M2 · 当前源码 unwind 默认门禁
- 用当前受控 sysroot 和当前源码重建 unwind verification-harness WASM。
- 记录新 WASM/JS SHA 与构建时间，确认晚于本次 patch。
- 无参数重跑默认浏览器门禁，必须 exit 0。
- 同时重跑当前 abort 六场景，确认 as_str 的 abort gating 不破坏动态 payload。

## 文件范围
- `scripts/wasm-panic/patch-std.mjs`
- `scripts/wasm-panic/patch-std.test.mjs`
- `scripts/wasm-panic/prepare-sysroot.test.mjs`
- `packages/libos/tools/prepare-pal-sysroot.mjs`（仅摘要）
- 证据目录 `agents/libos-closure-20261204/ws1l/`

## 验收
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 scripts/wasm-panic/patch-std.test.mjs scripts/wasm-panic/prepare-sysroot.test.mjs
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 packages/libos/tests/pal-browser/*.test.mjs
# 当前源码 abort 六场景 + 当前源码 unwind 默认门禁
```

## 回传
- M1/M2 修复、红绿日志、当前 abort/unwind 制品 SHA、默认门禁结果、未决问题。
