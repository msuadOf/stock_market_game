# WS1h 实施报告（2026-12-04）

## 结论

M1、M2 已按 TDD 修复。最终 Node 门禁 **13/13**，Rust `verification-harness` **153/153**；真实 `panic="abort"` WASM 的 child-death 六场景、join lifecycle 三场景与 owner 场景通过，unwind 同组回归及 deferred lifecycle 四场景通过。

未修改 detached panic 夹具断言、engine 业务、交易规则、AGENTS/ROLE/memory、性能采集器；未 commit/push/stash/checkout。`packages/libos/src/pal/wasm_pool.rs` 相对 WS1h 基线无新增改动。

## M1：异步 release / messageerror

### 根因

- `messageerror` 只调用 `cancel()`，未标记 Control 不可信，仍等待 abort ack；测试替身没有 `addEventListener` 时产生 secondary rejection。
- `release()` 已异步化，但 startup catch 未 await；fatal 先 reject `terminated`，清理失败只能更新局部变量，无法再交付。
- abort ack 超时后虽进入 `finally`，但清理错误没有稳定聚合；`release()` 重入直接返回，后到调用方无法等待同一次清理结果。

### 修复

- `messageerror`、启动期 error/fatal 均设置 `controlFailed=true`，不可信 Control 直接物理终止，不再等 ack。
- `release()` 缓存同一个 `releasePromise`；port close、abort 请求/ack、Control terminate、owner dispose 逐项执行，错误显式聚合。ack 超时仍尝试 terminate，并把超时交付调用方。
- fatal 路径依次完成 pool fault、可选 DEAD、清理，再 reject `terminated`/待定的 `close`；startup catch await 清理并聚合启动错误。
- 正常 close 在收到 Control `closed` 后释放；fatal/abort 与 close 竞争时共享同一清理结果。

### 红绿证据

- 基线现有门禁：`baseline/node-red.log`，5 项中 1 失败，复现 `terminations 0 !== 2` 与 unhandled rejection。
- 新 M1 测试对基线实现：`red-m1-final.log`，**0/4，4 项全部按预期失败**，并保留 startup secondary rejection。
- 最终：`green-node-final2.log`，**13/13**，包含 abort ack 超时、fatal 清理失败、startup 清理失败、messageerror 不等 ack。

## M2：panic=abort 的 DEAD 空档

### 根因

1. `wasm_tombstone_early` 对 PAL executor 只跳过全局 DEAD，没有登记共享 task 的 panic；原先依赖 `catch_unwind` 后的 `early_panic()`，但 abort 不返回。
2. 实际 abort 在 Chromium 中既可能经 executor `{error, stage:"entry"}` 回执返回，也可能经 `Worker.onerror` 返回；两条路径均未读 panic 状态。
3. `libos_pal_fatal_task` 会把任务字覆盖为 `ABORTED`，必须先读状态；且 abort panic 必须使用 `FaultCode::PANIC=1`，不能沿用 entry error 的 `4`，否则 join 会误报 hard trap。

### 修复

- `wasm_tombstone_early` **仅在 `panic="abort"` 的 PAL executor** 调用 `early_panic()` 登记共享 task 状态，不提前发布 DEAD。unwind 保持原有关口 catch_unwind 后登记，避免提前唤醒抢占结果 packet。
- 新增只读导出 `libos_pal_task_panicked(token)`，不消费 token 所有权。
- Control 的 transportFailure 与 error 回执路径在 `fatal_task` 前读取状态：panic abort 先发布 pool fault，再发 `signalDeath=true`；hard trap 保持原故障码且不发 DEAD。
- 浏览器夹具新增 `--abort-contract`，保留原 child-death/owner 断言，并新增 panic 的 `WASM_POOL_FATAL` 必须先于 DEAD wake 的顺序断言。

### 红绿证据

- Node 对基线 Control：`red-m2-node-final.log`，**0/4**；最终 `green-node-final2.log` 覆盖 error 回执和 onerror 两条路径的 panic/hard trap。
- 实际 abort 红态（同一最终 abort WASM，仅换回基线 Control）：`red-abort-browser-final2.log` exit 1；mode 0 为 `WASM_POOL_FATAL`、`FACADE_DEAD_HARDTRAP:0x4`、death wake `timed-out`。
- 实际 abort 绿态：`green-abort-browser-final2.log` exit 0。mode 0/1（静态与动态 panic，各 pending=false/true）均为 `WASM_POOL_FATAL` → `FACADE_DEAD_PANIC:0x1` → death wake `ok`；mode 2 hard trap 仍为 `FACADE_DEAD_HARDTRAP:0x4` 且无 death wake。owner 为 `WASM_WORKER_DEATH`、terminal unknown。
- 机器可读摘要：`green-abort-browser-final2-summary.json`、`red-abort-browser-final2-summary.json`。

## WASM 与浏览器实测

- 构建：固定 `nightly-2026-09-05`、受控 PAL sysroot、`verification-harness`、`CARGO_BUILD_JOBS=16`，进程外 300000ms deadline。
- abort 构建显式用 `RUSTFLAGS` 覆盖项目默认 `panic=unwind`，完整参数见 `abort-rustflags.txt`；最终 `--no-opt` 避免 wasm-opt 在共享期限末端被 SIGKILL。编译与打包均 exit 0。
- abort WASM SHA-256：`a6fdb65101c4941e9719430ca759d5e19d377274008de199238f14f40b752487`；JS SHA-256：`24b01fb3b6da45c7eecc0f6489f97e0b9309cf1ca621b850d8be70d9b6dfd8dc`。
- Chromium：`157.0.8103.38`。每个 child-death 模式使用独立 page；join lifecycle 三场景亦通过。
- unwind 回归：`green-unwind-child-owner-final2.log` exit 0；`green-unwind-deferred-final2.log` exit 0（含 consumer panic 原生 payload）。
- 开发期曾发现把 abort 状态登记无条件应用到 unwind 会导致 consumer payload 回归，失败日志保留在 `green-unwind-deferred-lifecycle.log`；最终用 `cfg(panic="abort")` 隔离后上述回归通过。

## 改动文件

- `packages/libos/browser/pal-pool.mjs`
- `packages/libos/browser/pal-control.mjs`
- `packages/libos/src/wasm_tombstone.rs`
- `packages/libos/src/pal/wasm_pool/thread.rs`
- `packages/libos/tests/pal-browser/release-errors.test.mjs`（新增）
- `packages/libos/tests/pal-browser/control-abort.test.mjs`（新增）
- `packages/libos/tests/pal-browser/control-abort-adapter.mjs`（新增）
- `agents/wasm-tombstone-followup/browser-fixture/run.mjs`（新增 abort 验收入口与顺序断言）

WS1h 相对基线 diff：`ws1h.diff`。`git diff --check` exit 0，见 `diff-check.exit`。

## 未决问题

- 按项目门禁仍需未实施改动的独立 subagent 复核完整 diff；本轮未声称完成独立复核。
- 保留既有 Vite `esbuild` unresolved-import 警告与 favicon 404；最终浏览器命令均 exit 0，未修改无关依赖或资源。
- 早期构建尝试因复用未含 TLS 补丁的 sysroot 缓存而链接失败，以及 wasm-opt 在 300000ms 末端被 SIGKILL；日志均保留。最终使用新受控 sysroot、独立 target 与 `--no-opt` 成功，不以失败尝试冒充通过。
