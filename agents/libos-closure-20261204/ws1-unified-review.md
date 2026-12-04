Current outcome: completed

Output:
## 结论

**不通过，当前不可合并。**

WS1 后续批次已关闭多数前轮阻塞：`poolConfigured`、unwind 下 PAL executor 的 owner/panic 语义、forced 物理终止、deferred 合同、primary tombstone 和 owner 错误竞态均已真实通过默认浏览器门禁。

但统一复核仍发现 **4 项必须修**，其中一项已有可直接复现的测试失败：

1. 新异步 `release()` 导致现有 PAL `messageerror` 门禁失败，并产生 unhandled rejection；fatal/startup 路径还可能丢失清理错误。
2. `panic="abort"` 下 PAL executor 跳过 early DEAD 后，没有后续路径补发 DEAD。
3. R+C 迁移删除了 detached panic 原有的 tombstone/message 断言，存在测试弱化。
4. 缺少当前源码的 PAL 全语义 browser contract 验收证据。

本次未创建 `agents/libos-closure-20261204/ws1-unified-review.md`：当前开发约束明确要求不得修改任何文件，因此完整报告呈现在本回复中。

---

## 必须修

### M1. 异步 `release()` 引入现有门禁失败，并可能丢失清理错误

**复现结果：**

```text
node --test --test-timeout=10000 packages/libos/tests/pal-browser/*.test.mjs ...
```

结果：**33 项中 32 通过、1 失败**。

失败用例：

```text
Control Worker messageerror rejects startup or terminates a live pool once
AssertionError: 0 !== 2
worker.addEventListener is not a function
asynchronous activity after the test ended / unhandledRejection
```

相关实现：

- `packages/libos/browser/pal-pool.mjs:21-54`
  - `release()` 已改为 async，并可能因 abort 确认超时而 reject。
- `packages/libos/browser/pal-pool.mjs:69`
  - `worker.onmessageerror` 只调用 `cancel()`，没有设置 `controlFailed`，因此仍进入等待 Control abort ack 的路径。
- `packages/libos/browser/pal-pool.mjs:88-91`
  - fatal 路径先执行 `fail(closeError)`，随后异步 `release()` 的失败只能更新局部 `closeError` 或 reject `closeReply`；fatal 场景通常没有 `closeReply`，清理失败无法再传给调用方。
- `packages/libos/browser/pal-pool.mjs:114-117`
  - startup catch 中调用 `release()` 却没有 `await`，异步清理失败既不会被这里的 `catch` 捕获，也可能成为 unhandled rejection。

**影响：**

- 现有 `messageerror` 门禁明确失败。
- Control 已不可信时仍等待其 abort ack，延迟物理清理。
- forced/fatal 路径若 executor 清理失败，最终只保留原始根因，额外的物理清理失败被静默吸收。

**修复要求：**

- `messageerror` 应按不可恢复 Control 故障处理，不再等待其 ack。
- startup 与 fatal 的清理失败必须 await 并显式聚合或交付。
- 补充 abort ack 超时、清理失败和 startup 清理失败测试。
- 修复前不能以默认浏览器通过替代此 Node 门禁。

---

### M2. `panic="abort"` 下 PAL executor 存在 DEAD 发布空档

`scripts/wasm-panic/patch-std.mjs:10-18` 现在让 abort/unwind 都调用 early hook，但只有 abort 追加 `intrinsics::abort()`。

与此同时：

- `packages/libos/src/wasm_tombstone.rs:359-368` 对 PAL executor 跳过 `signal_death()`。
- 注释依赖 Control 后续调用 `libos_pal_signal_death()`。
- 该调用只可能由 `packages/libos/browser/pal-control.mjs:134-139` 的最终 `done` 回执触发。
- 但 `panic="abort"` 会在 `libos_pal_enter` 的 `catch_unwind` 返回前直接 abort，不会产生 `done`。
- abort 最终走 `pal-control.mjs:98-103` 的 `transportFailure()`，其 `fatal(message)` 不设置 `signalDeath`。

因此：

> **PAL executor 在 abort 构建中既不会 early 发布 DEAD，也没有后续 Control 路径补发 DEAD。**

