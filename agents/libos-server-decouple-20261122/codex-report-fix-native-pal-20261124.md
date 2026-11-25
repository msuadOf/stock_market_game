# Native PAL 复核项修复报告（2026-11-24）

## 结论

五项必须修均已实施。Linux x86_64 定向测试通过 22 条，LibOS 全量通过 119 条，PAL 压测通过 200 轮。独立复核待执行。

| 必须修 | 状态 | 验证 |
| --- | --- | --- |
| 1. 熔断打断 `sleep` 和 `join` | 已修 | 红灯复现长期等待超时。绿灯在确认等待线程已进入内核后报告故障，`join` 与 `sleep(60s)` 均在同一 1 秒预算内返回 `WorldAborted`。目标在放行后退出，`cascade` 仍为 0。另测 TLS 析构期间也可中断，以及成功 `join` 时 TLS 已析构。 [红灯](../../.tmp/fix-native-pal/red-behavior.log) · [绿灯](../../.tmp/fix-native-pal/green-pal.log) · [一次真实唤醒两个等待者](../../.tmp/fix-native-pal/join-futex.strace) |
| 2. 并发 `report` 发布窗口 | 已修 | 红灯复现 A 在 CAS 后暂停时 B 返回后仍读到 `None`。绿灯在 A 保持暂停时验证 B 读到首个根因、拒绝有效 `spawn`，且实际唤醒等待者。首故障、线程 panic 和 32 个并发报告也通过，最终 `cascade = 31`。 [红灯](../../.tmp/fix-native-pal/red-behavior.log) · [绿灯](../../.tmp/fix-native-pal/green-pal.log) |
| 3. 契约测试目标 | 已修 | 仅 64 位 Linux 编译 Native 契约测试。其他目标待补后端及对应 runner。静态门禁用 `rustc --print cfg` 核对目标矩阵。 [静态红灯](../../.tmp/fix-native-pal/red-target-guards.log) · [静态绿灯](../../.tmp/fix-native-pal/green-target-guards.log) · [WASM 编译](../../.tmp/fix-native-pal/wasm-check.log) |
| 4. 栈大小边界 | 已修 | `Some(0)`、`usize::MAX`、`usize::MAX - page_size + 2` 返回 `InvalidStackSize`。`Some(1)` 由 Builder 提升到最小宿主栈。其余宿主拒绝归类为 `HostRefused`。 [红灯](../../.tmp/fix-native-pal/red-behavior.log) · [绿灯](../../.tmp/fix-native-pal/green-pal.log) |
| 5. Linux futex ABI | 已修 | syscall 后端限定为 Linux 64 位，其他目标进入显式未实现分支。x86_64 已实跑，aarch64 已交叉编译（含测试），原生未实跑。 [静态红灯](../../.tmp/fix-native-pal/red-target-guards.log) · [静态绿灯](../../.tmp/fix-native-pal/green-target-guards.log) · [aarch64 交叉编译](../../.tmp/fix-native-pal/aarch64-check.log) |

建议项一并落实。唤醒用例通过 Linux `/proc/self/task/<tid>/syscall` 确认等待者入队，断言真实唤醒数和 500 ms 内返回。阻塞进展用例确认全部线程已进入 futex，探测线程在 gate 放行前发送完成信号，随后统一放行并回收。隔离 runner 核对成功退出且恰好通过一条用例。SelfJoin 独立成例。熔断字的写权限收回 Native 实现，端口注释已区分错误级别。 [契约测试](../../packages/libos/src/pal/contract_tests.rs) · [红灯阶段源码快照](../../.tmp/fix-native-pal/red-source/)

## 接口改动及对上层门面的影响

