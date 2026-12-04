# WS1d 实施报告（2026-12-04）

## 结论

M1、M2 与建议修已落地；使用当前最终 verification-harness WASM 重跑，join lifecycle 三模式与无参数默认门禁均 exit 0。未修改 PAL panic owner 语义、engine 业务、交易规则、AGENTS/ROLE/memory 或性能采集器；未 commit/push/stash/checkout。

**范围说明：** brief 文件列表遗漏了 `join-lifecycle-engine.ts`。全 executor 屏障要求 primary 在 configure 前提供已分配的闸门地址，因此该文件做了两处必要接线：在 configure 前分配/清零闸门并先发 `gate-address`，收到 pool configured 后再发 `ready`。这是打破“pool ready 等 adapter、adapter 等 primary ready”循环所必需的最小相邻改动，请独立复核确认范围。

## M1 根因与修复

- 根因：`pal-pool.mjs` 的 abort/release 只 `terminate()` Control Worker；Chromium 不随父 Worker 终止其子 Worker，被 `Atomics.wait` 阻塞的 executor 继续存活。
- 修复：Control Worker 在初始化前及运行期均接受 `{abort:true}`，同步终止自己创建的全部 executor，并经 `{aborted:true}` 确认后关闭。pool 在 abort/dispose 的释放路径先等待该确认（1000ms 显式超时），再终止 Control Worker；正常 closed 与 Control 自身 fatal 路径不重复等待。
- 故障语义：forced 直接 discard 为 `WASM_POOL_FATAL`，supervisor 保留 `incomplete:true`；没有正常 childExit、childrenDrained 或 finalRelease。
- 物理证据：每个场景使用独立 BrowserContext 与 CDP session，按 `browserContextId` 隔离 target；cleanup 闸门前确认活动 `pal-executor.mjs` target，结束后要求 `Target.targetDestroyed` 且 remaining=0。forced 实测观察到 4 个预热 executor target 全部销毁。

## M2 根因与修复

- 根因：故障分支未等待 `joining`，`joined` 永远是构造出的 `undefined`，无法区分 pending 与真实失败。
- 修复：join 与 supervisor fatal 通道竞争，记录并返回 `joinSettled` / `joinOutcome`；故障分支显式等待收敛，要求 `ok:false`、无 value。cleanup-failure 实测为 `FACADE_DEAD_HARDTRAP:0x4`；forced 实测为 `WASM_POOL_FATAL`。
- 变异测试：两种故障模式伪造 `joinOutcome.ok:true`、保留 `joinSettled:false`、删除 outcome 均被合同拒绝；forced 伪造成功 joined、缺少 targetDestroyed 或残留 target 也被拒绝。

## 建议修

- 全 executor 屏障：primary 在 configure 前建立 BroadcastChannel 响应；每个 adapter（含全部预热 executor）在模块求值主动发 `gate-address-request` 并 `await gateReady`，池 ready 不依赖 200ms 猜测。
- adapter 两处字符串替换通过 `replaceOnce` 检查唯一命中，未命中抛出具名错误。
- handshake 单测补充含真实 pool 的重复 configure 与 dispose 后 pool 证明失效。
- README 的 spawn-failure 统一为“关闭真实 R+C 提交端，期望 PoolNotInitialized”。

## 验证制品与命令

- WASM：`/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-ws1f-verify/pkg`
- `web_wasm_bg.wasm` SHA-256：`04030416bda788c9507dfaabcd48c71a218666871a842bb09eb89339423b05d3`
- `web_wasm.js` SHA-256：`25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105`
- 两条验收均通过 `scripts/run-long-validation.mjs 300000` 进程外 deadline，并设置 `PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright`。

| 检查 | 结果 | 日志 |
|---|---|---|
| 红态合同单测 | exit 1（预期失败） | `red-contract.log` |
| 红态真实 join | exit 1：outcome 缺失、forced join 未收敛 | `red-join-lifecycle.log` |
| 绿态合同单测 | 3/3 | `green-contract.log` |
| 聚焦单测 | 16/16 | `green-focused.log` |
| 最终 join lifecycle | exit 0；normal/cleanup-failure/forced | `green-join-lifecycle.log` |
| 最终默认 run.mjs | exit 0；join、child-death、owner、deferred、world-stop、watchdog 全批 | `green-default-run.log` |
| scoped `git diff --check` | exit 0 | 命令输出见本报告说明 |

开发期 `green-join-lifecycle-attempt1..18.log` 保留了 adapter 重构及 CDP 隔离调试过程中的真实失败，不代表最终结果。最终证据摘要见 `evidence-summary.json`；默认门禁的 30 条 JSON 记录、6 个 child-death 故障码及 fixture 列表见 `default-summary.json`。

## 未决问题

- 按项目门禁，本批仍需未实施改动的独立 subagent 复核完整 diff，重点确认 `join-lifecycle-engine.ts` 必要范围例外与 CDP 证据隔离；本轮未声称已完成独立复核。
- Vite 启动保留既有 `esbuild` unresolved-import 警告与 favicon 404，但两条最终验收均 exit 0；未修改无关依赖或资源。