非 PAL primary/辅助 Worker 仍会 early 发布 DEAD；PAL unwind 路径也有 Control 补发。 abort 分支与这两条路径不一致。

**修复要求：**

- 明确 abort 下 PAL executor 的死亡通知策略，并保证池故障交付后 DEAD 最终发布。
- 增加实际 `panic="abort"` WASM 验证，而不能只依赖 `patch-std.test.mjs` 的文本正则断言。
- 同时确认 abort 下无人接收 panic 的 pool fatal 与 DEAD 唤醒顺序。

---

### M3. detached panic 的 tombstone/message 断言被弱化

旧 `run.mjs` 对 detached child panic 检查过：

- worker 身份；
- `tombstone.state`；
- mode 0 的 `真实 Worker panic 消息`；
- hard trap 的 `state: absent`。

当前 `agents/wasm-tombstone-followup/browser-fixture/run.mjs:44-58` 只检查：

- `failure-pending`；
- `WASM_POOL_FATAL`；
- `incomplete`；
- `join-failed` 的 `FACADE_DEAD_PANIC/HARDTRAP`；
- panic 的 DEAD wake。

已不再检查 detached executor 的 tombstone 或 mode 0 消息。由此，mode 0 的静态 panic 消息即使丢失，只要最终 fault code 仍为 panic，测试仍可能通过。

R+C 没有旧 arena record 是事实，但这属于**证据载体变化**，不是自动免除原有诊断断言的理由。

**修复要求：**

- 在 R+C 下恢复等价的 detached panic tombstone/message 观测，或提供正式批准明确改变该合同。
- 增加“tombstone 消息丢失/被替换”的负控，确保不会被通用 pool fatal 掩盖。

---

### M4. 缺少当前源码的 PAL 全语义 browser contract 验收

本批直接改变了：

- `libos_pal_complete` 返回值和 owner 判定；
- `packages/libos/tests/pal-browser/adapter.mjs`；
- Control Worker 的完成与故障传播；
- executor abort 生命周期。

但 WS1 报告中没有当前源码的以下完整验收结果：

```text
packages/libos/tests/pal-browser/run.mjs
```

现有 `.tmp/libos-closure-pal-browser/pkg/pal_browser_contract_bg.wasm` 时间早于当前 `thread.rs` 和 `pal-control.mjs`，不能作为当前实现证据。当前通过的是 verification-harness 浏览器夹具和 11 个 tombstone 单测，它们不等同于 PAL 全语义 case。

**修复要求：**

- 用当前源码、受控 sysroot 重建 PAL browser artifact。
- 重跑 `packages/libos/tests/pal-browser/run.mjs` 的完整语义 case；性能 case 可按项目政策单独分类，但必须明确边界。
- 保留 artifact SHA、Chromium 版本、并发参数与原始退出码。

---

## 建议修

### S1. README 仍保留已失效的 consumer panic 结论

`agents/wasm-tombstone-followup/browser-fixture/README.md:32,37` 仍写道：

- supervisor 记录 consumer panic 和 incomplete；
- consumer panic 没有 `WASM_POOL_FATAL`，属于 PAL 接线阻塞。

当前真实合同已经是：

- 有 owner 的 consumer panic 返回原生 payload；
- 不升级为 pool fatal；
- 同代 `childExit`；
- survivor 正常 join；
- `incomplete:true`、`retired:false`。

这两段是过时且与代码相反的说明，容易让后续维护者误判。建议同步为最终 owner 语义，并更新 WS1d 证据引用。

### S2. 合并包必须与无关工作树改动隔离

当前工作树还包含 WS3 性能采集器及 AGENTS/ROLE/memory 等无关改动，例如：

- `scripts/performance/libos-collect-performance.mjs`

它们不应进入 WS1 合并包。应按 WS1 文件范围形成独立 diff，避免把性能采集器导出调整和文档政策变化混入 LibOS 生命周期修复。

### S3. 保留 Vite 噪声记录，但不要把它当验收失败

默认浏览器门禁通过，但仍有既有：

- `esbuild` unresolved-import 警告；
- favicon 404。

本次不构成合并阻塞，建议在最终验收记录中注明为已知噪声。

---

## 可接受

### `poolConfigured`

