# WS1g 派工：迁移 owner 场景到 R+C 并修复错误证据

## 阻塞
WS1f 后默认门禁只剩 owner 场景失败。根因：
- `owner-engine.ts` 仍用旧 `createFacadeEngineHandshake`，未初始化当前 R+C pool，Worker 在脚本初始化阶段失败。
- `run.mjs` 假设 Chromium `ErrorEvent.message` 一定包含 `unreachable`；当前 unwind WASM 的 error event 可能没有 message。

## 修复要求
1. 将 `owner-engine.ts` 迁移到当前 `createFacadePrimaryHandshake` + R+C pool，模式参照 `engine.ts` / `join-lifecycle-engine.ts`。
2. 在 `handshake.assertPoolConfigured()` 后触发 `verification_tombstone_primary_panic()`。
3. `owner-worker.ts` 保留真实 ErrorEvent 观测，可记录 `message/filename/lineno/colno`，但不得假设 message 非空。
4. `run.mjs` 的 owner 断言改为：
   - 必须观察到真实 `fixtureNativeError` 事件；
   - 必须收到结构化 failure，且为 primary Worker 死亡/脚本失败中的真实类型；
   - 必须保留 live tombstone、sentinel、DEAD 唤醒与 terminal unknown 断言。
5. 不得删除 tombstone、failure、termination、terminal unknown 等既有断言。

## 文件范围
- `agents/wasm-tombstone-followup/browser-fixture/{owner-engine.ts,owner-worker.ts,run.mjs,README.md}`
- 必要单测

不得修改 PAL/Rust、join lifecycle、engine 业务、交易规则、AGENTS/ROLE/memory。

## 验收
```sh
WASM_PKG=<current-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs
```

## 回传
- 根因、最小修复、红绿日志、默认门禁结果、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1g/`。