| 接口或契约 | 改动和原因 | 对上层门面的影响 |
| --- | --- | --- |
| `RawClock::sleep` 与 `SleepFailure` | 返回 `Result<(), SleepFailure>`。新增 `Forbidden(WaitForbidden)` 和 `WorldAborted(FaultRecord)`，使阻塞限制与故障中断分别可匹配。 | 接线时需分别映射两类失败。WASM 占位已同步签名。 |
| `RawJoinFailure`、`RawJoin::join`、`RawThread` 的 TLS 契约 | 添加 `WorldAborted(FaultRecord)`，说明句柄被消费后仍由平台释放宿主资源。成功 `join` 保证 TLS 析构结束，目标自身首个入口 panic 保留 `Panicked`。 | 接线时增加熔断分支。调用方需据 `join` 结果判断清理语义，`is_finished` 仍沿用 std 的入口收尾观测。 |
| `RawFault::fault_word` | 删除返回 `&AtomicU32` 的接口，改用 `wait_while_healthy(timeout)`。`ValueMismatch` 表示已熔断，唤醒后以 `poll` 复查。 | 等待方可订阅熔断，置位和清零权封装在后端。需要同时等业务谓词的屏障，可在 PAL 内按 Native `join` 的方式组合等待。 |
| `RawFault::report` 与 `poll` | 明确根因在 `report` 返回前可读，`report` 通知等待者，输入的 `cascade` 由 PAL 按报告次数重新统计。 | 接线后可在 `report` 返回即读取根因或发起下一步清理。存在并发报告时，读取的计数是当时快照。 |
| `SpawnFailure::InvalidStackSize` | 更新栈大小的契约注释，区分页对齐溢出与合法非零请求。变体签名沿用。 | 接线时仍可沿用现有分类，诊断可用 `requested` 给出原请求。 |
| `ports.rs` 文件头 | 区分可恢复结构化错误、平台或程序不变量失败（panic）、进程级异常。 | 接线需分别保留可恢复错误、平台故障和宿主退出的诊断边界。 |

PAL 仍处于私有骨架阶段。现有 LibOS 门面、交易时钟以及沪深 A 股交易、撮合、结算、存档路径沿用原入口。 [端口定义](../../packages/libos/src/pal/ports.rs) · [模块说明](../../packages/libos/src/pal/mod.rs)

## 实现取舍

