# WS1d 派工：修复 WS1c 复核阻塞

## 前置
- WS1b 已完成并复核后启动；避免与 WS1b 同时修改 `pal-control.mjs` / `pal-executor.mjs`。
- 实施 subagent：`step/step-5`。
- 不得修改 engine 业务、交易规则、AGENTS/ROLE/memory、性能采集器。

## 必须修

### M1 · forced 必须真实终止 executor
- 修复 pool abort/force-close 生命周期：Control Worker 收到 abort 后必须终止其创建的全部 executor，而不是只由页面终止 Control Worker。
- 页面必须取得 executor 物理终止证据（可用 Playwright CDP `Target.targetDestroyed` 观察 `pal-executor.mjs`），不能只凭 gate 值或 supervisor 自持资源计数。
- forced 最终故障码为 `WASM_POOL_FATAL`，`incomplete:true`，无正常 join/childExit/finalRelease。

### M2 · 故障模式 join 结果不得是空断言
- 故障分支必须等待 `joining` 收敛，并返回/断言 `joinOutcome`、`joinSettled`。
- cleanup-failure：join 明确失败，无 value。
- forced：join 不得成功 value。
- 增加变异测试：故障模式下伪造 join 成功必须被合同拒绝。

## 建议修一并处理
- 全 executor 屏障：join adapter 在 instantiate 时主动请求 cleanup 闸门地址并等待回复；primary 在 configure 前建立 BroadcastChannel 响应。池 ready 后不得依赖固定 200ms 广播猜测。
- adapter 两处字符串替换必须检查命中，未命中抛出具名错误。
- 补 pool 正控后 dispose / 重复 configured 测试。
- 统一 README 的 spawn-failure 描述为“关闭真实 R+C 提交端，期望 PoolNotInitialized”。

## 文件范围
- `packages/libos/browser/pal-pool.mjs`
- `packages/libos/browser/pal-control.mjs`
- `packages/libos/browser/primary-supervisor.ts`（仅必要时）
- `agents/wasm-tombstone-followup/browser-fixture/{join-lifecycle-main.ts,join-lifecycle-contract.mjs,join-lifecycle-contract.test.mjs,vite.config.mjs,README.md,run.mjs}`
- `apps/web/src/host/facade-engine-handshake.test.ts`
- `scripts/libos-browser-fixture-api.test.mjs`

## 验收
```sh
WASM_PKG=<rebuilt-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs --join-lifecycle-contract

WASM_PKG=<rebuilt-verification-pkg> \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs
```

## 回传
- M1/M2 根因与修复、执行器终止证据、join 结果证据、红绿日志、默认门禁结果、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1d/`。
