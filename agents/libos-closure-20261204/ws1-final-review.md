# WS1 最终独立复核（WS1h / WS1i）

## 结论

**不通过，当前不可合并；M1–M4 尚未全部关闭。**

- **M1：未关闭。** 现有 Node 门禁已全绿，但新发现 `fatal` 先到后再调用 `close()` 会错误地 resolve，静默吞掉已交付的池故障。
- **M2：关闭。** abort PAL executor 保持先 pool fault、后 DEAD；hard trap 不伪造 panic/DEAD；已有实际 abort WASM 六场景证据。
- **M3：未关闭。** abort 经 `Worker.onerror` 到达时，Control 没有读取已保存的 panic payload，最终诊断仍为 `panic 诊断缺失`；浏览器合同也没有断言 token，负控无法覆盖 token 丢失/替换。现有 abort 制品早于 WS1i，不能作为新诊断链的实测证据。
- **M4：关闭。** 当前 PAL artifact 已重建，独立复跑四 shard 全部 exit 0；55 个唯一 case、68 个 scenario 与摘要一致，排除性能 case 7/52 的边界明确。

本次未修改实现或测试，仅生成本复核报告。

## 必须修

### B1（M1）：fatal 先到时，后续 `close()` 错误地报告成功

`packages/libos/browser/pal-pool.mjs:96-102` 的 `finishing` 是清理完成 promise；它通过 `fail(closeError)` 和 `closeReply?.reject(closeError)` 交付错误，但自身正常 resolve。`packages/libos/browser/pal-pool.mjs:113-115` 在 `close()` 开头直接 `return finishing`，因此 fatal 先于 close 时会丢掉失败语义。

只读复现结果：

```text
terminated="probe fatal"
closeOutcome="resolved"
```

这违反 M1 的“fatal/close 异步清理错误显式交付”。现有 `release-errors.test.mjs:41-64` 只覆盖“先 close、后 fatal”，没有覆盖“先 fatal、后 close”。

**修复要求：** 区分“清理已完成”和“操作失败”；fatal/abort 后的 `close()` 必须 reject 同一个聚合后的 `closeError`。补充 fatal-before-close 与 abort-before-close 负控。

### B2（M3）：abort `Worker.onerror` 路径丢失真实 panic payload

`packages/libos/browser/pal-control.mjs:110-123` 的 `transportFailure()` 只调用 `libos_pal_task_panicked()` 和 `libos_pal_fatal_task()`，随后调用 `detachedFatal(slot, message, signalDeath)`，没有读取 `libos_pal_panic_message*`。因此当 abort 通过 `worker.onerror` 而不是 executor 的 `{error, stage:"entry"}` 回执到达时，即使共享 Task 已保存真实 payload，最终消息仍是 `panic 诊断缺失`。

现有测试实际把这一缺口固化为预期：`packages/libos/tests/pal-browser/control-abort.test.mjs:57-61` 断言 onerror panic 的最终消息等于 `panic=panic 诊断缺失`。这与 M3 的“detached panic 保留真实 payload”不一致。

**修复要求：** 在 `transportFailure()` 中、`fatal_task` 覆盖任务状态之前，按与 executor 相同的边界校验读取并严格解码 panic diagnostic；补齐 onerror 路径的真实 payload、截断和损坏诊断负控。

### B3（M3）：token 断言与当前 abort 证据链不完整

- `agents/wasm-tombstone-followup/browser-fixture/child-death-contract.mjs:18-19` 只断言 worker/slot/gen，没有断言 `token`；`child-death-contract.test.mjs:26-35` 的消息丢失/替换负控也不会拒绝缺失或替换 token 的证据。实现当前确实拼接了 token，但真实浏览器合同尚未把 M4 要求的 token 固定下来。
- WS1h abort 制品 `.tmp/ws1h-abort-final2-pkg/web_wasm_bg.wasm` 的时间为 `2026-12-05 02:10:22`，早于 WS1i 修改的 `thread.rs`（02:36:21）和 `pal-control.mjs`（02:38:51）。`agents/libos-closure-20261204/ws1h/green-abort-browser-final2.log:27-32` 仍是通用 `RuntimeError: unreachable`，不是 WS1i 的 detached panic 诊断链。
- 该旧 abort 证据可以证明 M2 的 DEAD 顺序，但不能证明 M3 在当前源码上保留 payload/identity。

**修复要求：** 浏览器合同断言真实 token，并增加 token 缺失/替换负控；用当前源码重新构建 abort WASM，重跑 child-death 六场景，保留新 artifact SHA 和原始退出码。

## 建议修

### S1：为 `messageerror` 补真实 executor 物理清理证据

Node 测试已证明 `messageerror` 不再等待 ack，且父 Control 只 terminate 一次（`packages/libos/tests/pal-browser/release-errors.test.mjs:82-95`）。但该路径没有 Chromium CDP 证据证明 Control 不可信时所有子 executor 都物理消失。建议补一个隔离 BrowserContext 的 `messageerror`/Control 失联场景，观察 executor target 全部销毁，避免只证明父 Worker 被终止。

### S2：合并包继续与无关工作树改动隔离

当前工作树仍含 WS3 性能采集器、AGENTS/ROLE/memory 等无关改动。WS1 合并包应只包含本复核涉及的 LibOS 生命周期、panic/tombstone、验证夹具和必要接线，不得混入性能采集器或政策文件。

## 可接受

### M1 已关闭的部分

