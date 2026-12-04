# WS1c 派工：poolReady 证明与 join lifecycle 迁移

## 背景与阻塞
WS1 独立复核 M1/M3：
- M1：`poolReady:true` 只证明收到 `facadePrimaryConfigured`，不证明回复包含 R+C pool。
- M3：完整默认浏览器门禁的 join lifecycle 仍走旧 `createEngineSupervisor`/旧 child Worker，启动超时。

## 文件范围
- `packages/libos/browser/facade-primary-handshake.ts`
- `packages/libos/browser/facade-primary-protocol.ts`（仅必要时）
- `agents/wasm-tombstone-followup/browser-fixture/{engine.ts,main.ts,run.mjs,vite.config.mjs,join-lifecycle-*.ts,join-lifecycle-contract.mjs,README.md}`
- `scripts/libos-browser-fixture-api.test.mjs`
- 必要的 handshake 单测

不得修改 PAL/Rust panic 路径、engine 业务、交易规则、AGENTS/ROLE/memory。

## 目标
1. handshake 显式记录 pool 是否配置，提供 `assertPoolConfigured()`；无 pool 的 configured 回复不得发布 `poolReady`。
2. 增加运行时负控：无 pool 配置时 `assertPoolConfigured()` 必须失败。
3. 将 join lifecycle 三模式迁移到 R+C：
   - normal：真实任务结果 + executor childExit + 池正常关闭 + 零资源。
   - cleanup-failure：在真实 executor TLS/stack 清理路径注入失败，期望 `WASM_POOL_FATAL` 与 incomplete。
   - forced：闸门阻塞时强制终止执行器，期望 `WASM_POOL_FATAL` 与 incomplete。
4. 不再创建旧槽位 child Worker，不读取旧 join slot 作为完成证明。
5. 保持 `run.mjs` 默认门禁可在 300s 内完成。

## TDD
- 先复现 M1：无 pool 的 configured 回复当前可通过。
- 先复现 M3：`run.mjs` 默认 join lifecycle startup 超时。
- 每项修复保存红绿日志到 `agents/libos-closure-20261204/ws1c/`。

## 验收
```sh
WASM_PKG=<current-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs --deferred-contract

WASM_PKG=<current-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs --join-lifecycle-contract

WASM_PKG=<current-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs

node scripts/run-with-deadline.mjs 10000 -- \
node --test --test-timeout=10000 scripts/libos-browser-fixture-api.test.mjs
```

## 回传
- M1/M3 根因与修复、改动文件、红绿日志、默认门禁结果、未决问题。
