# WS1e 派工：关闭 WS1b 默认门禁剩余问题

## 前置
- WS1b 已留下 owner-aware panic 实现，PAL 全部语义 case 与 deferred consumer panic 已绿。
- 本任务只修剩余两个问题，不重做 WS1b。
- 实施 subagent：`step/step-5`。
- 不得修改 WS1c/WS1d 的 join lifecycle 文件、engine 业务、交易规则、AGENTS/ROLE/memory。

## 问题 1 · PAL panic 过早发布 DEAD
`packages/libos/src/wasm_tombstone.rs::wasm_tombstone_early` 在 `wasm-pal-host` 下先 `early_panic()`，随后立即 `signal_death()`，导致 supervisor 偶尔先收到 `WASM_WORKER_DEATH`，而不是 Control 的 `WASM_POOL_FATAL`。

修复：
- `wasm-pal-host` 下不再在 executor 的 early panic 路径立即发布 DEAD。
- 保留 tombstone 记录发布。
- 无人接收的 panic 由 Control → `pal-pool.mjs` 先发布 pool fault，再调用 `libos_pal_signal_death()`。
- 有 owner 的本地 panic 不发布 DEAD、不杀池。

## 问题 2 · spawn-failure 负控误判 fixture
`vite.config.mjs` 用 referer 判断 `deferred-lifecycle`，不可靠，且 world-stop mode 4 被误关闭提交端。

修复：
- `main.ts` 的 `poolAdapter` URL 显式携带 `fixture`。
- Vite adapter 只按 `mode=4 && fixture=deferred-lifecycle` 关闭提交端。
- 不再使用 referer 推断。
- world-stop mode 4 必须正常构造并返回原有观察。

## 文件范围
- `packages/libos/src/wasm_tombstone.rs`
- `agents/wasm-tombstone-followup/browser-fixture/{main.ts,vite.config.mjs,run.mjs,README.md}`
- 必要的单测

## 验收
```sh
WASM_PKG=<rebuilt-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs --deferred-lifecycle-contract

WASM_PKG=<rebuilt-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs
```

## 回传
- 根因、最小修复、红绿日志、默认门禁结果、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1e/`。
