# Step 1 Native PAL 实施报告

## 结论

Linux x86_64 的 Native PAL 实现已落地，简报列出的五项验收均通过。PAL 契约测试从 0/13 到 13/13，单独计时最慢 0.0233 秒。LibOS 全量通过 110 个用例，WASM 平台边界检查通过 3/3，固定 nightly 的 WASM 编译成功。Clippy 在 `src/pal/` 下零告警。

`fault_word` 已支持发布首个故障、唤醒订阅者和拒绝后续有效 `spawn`。`RawClock::sleep` 与 `RawJoin::join` 的跨线程熔断中断留待接线阶段解决。macOS futex 未确认。按简报由 Codex 实施，独立复核及 Git 提交留给 Claude，本报告交付实现和实测结果。

## 完整 diff 与红绿日志

- [本轮完整 diff（相对接手时的骨架，7 个文件）](../../.tmp/step1-native-pal/implementation.diff)
- [完整代码 diff（相对 HEAD，含 Claude 预先写入的骨架和格式化）](../../.tmp/step1-native-pal/worktree-code.diff)
- [契约文件独立 diff（仅新增 `FaultCode::PANIC = 1`）](../../.tmp/step1-native-pal/fault-code.diff)
- [骨架原始红灯](../../.tmp/step1-native-pal/red-skeleton.log) · [接手后复现红灯](../../.tmp/step1-native-pal/red-verified.log) · [加入隔离与边界断言后、实现前的红灯](../../.tmp/step1-native-pal/red-with-isolation.log) · [最终绿灯](../../.tmp/step1-native-pal/green.log)

两份完整 diff 均通过 `git apply --check --reverse`，用于确认补丁与当前工作树匹配。核对了 `ports.rs` 的所有原有签名与不变量注释，保留 13 条原有契约用例及其断言。新增断言覆盖零超时的值不匹配、自 join、panic 记录与全局根因一致、发布熔断后拒绝有效 `spawn`。

## 设计取舍

- **libc 依赖**。在 Native Unix 目标声明直接依赖，用于 `SYS_futex`、errno 常量、`timespec` 和 `clock_gettime`。根 workspace 继续锁定 `0.2.186`，独立 `consumer-probe` 继续锁定原有的 `0.2.191`，两个锁文件只添加 `libos → libc` 依赖边。规定的 `wasm32-unknown-unknown` 目标无需此依赖。Unix 用 `CLOCK_MONOTONIC` 与 `OnceLock` 锚点，其他 Native 目标的时钟使用 std `Instant`。
- **测试隔离**。直接报告故障和受管线程 panic 的两个用例各自启动当前测试二进制，只执行对应的一个用例。子进程各有 5 秒限时，超时会终止并回收。进程级首故障仍按生产语义锁存，其他用例继续使用测试框架默认并行。
- **SelfJoin**。`join(self)` 接收的句柄可以经 channel 移交给被管理线程本身。契约测试实际移交了句柄并收到了 `RawJoinFailure::SelfJoin`。实现使用 std 的线程 ID 比较，其他 join 使用 std，保留其线程局部析构同步语义。
- **macOS（未确认）**。候选为 `os_sync_wait_on_address` 系列，也可评估 `__ulock_wait` / `__ulock_wake`。最低系统版本、超时语义与返回值仍待实机核对。非 Linux 的 futex 阻塞和唤醒保留显式 `todo!()`，相关目标未运行。
- **故障发布**。CAS 选中首个报告，首个报告在写完根因后以 Release 发布 `fault_word`，再唤醒等待者。`poll` 以 Acquire 读取故障字。级联计数以 `u32` 饱和。与首次发布重叠的后续报告可以先完成计数并返回，在首个报告发布前 `poll` 仍可能返回 `None`。发布完成后读取的原因和线程编号来自同一条记录。
- **panic 和线程编号**。入口捕获 panic 后先报告，再处理 payload。若自定义 payload 的析构再次 panic，第二个 payload 会被遗留以保证原始结构化失败可返回。线程编号从 1 用 `fetch_add(1)` 分配，预留编号上半区承接耗尽边界处已通过检查的并发分配，避免回绕重用。
- **熔断接线边界**。`RawFault` 的不变量要求长期等待能被故障字打断。现有 `RawClock::sleep` 只允许成功或浏览器线程禁阻的 `WaitForbidden`，并保证至少休眠指定时长。`RawJoinFailure` 也没有全局熔断分支，std join 会一直等待目标线程退出。当前实现只直接唤醒等待 `fault_word` 的订阅者。建议接线批次先定义 sleep 和 join 的 `WorldAborted(FaultRecord)` 结果与成功时的时长、析构保证，再提供可被故障字打断的等待路径。本轮保留契约原文。

## 验收记录

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| `timeout 120 cargo test -p libos --lib pal::` | 13/13，测试进程耗时 0.02 秒 | [绿灯](../../.tmp/step1-native-pal/green.log) |
| PAL 每条用例单独运行 | 4 路并发，每个子进程限时 8 秒，整个批次限时 10 秒，最慢 0.0233 秒 | [逐条计时](../../.tmp/step1-native-pal/pal-case-timings.log) |
| `cargo test -p libos` | 86 个单测、24 个集成用例全部通过，主单测二进制耗时 0.03 秒 | [全量日志](../../.tmp/step1-native-pal/libos-full.log) |
| `cargo clippy -p libos --all-targets` | 成功，`src/pal/` 零告警。其他测试和 `wasm_tombstone` 有 5 条既有告警 | [Clippy](../../.tmp/step1-native-pal/clippy.log) |
| `cargo fmt -p libos` 与 `cargo fmt -p libos -- --check` | 均成功 | [格式检查](../../.tmp/step1-native-pal/fmt.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 3/3 | [平台边界](../../.tmp/step1-native-pal/platform-boundary.log) |
| 从 `apps/web-wasm` 用 `nightly-2026-09-05` 和指定 target 目录运行 `cargo check -p libos --target wasm32-unknown-unknown` | 成功。manifest、目标特性和 PAL 外的 Rust 源码有既有告警 | [WASM 编译](../../.tmp/step1-native-pal/wasm-check.log) |
| `consumer-probe` 使用独立锁文件运行 `cargo test --locked` | 2/2，冷编译 31.26 秒，测试进程 0.02 秒 | [独立消费](../../.tmp/step1-native-pal/consumer-probe.log) |

Cargo 构建使用 `CARGO_BUILD_JOBS=8`，宿主可见 128 个逻辑 CPU。完整测试采用默认 libtest 并行，并由进程外 `timeout 300` 约束。补充使用 `strace` 检查了三条路径。对 20 ms 等待注入 `EINTR` 并延迟约 6 ms 后，下一次 syscall 的相对超时为 13.937190 ms，最终返回 `ETIMEDOUT`。零超时用例没有 `FUTEX_WAIT_PRIVATE` 调用。在阻塞进展用例中，探测线程退出后，`FUTEX_WAKE_PRIVATE` 返回 130。 [EINTR](../../.tmp/step1-native-pal/futex-eintr.strace) · [零超时](../../.tmp/step1-native-pal/futex-zero.strace) · [阻塞进展](../../.tmp/step1-native-pal/blocked-threads.strace)

PAL 代码仍是 `libos` 内部模块，未接到 `thread_facade`、`wait` 或 `clock`。本轮差异限于平台设施、测试和依赖边，未涉及沪深交易规则、撮合、交易时钟或存档契约。`wasm_pool.rs` 与接手时快照逐字节一致。独立复核尚未执行。