- `packages/libos/browser/facade-primary-handshake.ts:57-64,114-117`
  - 只有含 `pool` 的真实 configured 回复才设置 `poolConfigured`。
  - 无 pool 回复仍可完成普通 configured，但不能通过 `assertPoolConfigured()`。
  - close/dispose 会清除证明。
- 单测覆盖无 pool 负控、真实 MessagePort 正控、重复 configure 和 dispose 后失效。
- 夹具只在 `assertPoolConfigured()` 后发布 `poolReady`，主线程只在 `poolReady === true` 后发送 `go`。

**接受。**

### unwind 下 R+C executor 与 panic owner 语义

- `packages/libos/src/pal/wasm_pool/thread.rs:330-417`
  - early panic 只设置本地失败，不提前发布全局 DEAD。
  - `libos_pal_complete` 通过 Arc 强引用数区分 join owner 是否仍存在。
  - 有 owner 时进入 `PANICKED_FINISHED/TRAPPED_FINISHED`，join 可读取 result packet 中的原生 panic payload。
  - 无 owner 时才返回 pool fatal。
- `packages/libos/browser/pal-control.mjs:134-141`
  - pool fatal 先于 `childExit`，且无人接收 panic 不发布正常退出。
- 浏览器实测 consumer panic 返回 `LIBOS_RECLAIMER_PANIC_PROBE`，survivor 返回 42，池保持健康。

**unwind 路径接受；abort 路径见 M2。**

### normal / cleanup-failure / forced 生命周期

- normal：真实 join 值、同 worker/slot/gen `childExit`、raw destroy 精确一次、零资源 drain、released receipt。
- cleanup-failure：真实 cleanup 抛错、`WASM_POOL_FATAL`、`incomplete:true`、无正常 childExit、unknown receipt。
- forced：Control 主动终止全部 executor；CDP 在隔离 BrowserContext 中观察到 4 个 executor target 全部销毁、remaining=0；join 明确失败且无 value。

**接受。**

### deferred 合同

当前默认浏览器门禁真实覆盖：

- 正常 Queued；
- 容量 64；
- 64 项 Queued + 1 项 FullInline；
- 消费者 FIFO；
- 关闭前排空；
- 未启动/重复启动/重复关闭；
- 关闭后拒绝且保留所有权；
- 有 owner consumer panic 与原生 payload；
- 提交端关闭导致 `PoolNotInitialized`；
- 同代 childExit 与零资源证据。

未发现把 Inline、成功布尔值或普通 childExit 冒充完整 deferred 合同的情况。

**接受。**

### primary tombstone 与 owner 错误竞态

- primary/ingress 均发布 live panic tombstone，sentinel 为 `WASM_PRIMARY_TOMBSTONE_PROBE`。
- DEAD `wake: ok / word: 1` 断言保留。
- owner 允许 Chromium `ErrorEvent.message` 为空，但仍要求真实 ErrorEvent、结构化 failure、failurePending、primary termination、live tombstone 和 terminal unknown。
- 接受 DEAD 先到、`WASM_WORKER_SCRIPT` 在 `subsequentFailures` 的真实竞态，没有放宽为任意 failure。

**接受。**

### adapter、屏障与超时

- adapter 使用当前 verification bindings 和生产 `productAdapter`。
- 两处字符串替换均通过 `replaceOnce` 检查唯一命中，失败返回具名错误。
- 每个 adapter 在模块求值时主动请求 gate 地址并等待回复；池 ready 依赖全部预热 adapter 完成，不依赖固定 sleep。
- spawn-failure 通过 URL 显式 `fixture` 判定，不再使用 referer 推断。
- 超时会输出当前 fixture 状态，不是静默 fallback。

**接受。**

### 大 A 语义与最小范围

本批未修改：

- 撮合；
- 资金或股份；
- T+1；
- 税费；
- 涨跌幅；
- 委托受理；
- 存档；
- 沪深交易日历。

**未发现大 A 语义影响。**

改动主体限于 LibOS 生命周期、panic/tombstone、验证夹具和必要的 verification-harness 接线，范围基本合理；但合并包仍需按 S2 排除无关性能采集器和工作树政策文件。

---

