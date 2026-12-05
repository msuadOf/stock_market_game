# WS1 派工：deferred 浏览器合同迁移到 R+C 池

## 身份与工具
- 实施 subagent：`step/step-5`
- 只修改本简报指定文件；不得修改 AGENTS.md、ROLE.md、memory、业务引擎或交易规则。
- 不得 commit/push/stash/checkout；保留工作区既有用户改动。

## 背景
当前产品 WASM 已切换到 R+C Worker 池：`apps/web/src/host/engine-supervisor.ts` 要求 `/assets/libos-pool.mjs`，`primary-supervisor.ts` 在检测到 `pal_submit` 后启动池并发送 `facadePrimaryConfigured`。
旧浏览器夹具仍只初始化 `facade_slot`，且在 `ready` 后立即发送 `go`，导致当前 verification-harness WASM 跑 deferred 合同时报“真实 Reclaimer 未能启动”。

## 文件范围
- `agents/wasm-tombstone-followup/browser-fixture/**`
- `scripts/libos-browser-fixture-api.test.mjs`
- 必要时 `packages/libos/tests/pal-browser/**`（仅限合同接线，不改 PAL 业务语义）

## 目标
1. 夹具为当前 verification-harness WASM 提供 `/assets/libos-pool.mjs` adapter。
2. primary 初始化后等待 `facadePrimaryConfigured`，池 ready 前不得运行 deferred 合同。
3. 生命周期断言改为 R+C 池执行器与真实退出回执，不再假设每个逻辑线程对应旧槽位 child Worker。
4. 保持并增强以下合同：正常 Queued/FIFO、饱和 FullInline、关闭后拒绝、消费者 panic、启动失败。
5. 不弱化既有断言；旧 Inline 只能作为历史诊断，不能通过严格合同。

## TDD 与证据
- 先保留当前失败：`.tmp/libos-closure-verify/pkg` + `--deferred-contract` → `真实 Reclaimer 未能启动`。
- 每完成一类合同，保存红/绿原始日志到 `agents/libos-closure-20261204/ws1/`。
- 临时产物放 `.tmp/libos-closure-*`。

## 验收命令
```sh
WASM_PKG=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-verify/pkg \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs --deferred-contract

WASM_PKG=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-verify/pkg \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs --deferred-lifecycle-contract

node scripts/run-with-deadline.mjs 10000 -- \
node --test --test-timeout=10000 scripts/libos-browser-fixture-api.test.mjs
```

## 回传
- 结论：通过 / 部分完成 / 失败。
- 改动文件清单。
- 红绿日志路径与关键输出。
- 未决问题与是否需要 L0 决策。