- `messageerror`、启动期 error/fatal 均设置 `controlFailed`，不再等待不可信 Control ack：`packages/libos/browser/pal-pool.mjs:71-77,106-110`。
- `release()` 缓存同一次清理 promise，port close、abort ack 超时、Control terminate、owner dispose 的错误显式聚合：`packages/libos/browser/pal-pool.mjs:21-60`。
- startup catch 已 await 清理并聚合启动错误：`packages/libos/browser/pal-pool.mjs:130-134`。
- 先 close、后 fatal 的清理失败聚合测试有效：`packages/libos/tests/pal-browser/release-errors.test.mjs:41-64`。
- 独立复跑 PAL Node 门禁 **13/13**，combined Node 门禁 **46/46**，无失败、无 unhandled rejection 报告。

### M2：abort DEAD 顺序与 hard trap 分类

- abort PAL executor 在 early hook 登记本地 panic，但不提前发布全局 DEAD；unwind 仍在 `catch_unwind` 后登记，避免抢占 result packet：`packages/libos/src/wasm_tombstone.rs:359-380`。
- Control 在 `fatal_task` 前读取 panic 状态；panic abort 使用 `FaultCode::PANIC=1` 并请求 `signalDeath=true`，hard trap 保持原码且不请求 DEAD：`packages/libos/browser/pal-control.mjs:110-119,139-148`。
- 主线程先 `libos_pal_pool_failed()`，后 `libos_pal_signal_death()`，再 await 清理：`packages/libos/browser/pal-pool.mjs:84-101`。
- Node 正负控覆盖 error 回执和 onerror 两条路径；实际 abort WASM 六场景中 mode 0/1 均为 pool fatal → DEAD wake `ok` → `FACADE_DEAD_PANIC:0x1`，mode 2 为 `FACADE_DEAD_HARDTRAP:0x4` 且无 death wake。

### M4：当前 PAL 全语义证据

- 当前 artifact SHA-256：`1f5057f09baa9096f509269aac4e95fcd7d772498e4b04a80d233c3cfc346bf8`；JS SHA-256：`2cb37328f857224b5a4d8051c910e764bae213c4bc00c986cbe3add3e3f42f84`。
- artifact 时间晚于当前 `thread.rs` 和 `pal-control.mjs`；构建日志 `agents/libos-closure-20261204/ws1i/pal-build4.log` 为 release 构建成功。
- 独立复跑四 shard，CPU 亲和集为 `0,1`、`2,3`、`4,5`、`6,7`，全部 exit 0；Chromium `157.0.8103.38`。
- 执行 59 次 case run、55 个唯一 case、68 个 scenario；case 41 的 2 个 sink、case 42/43 的各 5 个 sink 均包含。
- 仅排除性能 case **7/52**；其余默认语义 case 全执行。摘要 `pal-semantics-summary-final.json` 的 caseIds、scenario 数、排除边界和四 shard exit codes 与原始日志一致。

### owner-aware panic、primary tombstone 与 forced 生命周期未改坏

- `libos_pal_complete()` 仍通过 Arc 强引用数区分 join owner；有 owner 的 panic 进入 `PANICKED_FINISHED` 并保留原生 payload，无 owner 才升级 pool fatal：`packages/libos/src/pal/wasm_pool/thread.rs:442-510`。
- 当前默认浏览器日志保留 consumer panic 的 `panic-payload`、同 worker/slot/gen `childExit`、survivor=42、`incomplete:true`、`retired:false`，且无 `WASM_POOL_FATAL`。
- primary/ingress 仍要求 live tombstone、sentinel、真实 ErrorEvent、failurePending、DEAD `wake: ok / word: 1` 和 terminal unknown；owner 竞态仍保留结构化 `WASM_WORKER_SCRIPT` subsequent failure。
- `pal-pool.mjs` 与 WS1h 最终实现逐字节一致；forced 日志仍显示 4 个 executor target 全部销毁、`remaining=0`，join 明确失败且无 value。

### 大 A 语义、必要性与最小范围

本批未修改撮合、资金/股份、T+1、税费、涨跌幅、委托受理、存档或沪深交易日历，**未发现大 A 语义影响**。改动主体限于 LibOS 生命周期、panic/tombstone、验证夹具和必要接线，范围基本合理；合并包按 S2 隔离无关改动即可。

## 本次验证

| 检查 | 结果 |
|---|---|
| PAL Node 门禁（13 项） | **13/13 通过** |
| PAL + fixture Node 门禁（46 项） | **46/46 通过** |
| `cargo test --locked -p libos --features verification-harness -- --test-threads=8` | **153/153 通过**（126 unit + 27 integration） |
| PAL 全语义四 shard 独立复跑 | **4/4 exit 0；68 scenario 通过** |
| PAL artifact SHA 与摘要 | **一致** |
| scoped `git diff --check` | **通过** |
| fatal-before-close 只读复现 | **失败：close 错误 resolve** |
| 默认浏览器 fixture | 复核 WS1i 最终日志；为遵守只读约束未重跑会创建临时 symlink 的入口 |
| 当前源码 abort WASM | **未重跑**；现有制品早于 WS1i |

## 可否合并

**不可合并。**

必须先修复 B1–B3，并重新运行 Node 门禁、当前源码 abort WASM 六场景、默认浏览器门禁与 PAL 全语义验收。M2 与 M4 可以保留为已关闭证据，但在 B1–B3 修复前不能宣称 WS1h/WS1i 最终收口完成。