## 本次验证

| 检查 | 结果 |
|---|---|
| Node 相关测试合并运行 | **32/33 通过，1 失败** |
| `pal-browser/messageerror.test.mjs` | **失败**；`terminations 0 !== 2`，并有 unhandled rejection |
| `cargo test -p libos --features verification-harness` | **通过**；126 unit + 27 integration |
| tombstone 默认 feature | **11/11 通过** |
| tombstone `wasm-pal-host` feature | **11/11 通过** |
| 默认浏览器 fixture 全量门禁 | **退出 0** |
| forced executor 物理终止 | **通过**；4 个 target 全销毁，remaining=0 |
| consumer panic payload/survivor | **通过** |
| primary/ingress tombstone + DEAD wake | **通过** |
| owner ErrorEvent/DEAD 竞态 | **通过** |
| scoped `git diff --check` | **通过** |
| 当前源码 PAL 全语义 browser contract | **未验收** |
| 实际 `panic="abort"` WASM 路径 | **未验收** |

浏览器验证使用：

```text
WASM SHA-256:
04030416bda788c9507dfaabcd48c71a218666871a842bb09eb89339423b05d3

JS SHA-256:
25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105
```

验证后 fixture `pkg` 临时 symlink 已清理，未修改仓库文件。

---

## 可否合并

**当前不可合并。**

默认浏览器门禁通过是有效证据，但不能覆盖以下合并阻塞：

1. 修复 M1 的现有 Node 测试失败与异步清理错误传播。
2. 修复并实测 M2 的 abort DEAD 空档。
3. 恢复 M3 的 detached panic 诊断断言。
4. 补齐 M4 的当前源码 PAL 全语义验收。

上述问题关闭后，应重新运行 Node 门禁、Native/WASM 定向测试、默认浏览器门禁及 PAL 全语义 browser contract，并由独立复核者再次确认。

Mode: single; elapsed 5m 15s; turns 32, tokens in 160714 / out 18337

Child sessions (transcripts stay on disk):
- task 1 (review): subagent-5b313a99-ca11-48cc-ac0e-7b1dee86854b (/home/baiyifan/.stepcode/agent/sessions/--data1-baiyifan-workplace-stock_market_game--/2026-12-04T17-18-21-954Z_subagent-5b313a99-ca11-48cc-ac0e-7b1dee86854b.jsonl)

Completed response (review, child subagent-5b313a99-ca11-48cc-ac0e-7b1dee86854b):
## 结论

**不通过，当前不可合并。**

WS1 后续批次已关闭多数前轮阻塞：`poolConfigured`、unwind 下 PAL executor 的 owner/panic 语义、forced 物理终止、deferred 合同、primary tombstone 和 owner 错误竞态均已真实通过默认浏览器门禁。

但统一复核仍发现 **4 项必须修**，其中一项已有可直接复现的测试失败：

1. 新异步 `release()` 导致现有 PAL `messageerror` 门禁失败，并产生 unhandled rejection；fatal/startup 路径还可能丢失清理错误。
2. `panic="abort"` 下 PAL executor 跳过 early DEAD 后，没有后续路径补发 DEAD。
3. R+C 迁移删除了 detached panic 原有的 tombstone/message 断言，存在测试弱化。
4. 缺少当前源码的 PAL 全语义 browser contract 验收证据。

本次未创建 `agents/libos-closure-20261204/ws1-unified-review.md`：当前开发约束明确要求不得修改任何文件，因此完整报告呈现在本回复中。

---

## 必须修

### M1. 异步 `release()` 引入现有门禁失败，并可能丢失清理错误

**复现结果：**

```text
node --test --test-timeout=10000 packages/libos/tests/pal-browser/*.test.mjs ...
```

结果：**33 项中 32 通过、1 失败**。

失败用例：

```text
Control Worker messageerror rejects startup or terminates a live pool once
AssertionError: 0 !== 2
worker.addEventListener is not a function
asynchronous activity after the test ended / unhandledRejection
```

相关实现：

- `packages/libos/browser/pal-pool.mjs:21-54`
  - `release()` 已改为 async，并可能因 abort 确认超时而 reject。
