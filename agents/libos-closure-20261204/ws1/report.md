# WS1 实施报告（2026-12-04）

## 结论

**部分完成。** deferred 严格合同已在当前 R+C Worker 池通过；生命周期合同的饱和、关闭、启动失败三个场景通过，但消费者 panic 场景仍为红灯。未修改 PAL/Rust 业务语义，也未放宽 panic 断言或伪造池故障。

## 改动文件

- `agents/wasm-tombstone-followup/browser-fixture/engine.ts`
- `agents/wasm-tombstone-followup/browser-fixture/main.ts`
- `agents/wasm-tombstone-followup/browser-fixture/vite.config.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/run.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/deferred-contract.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/deferred-contract.test.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/deferred-lifecycle-contract.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/deferred-lifecycle-contract.test.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/README.md`
- `scripts/libos-browser-fixture-api.test.mjs`

完整范围 diff：`implementation.diff`。未修改 AGENTS.md、ROLE.md、memory、engine 业务、交易规则或性能采集器；未执行 commit/push/stash/checkout。

## 实施要点

1. Vite 从当前 `verification-harness` bindings 生成 `/assets/libos-pool.mjs`，使用 `productAdapter` 的独立实例工厂；适配当前 bindings 额外的内部 `__wasm` 导出。
2. primary 改用 `createFacadePrimaryHandshake`，登记 Memory/DEATH/substrate，等待 `facadePrimaryConfigured` 后才发送 `poolReady:true`；主线程只在该门禁后发送 `go`。
3. 夹具直接构造 `createPrimarySupervisor` 并显式注入 `poolAdapter`，避免回退旧槽位 Worker 模型。
4. 正常结果先 `markQuiescent` 关闭池，再等待真实执行器 `childExit` 与零资源 drain。
5. 生命周期断言改为 `libos-executor` + 同 worker/slot/task-sequence 的真实退出回执；旧 Inline 仍只能走历史诊断。
6. 启动失败负控关闭真实 R+C 提交端，要求 `start=spawn-failed`、`detail=PoolNotInitialized`、后续提交 `start-failed`，且无 childSpawn。
7. API 守卫新增 `poolAdapter` 与 primary handshake/ready 接线检查。

## 验收与原始证据

| 检查 | 结果 | 日志 |
|---|---|---|
| 初始 deferred 红态 | 失败：`真实 Reclaimer 未能启动` | `red-deferred-contract.log` |
| 最终 `--deferred-contract` | **通过，exit 0** | `green-deferred-contract.log` |
| 最终 `--deferred-lifecycle-contract` | **失败，exit 1**：仅 consumer panic | `red-deferred-lifecycle-consumer-panic.log` |
| fixture API 守卫 | **通过，3/3** | `green-api-guard.log` |
| deferred 断言单测 | **通过，16/16** | `green-contract-units.log` |
| diff whitespace 检查 | 通过 | 命令无输出 |

关键输出：

- deferred：`disposition=["queued","queued"]`、`completedOnReturn=[0,0]`、`completedAtBoundary=[1,1]`，`children/protocolEntries/pendingRecovery=0`。
- saturation：实际容量 64，64 项 `queued` + 1 项 `full-inline`，关闭后 64 项均由 consumer FIFO 完成。
- close：`drained-and-joined`，未启动/已关闭提交均保持所有权并拒绝。
- spawn-failure：`start=spawn-failed`、`detail=PoolNotInitialized`、`close=not-started`、无 childSpawn、零资源。
- consumer panic：观察到 `deferred-fault-armed`、`deferred-fault-trigger`，随后是正常 `childExit`；没有 `failure-pending` 或 `WASM_POOL_FATAL`，严格断言失败：`实际 panic 必须走宿主终止路径`。

## 未决问题与 L0 决策

**需要 L0 决定是否扩展实施范围到 PAL/池故障传播。** 当前 Rust panic 被捕获后仍向 JS 返回正常任务完成，执行器发出 `childExit`，池未进入故障域。仅靠浏览器夹具无法在不伪造证据的前提下证明消费者 panic 终止。

建议后续由具备 PAL/Rust 写权限的 writer 检查 `libos_pal_enter`/`libos_pal_complete` 的 panic 状态传播，使真实 panic 进入 Control Worker 的 `WASM_POOL_FATAL` 通道；随后重跑 WS1 lifecycle 验收。不得把当前正常 `childExit` 当作 panic 已处理。

## 独立复核

本轮为唯一实施 writer，未派生复核 agent；独立复核门禁尚未完成。大 A 语义不受影响（未触及交易/规则/业务引擎）。请 L0 安排未实施本次改动的 reviewer 审查 `implementation.diff`，重点检查 R+C 身份/退出断言、启动失败负控与 panic 阻塞结论。
