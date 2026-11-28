# Codex 简报：Step 1 填充 Native PAL 骨架（2026-11-23）

全部输出中文，专业名词和代码名保持英文。你是实施者。git 写操作由 Claude 来做。不派生 subagent。worktree 内 AGENTS.md 的模型条款是旧版本，可以忽略。

## 0. 背景

用户采纳了 Carbon 方案 A，必读：
- `/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/direction-carbon-greenfield-20261123.md`
- 同目录 `agy-carbon-greenfield-20261123.md` 的 §1.2 和 §3.4

用户授权 L0（Claude）先写骨架，再由你填充细节。骨架已在本 worktree 里：

- `packages/libos/src/pal/mod.rs`：唯一的平台选择点，`Platform` 类型别名。
- `packages/libos/src/pal/ports.rs`：四个 Port 的契约，含不变量注释和错误枚举。
- `packages/libos/src/pal/native.rs`：Native 后端，函数体是 `todo!()`，**你来填**。
- `packages/libos/src/pal/wasm_pool.rs`：WASM 后端，**本次不动**，等 Step 0a 结论。
- `packages/libos/src/pal/contract_tests.rs`：13 条契约测试，现在全红。

## 1. 目标

把 `native.rs` 填完，使下面的命令 13/13 全绿，且每条用例 ≤10s：

```
cd /data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123
timeout 120 cargo test -p libos --lib pal::
```

## 2. 实现要求

- **Futex**：Linux 用 `libc::syscall(SYS_futex, FUTEX_WAIT_PRIVATE / FUTEX_WAKE_PRIVATE)`，超时用相对 `timespec`。
  - `EAGAIN` 映射为 `ValueMismatch`，`ETIMEDOUT` 映射为 `TimedOut`。
  - `EINTR` 时在循环内按剩余时间重试。
  - `Some(Duration::ZERO)` 只做比较：值相等返回 `TimedOut`，不等返回 `ValueMismatch`，不进 syscall。
  - 其他 errno 不得静默处理，应 panic 并带上 errno，这属于契约破坏。
  - 若要新增 `libc` 依赖，在报告里写明理由。仓库根 `Cargo.lock` 里如已有 libc，复用同一版本。
  - macOS 分支本次可以留 `todo!()`，但要写明 macOS 的候选方案（例如 `os_sync_wait_on_address` 或 `__ulock_wait`），并标“未确认”。
- **Clock**：`CLOCK_MONOTONIC` 减去进程级锚点，锚点用 `OnceLock` 惰性初始化。
- **Thread**：
  - 用 `std::thread::Builder` 实现。
  - `thread_id` 来自进程级 `AtomicU64::fetch_add(1)`，从 1 开始。
  - panic 用 `catch_unwind` 在入口外层捕获，映射为 `RawJoinFailure::Panicked(FaultRecord { code, thread_id, cascade: 0 })`，同时调用 `NativePal::report`。
  - `FaultCode` 码表定义在 `ports.rs`：用 `impl FaultCode { pub const PANIC: Self = Self(1); ... }` 的形式，你可以增补条目，但不得改结构体形状。
  - `Some(0)` 栈大小返回 `InvalidStackSize`。
  - `SelfJoin`：骨架的 `join(self)` 签名使自 join 难以触发。请判断是否需要，并在报告里说明。
- **Fault**：
  - 首个故障胜出用 CAS 实现。级联计数用原子量，热路径和 trap 路径都不分配。
  - `report` 置位 `fault_word` 后 `wake_all`。
  - `poll` 返回首个故障记录，`cascade` 为当前计数。
  - 测试隔离：选择以下任一方案，并在报告里说明理由：
    1. 给 Fault 加一个仅 `cfg(test)` 的复位钩子；
    2. 让该用例在独立进程中运行。
- **不得修改契约**：`ports.rs` 的签名、不变量注释和 `contract_tests.rs` 的断言都不得弱化。若认为契约本身有错，先在报告里写明理由和建议的改法，再改；改动要单独列成 diff 段。
- **std 优先**：不写自研的 `Mutex`、`Condvar`、`mpsc`。
- **本次不接线**：`pal` 不接到 `thread_facade`、`wait`、`clock`，保留 `#![allow(dead_code, unused_imports)]`，接线另批进行。

## 3. 验收

1. `timeout 120 cargo test -p libos --lib pal::` 13/13 通过。附上红灯日志（填充前，已知全红）和绿灯日志。
2. `cargo test -p libos` 全量通过，没有回归。用测试框架的默认并行，单条 ≤10s。
3. `cargo clippy -p libos --all-targets` 中 `src/pal/` 零警告；`cargo fmt` 已执行。
4. `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` 通过。
5. WASM 端仍能编译：

   ```
   cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/skeleton-wasm-target cargo check -p libos --target wasm32-unknown-unknown
   ```

## 4. 报告

写到 `agents/libos-server-decouple-20261122/codex-report-step1-native-pal-20261123.md`（本 worktree 内）：

- 先写结论，再给完整 diff 和红绿日志路径。
- 日志放 `.tmp/step1-native-pal/`，不用 `/tmp`。
- 每一项设计取舍单独列一条：libc 依赖、测试隔离、SelfJoin、macOS。

## 5. 硬性规则

- TDD。
- 不静默吞错。
- 不用 `nohup`、`setsid`、`&`。
- 任何一步 30 分钟没有进展，停下并写清卡点。