- `packages/libos/browser/pal-pool.mjs:69`
  - `worker.onmessageerror` 只调用 `cancel()`，没有设置 `controlFailed`，因此仍进入等待 Control abort ack 的路径。
- `packages/libos/browser/pal-pool.mjs:88-91`
  - fatal 路径先执行 `fail(closeError)`，随后异步 `release()` 的失败只能更新局部 `closeError` 或 reject `closeReply`；fatal 场景通常没有 `closeReply`，清理失败无法再传给调用方。
- `packages/libos/browser/pal-pool.mjs:114-117`
  - startup catch 中调用 `release()` 却没有 `await`，异步清理失败既不会被这里的 `catch` 捕获，也可能成为 unhandled rejection。

**影响：**

- 现有 `messageerror` 门禁明确失败。
- Control 已不可信时仍等待其 abort ack，延迟物理清理。
- forced/fatal 路径若 executor 清理失败，最终只保留原始根因，额外的物理清理失败被静默吸收。

**修复要求：**

- `messageerror` 应按不可恢复 Control 故障处理，不再等待其 ack。
- startup 与 fatal 的清理失败必须 await 并显式聚合或交付。
- 补充 abort ack 超时、清理失败和 startup 清理失败测试。
- 修复前不能以默认浏览器通过替代此 Node 门禁。

---

### M2. `panic="abort"` 下 PAL executor 存在 DEAD 发布空档

`scripts/wasm-panic/patch-std.mjs:10-18` 现在让 abort/unwind 都调用 early hook，但只有 abort 追加 `intrinsics::abort()`。

与此同时：

- `packages/libos/src/wasm_tombstone.rs:359-368` 对 PAL executor 跳过 `signal_death()`。
- 注释依赖 Control 后续调用 `libos_pal_signal_death()`。
- 该调用只可能由 `packages/libos/browser/pal-control.mjs:134-139` 的最终 `done` 回执触发。
- 但 `panic="abort"` 会在 `libos_pal_enter` 的 `catch_unwind` 返回前直接 abort，不会产生 `done`。
- abort 最终走 `pal-control.mjs:98-103` 的 `transportFailure()`，其 `fatal(message)` 不设置 `signalDeath`。

因此：

> **PAL executor 在 abort 构建中既不会 early 发布 DEAD，也没有后续 Control 路径补发 DEAD。**

非 PAL primary/辅助 Worker 仍会 early 发布 DEAD；PAL unwind 路径也有 Control 补发。 abort 分支与这两条路径不一致。

**修复要求：**

- 明确 abort 下 PAL executor 的死亡通知策略，并保证池故障交付后 DEAD 最终发布。
- 增加实际 `panic="abort"` WASM 验证，而不能只依赖 `patch-std.test.mjs` 的文本正则断言。
- 同时确认 abort 下无人接收 panic 的 pool fatal 与 DEAD 唤醒顺序。

---

### M3. detached panic 的 tombstone/message 断言被弱化

旧 `run.mjs` 对 detached child panic 检查过：

- worker 身份；
- `tombstone.state`；
- mode 0 的 `真实 Worker panic 消息`；
- hard trap 的 `state: absent`。

当前 `agents/wasm-tombstone-followup/browser-fixture/run.mjs:44-58` 只检查：

- `failure-pending`；
- `WASM_POOL_FATAL`；
- `incomplete`；
- `join-failed` 的 `FACADE_DEAD_PANIC/HARDTRAP`；
- panic 的 DEAD wake。

已不再检查 detached executor 的 tombstone 或 mode 0 消息。由此，mode 0 的静态 panic 消息即使丢失，只要最终 fault code 仍为 panic，测试仍可能通过。

R+C 没有旧 arena record 是事实，但这属于**证据载体变化**，不是自动免除原有诊断断言的理由。

**修复要求：**

- 在 R+C 下恢复等价的 detached panic tombstone/message 观测，或提供正式批准明确改变该合同。
- 增加“tombstone 消息丢失/被替换”的负控，确保不会被通用 pool fatal 掩盖。

---

### M4. 缺少当前源码的 PAL 全语义 browser contract 验收

本批直接改变了：