- **线程回收。** `std::thread::Builder` 创建线程，入口写独立结果槽并发布完成字。Linux `join` 在入口运行期间等待完成字与熔断字。由于入口完成时 TLS 仍可能阻塞，Linux 接管同一个 std pthread 句柄，用非阻塞 `pthread_tryjoin_np` 确认宿主退出，再按 std 的结果槽模式取回结果或重抛保留的异常 payload。这一取舍使 TLS 收尾阶段也可中断，并保留单个 OS 线程承载每个受管线程。提前返回时，std 句柄或已移交的 pthread 句柄按所在阶段 detach，目标继续收尾。 `futex_waitv` 被旧内核或 syscall 过滤器拒绝时，入口阶段改为最多 5 ms 的完成字等待并复查熔断。TLS 收尾阶段检查退出状态，在熔断字上每次最多等 1 ms。 [Native 实现](../../packages/libos/src/pal/native.rs) · [注入 ENOSYS 的结果](../../.tmp/fix-native-pal/join-futex-fallback.log) · [pthread_tryjoin_np 手册](https://man7.org/linux/man-pages/man3/pthread_tryjoin_np.3.html)
- **根因发布。** 用 512 KiB 零初始化静态槽保存每个 `FaultCode` 的首个非零 `thread_id`，另用索引区间编码 `thread_id = 0`。槽经原子写入后保持不变，同码竞争的报告者可选用已写好的候选。选中根因与发布非零熔断字共用一次 Release CAS。后到者可直接读取根因并补做 `wake_all`，无需等首个发布者恢复执行。报告计数用原子操作饱和累加，`cascade` 等于报告数减一。正在执行的报告也可能已进入计数。 [Native 实现](../../packages/libos/src/pal/native.rs)
- **栈大小。** 页大小从 Unix `sysconf(_SC_PAGESIZE)` 读取。额外拒绝最高的可对齐值并归类为 `HostRefused(InvalidInput)`，因为锁定版 std 的 pthread 属性重试表达式 `size + page_size - 1` 会先计算前两个操作数。 [Rust std Unix 线程实现](https://github.com/rust-lang/rust/blob/1.96.1/library/std/src/sys/thread/unix.rs)
- **ABI。** Linux 64 位分支编译期检查 libc `timespec` 总长 16 字节及纳秒字段偏移 8 字节。`SYS_futex` 的 `FUTEX_WAIT_PRIVATE` 接收相对超时。32 位 Linux 的旧 `SYS_futex` 可能要求 time32 布局，已从 syscall 后端排除。`futex_waitv` 按 Linux UAPI 使用 24 字节等待项，x86_64 跟踪确认两个私有 32 位等待字由一次调用登记。 [Linux futex UAPI](https://github.com/torvalds/linux/blob/v7.0/include/uapi/linux/futex.h) · [FUTEX_WAIT 手册](https://man7.org/linux/man-pages/man2/FUTEX_WAIT.2const.html) · [syscall 跟踪](../../.tmp/fix-native-pal/join-futex.strace)

## 验收记录

| 命令 | 结果 |
| --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`，外层 Node 进程树 deadline 为 10 s | 22/22。预编译后，测试体 0.02 s。 [绿灯日志](../../.tmp/fix-native-pal/green-pal.log) |
| `cargo test -j 16 -p libos`，16 个测试线程，长验收总 deadline 300 s | 119/119，含 95 个 LibOS 单元用例。 [全量日志](../../.tmp/fix-native-pal/libos-full.log) |
| `cargo clippy -j 16 -p libos --all-targets` | 退出码 0，`src/pal/` 零告警。保留 PAL 之外已有告警。 [Clippy](../../.tmp/fix-native-pal/clippy.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 3/3。 [平台边界日志](../../.tmp/fix-native-pal/platform-boundary.log) |
| 在 `apps/web-wasm` 使用 `nightly-2026-09-05` 和 `../../.tmp/fix-wasm-target` 运行 `cargo check -j 16 -p libos --target wasm32-unknown-unknown` | 编译通过。WASM PAL 行为验收待对应后端实现后执行。 [WASM 日志](../../.tmp/fix-native-pal/wasm-check.log) |
| 同一 PAL 测试二进制连续 200 轮，4 轮并发，每轮 `--test-threads=16` | 200 轮通过，0 轮失败，1.299 s。 [汇总及二进制哈希](../../.tmp/fix-native-pal/stress-summary.log) · [逐轮日志](../../.tmp/fix-native-pal/stress/) |
| 单文件 `rustfmt --edition 2024 --check` 与两份 diff 的 `git apply --check --reverse` | 通过。 [并发配置与进程采样](../../.tmp/fix-native-pal/concurrency.log) |

实现中修正了结果槽的线程共享类型和解包错误。首轮 10 秒定向验收遇到 Cargo 包缓存锁与冷编译，监督器当时未能确认进程组清理。随后看到命令已退出，单独预编译，再在相同 10 秒预算内通过定向验收。 [编译日志一](../../.tmp/fix-native-pal/green-first.log) · [编译日志二](../../.tmp/fix-native-pal/green-build-option.log) · [超时日志](../../.tmp/fix-native-pal/pal-cargo-cache-lock-timeout.log) · [预编译](../../.tmp/fix-native-pal/pal-build.log)

## 遗留与接线前问题

- aarch64 原生实跑待验证。macOS、Windows、32 位 Linux 和 Browser 的对应 PAL 后端及契约 runner 待补。
- 确定门面返回值 `T` 的存放、单次取出和丢弃责任，并定义这三步与 TLS 完成及宿主退出的顺序。
- 确定现有门面错误映射、原 panic payload 的所有权与重抛点，以及清理失败与根因的呈现顺序。
- 确定熔断作用域，覆盖同进程多会话、正常关闭、会话替换和恢复。为屏障同时等待业务谓词及熔断的路径定义可测契约。

## 完整 diff

- [本轮完整 diff（相对接手时，5 个 PAL 文件）](../../.tmp/fix-native-pal/implementation.diff)
- [PAL 完整代码 diff（相对 HEAD，含既有模块声明和依赖边）](../../.tmp/fix-native-pal/worktree-pal.diff)

已确认接手前的 tracked diff 与当前逐字节一致，其中三个原有格式化文件由本轮范围外的提交处理。报告和补丁交付 Claude 做独立复核及 Git 操作。
