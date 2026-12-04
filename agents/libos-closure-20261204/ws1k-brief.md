# WS1k 派工：abort 动态 panic payload

## 阻塞
WS1j 后 B3 仅剩 `panic=abort` 下 `panic_any(String)` 的 early hook 拿不到动态 payload，mode 1 六场景中两例失败。

## 最小方案
锁定 std 的 `alloc::panicking::PanicPayload` 已有 `as_str()` 默认返回 None；`std::panicking::begin_panic` 内的 `Payload<A>` 未覆盖它。
在 `scripts/wasm-panic/patch-std.mjs` 中精确 patch `impl<A: Send + 'static> PanicPayload for Payload<A>`，新增：
- 对 `&'static str` 返回原串；
- 对 `String` 返回 `as_str()`；
- 其他类型返回 None；
- 零分配、不调用 `take_box()`、不改变 unwind 行为。

## 文件范围
- `scripts/wasm-panic/patch-std.mjs`
- `scripts/wasm-panic/patch-std.test.mjs`
- 必要测试/证据

## TDD
1. 更新 patch 测试 fixture，包含真实 `Payload<A>` impl 锚点。
2. 断言生成代码包含 `downcast_ref::<String>()` 与 `&'static str` 分支，且不调用 `take_box()`。
3. 旧实现红灯，新实现绿灯。
4. 用当前源码重建 `panic=abort` verification-harness WASM。
5. 重跑 child-death 六场景，mode 1 必须保留 `动态 payload`。
6. 重跑默认浏览器门禁与 PAL Node 门禁。

## 验收
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 scripts/wasm-panic/patch-std.test.mjs
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 packages/libos/tests/pal-browser/*.test.mjs
# 当前源码 abort WASM：child-death 六场景 + 默认门禁
```

## 回传
- 根因、patch 方案、红绿日志、abort 六场景结果、默认门禁结果、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1k/`。