- `libos_pal_complete` 返回值和 owner 判定；
- `packages/libos/tests/pal-browser/adapter.mjs`；
- Control Worker 的完成与故障传播；
- executor abort 生命周期。

但 WS1 报告中没有当前源码的以下完整验收结果：

```text
packages/libos/tests/pal-browser/run.mjs
```

现有 `.tmp/libos-closure-pal-browser/pkg/pal_browser_contract_bg.wasm` 时间早于当前 `thread.rs` 和 `pal-control.mjs`，不能作为当前实现证据。当前通过的是 verification-harness 浏览器夹具和 11 个 tombstone 单测，它们不等同于 PAL 全语义 case。

**修复要求：**

- 用当前源码、受控 sysroot 重建 PAL browser artifact。
- 重跑 `packages/libos/tests/pal-browser/run.mjs` 的完整语义 case；性能 case 可按项目政策单独分类，但必须明确边界。
- 保留 artifact SHA、Chromium 版本、并发参数与原始退出码。

---

## 建议修

### S1. README 仍保留已失效的 consumer panic 结论

`agents/wasm-tombstone-followup/browser-fixture/README.md:32,37` 仍写道：

- supervisor 记录 consumer panic 和 incomplete；
- consumer panic 没有 `WASM_POOL_FATAL`，属于 PAL 接线阻塞。

当前真实合同已经是：

- 有 owner 的 consumer panic 返回原生 payload；
- 不升级为 pool fatal；
- 同代 `childExit`；
- survivor 正常 join；
- `incomplete:true`、`retired:false`。

这两段是过时且与代码相反的说明，容易让后续维护者误判。建议同步为最终 owner 语义，并更新 WS1d 证据引用。

### S2. 合并包必须与无关工作树改动隔离

当前工作树还包含 WS3 性能采集器及 AGENTS/ROLE/memory 等无关改动，例如：

- `scripts/performance/libos-collect-performance.mjs`

它们不应进入 WS1 合并包。应按 WS1 文件范围形成独立 diff，避免把性能采集器导出调整和文档政策变化混入 LibOS 生命周期修复。

### S3. 保留 Vite 噪声记录，但不要把它当验收失败

默认浏览器门禁通过，但仍有既有：

- `esbuild` unresolved-import 警告；
- favicon 404。

本次不构成合并阻塞，建议在最终验收记录中注明为已知噪声。

---

## 可接受

### `poolConfigured`

- `packages/libos/browser/facade-primary-handshake.ts:57-64,114-117`
  - 只有含 `pool` 的真实 configured 回复才设置 `poolConfigured`。
  - 无 pool 回复仍可完成普通 configured，但不能通过 `assertPoolConfigured()`。
  - close/dispose 会清除证明。
- 单测覆盖无 pool 负控、真实 MessagePort 正控、重复 configure 和 dispose 后失效。
- 夹具只在 `assertPoolConfigured()` 后发布 `poolReady`，主线程只在 `poolReady === true` 后发送 `go`。

**接受。**

### unwind 下 R+C executor 与 panic owner 语义

- `packages/libos/src/pal/wasm_pool/thread.rs:330-417`
  - early panic 只设置本地失败，不提前发布全局 DEAD。
  - `libos_pal_complete` 通过 Arc 强引用数区分 join owner 是否仍存在。
  - 有 owner 时进入 `PANICKED_FINISHED/TRAPPED_FINISHED`，join 可读取 result packet 中的原生 panic payload。
  - 无 owner 时才返回 pool fatal。
- `packages/libos/browser/pal-control.mjs:134-141`
  - pool fatal 先于 `childExit`，且无人接收 panic 不发布正常退出。
- 浏览器实测 consumer panic 返回 `LIBOS_RECLAIMER_PANIC_PROBE`，survivor 返回 42，池保持健康。

**unwind 路径接受；abort 路径见 M2。**

### normal / cleanup-failure / forced 生命周期

- normal：真实 join 值、同 worker/slot/gen `childExit`、raw destroy 精确一次、零资源 drain、released receipt。
- cleanup-failure：真实 cleanup 抛错、`WASM_POOL_FATAL`、`incomplete:true`、无正常 childExit、unknown receipt。
- forced：Control 主动终止全部 executor；CDP 在隔离 BrowserContext 中观察到 4 个 executor target 全部销毁、remaining=0；join 明确失败且无 value。

**接受。**

### deferred 合同

当前默认浏览器门禁真实覆盖：

- 正常 Queued；
- 容量 64；
- 64 项 Queued + 1 项 FullInline；
- 消费者 FIFO；
- 关闭前排空；
- 未启动/重复启动/重复关闭；
- 关闭后拒绝且保留所有权；
- 有 owner consumer panic 与原生 payload；
- 提交端关闭导致 `PoolNotInitialized`；
- 同代 childExit 与零资源证据。

未发现把 Inline、成功布尔值或普通 childExit 冒充完整 deferred 合同的情况。

**接受。**

### primary tombstone 与 owner 错误竞态

- primary/ingress 均发布 live panic tombstone，sentinel 为 `WASM_PRIMARY_TOMBSTONE_PROBE`。
- DEAD `wake: ok / word: 1` 断言保留。
- owner 允许 Chromium `ErrorEvent.message` 为空，但仍要求真实 ErrorEvent、结构化 failure、failurePending、primary termination、live tombstone 和 terminal unknown。
- 接受 DEAD 先到、`WASM_WORKER_SCRIPT` 在 `subsequentFailures` 的真实竞态，没有放宽为任意 failure。

**接受。**

### adapter、屏障与超时

- adapter 使用当前 verification bindings 和生产 `productAdapter`。
- 两处字符串替换均通过 `replaceOnce` 检查唯一命中，失败返回具名错误。
- 每个 adapter 在模块求值时主动请求 gate 地址并等待回复；池 ready 依赖全部预热 adapter 完成，不依赖固定 sleep。
- spawn-failure 通过 URL 显式 `fixture` 判定，不再使用 referer 推断。
- 超时会输出当前 fixture 状态，不是静默 fallback。

**接受。**

### 大 A 语义与最小范围

本批未修改：

- 撮合；
- 资金或股份；
- T+1；
- 税费；
- 涨跌幅；
- 委托受理；
- 存档；
- 沪深交易日历。

**未发现大 A 语义影响。**

改动主体限于 LibOS 生命周期、panic/tombstone、验证夹具和必要的 verification-harness 接线，范围基本合理；但合并包仍需按 S2 排除无关性能采集器和工作树政策文件。

---

## 本次验证

| 检查 | 结果 |
|---|---|
| Node 相关测试合并运行 | **32/33 通过，1 失败** |
| `pal-browser/messageerror.test.mjs` | **失败**；`terminations 0 !== 2`，并有 unhandled rejection |
| `cargo test -p libos --features verification-harness` | **通过**；126 unit + 27 integration |
| tombstone 默认 feature | **11/11 通过** |
| tombstone `wasm-pal-host` feature | **11/11 通过** |
| 默认浏览器 fixture 全量门禁 | **退出 0** |
| forced executor 物理终止 | **通过**；4 个 target 全销毁，remaining=0 |
| consumer panic payload/survivor | **通过** |
| primary/ingress tombstone + DEAD wake | **通过** |
| owner ErrorEvent/DEAD 竞态 | **通过** |
| scoped `git diff --check` | **通过** |
| 当前源码 PAL 全语义 browser contract | **未验收** |
| 实际 `panic="abort"` WASM 路径 | **未验收** |

浏览器验证使用：

```text
WASM SHA-256:
04030416bda788c9507dfaabcd48c71a218666871a842bb09eb89339423b05d3

JS SHA-256:
25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105
```

验证后 fixture `pkg` 临时 symlink 已清理，未修改仓库文件。

---

## 可否合并

**当前不可合并。**

默认浏览器门禁通过是有效证据，但不能覆盖以下合并阻塞：

1. 修复 M1 的现有 Node 测试失败与异步清理错误传播。
2. 修复并实测 M2 的 abort DEAD 空档。
3. 恢复 M3 的 detached panic 诊断断言。
4. 补齐 M4 的当前源码 PAL 全语义验收。

上述问题关闭后，应重新运行 Node 门禁、Native/WASM 定向测试、默认浏览器门禁及 PAL 全语义 browser contract，并由独立复核者再次确认。