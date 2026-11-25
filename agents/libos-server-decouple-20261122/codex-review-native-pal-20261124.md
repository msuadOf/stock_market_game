# Step 1 骨架与 Native PAL 独立复核（2026-11-24）

## 结论

**修完必须项后可以合并。** Linux x86_64 定向与全量测试、Clippy、平台边界检查及固定 nightly 的 WASM 编译全部通过，PAL 重复运行 200 轮，失败 0 轮。代码审查发现当前接口承诺了 Native 无法提供的熔断行为，并发报告可能提前返回，未实现的后端会被全量测试选中，栈参数与部分 Linux ABI 的边界也需收紧。本批 PAL 尚未接线，沪深交易、撮合、结算和存档语义未受影响。

### 必须修

1. **骨架与 Native 实现 · 熔断无法中断长期等待。** `RawFault` 明定屏障、`join`、`sleep` 必须能被熔断字打断。Native `report` 只通知故障字地址，`sleep` 用 `std::thread::sleep`，`join` 直接进入 OS join。可用独立进程做反例：一个受管线程等待未释放的 gate，另一个线程 join 它，同时第三个线程 sleep 60 秒。主线程确认两个等待方已进入，再报告故障。熔断字置位后 sleep 仍等 60 秒，join 要等 gate 被释放。建议给 sleep 和等待线程终态的路径定义结构化 `WorldAborted`，使等待同时响应业务终态和故障通知。中断等待必须保留尚未退出线程的回收责任，成功 join 继续保证 TLS 析构完成。补足两个时序的有界测试。 [ports.rs:94](../../packages/libos/src/pal/ports.rs#L94) · [ports.rs:127](../../packages/libos/src/pal/ports.rs#L127) · [ports.rs:173](../../packages/libos/src/pal/ports.rs#L173) · [native.rs:181](../../packages/libos/src/pal/native.rs#L181) · [native.rs:202](../../packages/libos/src/pal/native.rs#L202) · [native.rs:284](../../packages/libos/src/pal/native.rs#L284)

2. **Native 实现 · 并发 `report` 可以在熔断尚未发布时返回。** 在线程 A 赢得 CAS 后、写记录前暂停 A。线程 B 报告另一个故障，递增计数，在看见故障字仍为 0 时立即返回。让 B 在同一线程紧接着调用 `poll` 或发起有效 `spawn`，此时会得到 `None` 或获准 spawn。只与首个尚未完成的报告重叠的 `poll` 返回 `None` 可以接受，但 B 已返回仍可观察健康，破坏了 `report` 的熔断契约。若 A 无法继续，现有等待者也没有其它发布者。建议用 CAS 直接发布指向完整、不可变、预先有稳定生命周期的记录的索引或指针，允许后续报告者协助置位并通知。故障热路径仍需无分配、无阻塞。用受控暂停点复现该时序，单纯把内存序换成 `SeqCst` 无法消除两个状态之间的窗口。 [ports.rs:175](../../packages/libos/src/pal/ports.rs#L175) · [native.rs:237](../../packages/libos/src/pal/native.rs#L237) · [native.rs:275](../../packages/libos/src/pal/native.rs#L275)

3. **骨架与 Native 实现 · 全量测试会在未实现的 Native 后端调用 `todo!()`。** 骨架对所有 `cfg(test)` 目标启用契约模块，在 macOS 或 Windows 跑全量时，匹配值的正超时会进入未实现的 futex wait，Fault 也会进入未实现的 wake。受管线程 panic 后 `report` 走该分支，`join` 还会重抛这次实现层 panic。建议在 PAL 测试入口把现有 Native 全套限制到实际支持的后端，并把复用的断言留给后续 Browser runner。若扩大 Native 支持范围，再启用对应契约。macOS、Windows 本机未实跑，失败路径已按条件编译和函数体核实。 [mod.rs:38](../../packages/libos/src/pal/mod.rs#L38) · [mod.rs:50](../../packages/libos/src/pal/mod.rs#L50) · [native.rs:127](../../packages/libos/src/pal/native.rs#L127) · [native.rs:206](../../packages/libos/src/pal/native.rs#L206) · [native.rs:257](../../packages/libos/src/pal/native.rs#L257)

4. **Native 实现 · 栈参数的可表示性没有在 PAL 边界校验。** `Some(0)` 被分类为 `InvalidStackSize`，非零值直接交给 std。Linux std 会把 `Some(1)` 提升到宿主最小栈，此值可按 Builder 的最小值语义接受。超大请求如 `Some(usize::MAX)` 落入宿主拒绝也只得到 `HostRefused`。若宿主在设属性时返回 `EINVAL`，锁定版 Rust std 的页对齐分支会执行 `stack_size + page_size - 1`，该输入在启用溢出检查时可 panic。实际宿主是否进入该分支未确认。建议先检查上取整是否可表示，对已知非法值返回 `InvalidStackSize`，保留合法请求因 OS 资源限制而失败的 `HostRefused`。测试零、最小值约定和 `usize::MAX`。 [ports.rs:103](../../packages/libos/src/pal/ports.rs#L103) · [ports.rs:119](../../packages/libos/src/pal/ports.rs#L119) · [native.rs:221](../../packages/libos/src/pal/native.rs#L221) · [native.rs:265](../../packages/libos/src/pal/native.rs#L265) · [Rust Unix 线程实现](https://github.com/rust-lang/rust/blob/1.96.1/library/std/src/sys/thread/unix.rs#L67-L105)

5. **Native 实现 · Linux futex 的目标范围宽于已验证的 syscall ABI。** `target_os = "linux"` 直接把 libc 的 `timespec` 传给 `SYS_futex`。锁定的 libc 0.2.186 在启用 `musl32_time64` 时给这个结构加入私有填充字段，当前结构字面量无法构造它。仅改用默认值填字段也不足以保证 ABI。例如 i686 的 `SYS_futex=240` 是旧 time32 入口，将 time64 布局传进去，20 ms 的超时可能被解读为 0 秒 0 纳秒。建议按已验证、布局匹配的目标收窄该后端及测试，或为 time32/time64 各选匹配的 syscall 和结构并加目标验收。32 位目标未交叉编译或实跑，结论来自 libc 和内核 ABI。 [native.rs:54](../../packages/libos/src/pal/native.rs#L54) · [native.rs:69](../../packages/libos/src/pal/native.rs#L69) · [libc 构建条件](https://docs.rs/crate/libc/0.2.186/source/build.rs) · [libc timespec](https://docs.rs/crate/libc/0.2.186/source/src/unix/mod.rs) · [Linux x86 syscall 表](https://github.com/torvalds/linux/blob/v7.0/arch/x86/entry/syscalls/syscall_32.tbl)

### 建议修

1. **骨架测试 · 让唤醒与阻塞进展的断言测到目标行为。** 实测 `wake_one` 返回 0，Fault 两次 `wake_all` 也均返回 0，两个用例仍通过。当前先改变谓词，未入睡者可直接结束，已入睡者也可等 2 秒超时再重查。进展用例同样只创建超过核数的线程，缺少确认这些线程都已进入等待的同步点。建议在有确定登记点的隔离夹具中断言实际唤醒数及等待者退出，进展测试给 probe 配独立的有界完成信号并保证失败时能清理。为并发首故障/级联、join 两种先后顺序、detach、TLS 析构、超大超时及 Browser 禁阻补代表性用例，按阶段放入对应 runner。 [contract_tests.rs:84](../../packages/libos/src/pal/contract_tests.rs#L84) · [contract_tests.rs:197](../../packages/libos/src/pal/contract_tests.rs#L197) · [contract_tests.rs:233](../../packages/libos/src/pal/contract_tests.rs#L233) · [wake_one 跟踪](../../.tmp/review-native-pal/futex_wake_one_releases_a_waiter.strace) · [Fault 唤醒跟踪](../../.tmp/review-native-pal/fault_first_wins_counts_cascade_and_wakes_waiters.strace)

2. **Native 测试改动 · 让隔离 runner 确认子用例已经执行。** 重启同一个测试二进制是合理隔离，保留了生产的单向锁存。父进程只查退出码，`--exact` 选中 0 条也会退出成功。当前日志已确认两个子用例各运行 1 条。建议固定传入用例全名并校验恰好执行一条或校验完成回执。Browser 需要独立隔离宿主，不能复用 Native 的 `current_exe` / `Command`，新增 self join 的 `recv_timeout` 也应按 Browser 等待能力验证。文件头承诺不含无界阻塞，但部分业务 `join` 和轮询只靠外部 watchdog，应同步描述或给用例可退出的时间边界。 [contract_tests.rs:3](../../packages/libos/src/pal/contract_tests.rs#L3) · [contract_tests.rs:21](../../packages/libos/src/pal/contract_tests.rs#L21) · [contract_tests.rs:84](../../packages/libos/src/pal/contract_tests.rs#L84) · [contract_tests.rs:135](../../packages/libos/src/pal/contract_tests.rs#L135)

3. **骨架接口 · 接线前锁定上层兼容契约。** `RawEntry` 把 `T` 交给未来门面，原始 `join` 只返回 `()`。例如现有 `WorkerHandle<Result<(), RuntimeError>>` 要取回业务结果，Native World 的失败清理还会保存并重抛原 panic payload。建议先定义并测试门面的输出槽所有权、TLS 完成信号、错误映射、payload 归属和故障作用域。若把进程静态熔断直接用于可独立关闭或替换的会话，一次故障可能挡住其它会话或后续重建。 [ports.rs:100](../../packages/libos/src/pal/ports.rs#L100) · [ports.rs:165](../../packages/libos/src/pal/ports.rs#L165) · [native.rs:17](../../packages/libos/src/pal/native.rs#L17) · [thread_facade.rs:146](../../packages/libos/src/thread_facade.rs#L146) · [world.rs:3289](../../packages/engine/src/runtime/world.rs#L3289) · [world.rs:3460](../../packages/engine/src/runtime/world.rs#L3460) · [architecture.md:52](../../docs/architecture.md#L52)

4. **骨架与 Native 实现 · 收窄写权限并定义异常边界。** `fault_word()` 返回的 `&AtomicU32` 允许调用者在安全 Rust 中直接置位，导致 `poll` 读到默认字段，或清零导致漏报。接线前建议限制置位权限，暴露等待和只读观测能力，并明确 `report` 输入的 `cascade` 不参与写入。另有说明冲突：`ports.rs` 宣称错误一律结构化，实施简报要求异常 futex errno 显式 panic。建议在契约中区分可恢复错误、平台/程序不变量失败和进程级异常。 [ports.rs:3](../../packages/libos/src/pal/ports.rs#L3) · [ports.rs:180](../../packages/libos/src/pal/ports.rs#L180) · [native.rs:89](../../packages/libos/src/pal/native.rs#L89) · [native.rs:297](../../packages/libos/src/pal/native.rs#L297) · [实施简报](codex-brief-step1-native-pal-20261123.md#2-实现要求)

### 可接受

- **骨架 · WASM 占位和分阶段接线。** `wasm_pool.rs` 与备份逐字节一致。真正调用仍会触发占位，它按简报留待 Step 0a，现有生产路径仍用此前门面。预期后续以 Browser runner 验证正反路径。本次 WASM 证据限于编译。 [wasm_pool.rs:18](../../packages/libos/src/pal/wasm_pool.rs#L18) · [mod.rs:21](../../packages/libos/src/pal/mod.rs#L21)
- **Native · 首条记录发布后内存序、普通 detach 和 self join。** 在故障字只由 PAL 写入的前提下，非零观测后的根因可见性正确。普通 detach 委托 std 释放宿主线程资源。现有 self join 对当前线程比较真实的 std ID，未发现误报或漏报。保留这些行为，补边界证据即可。 [native.rs:187](../../packages/libos/src/pal/native.rs#L187) · [native.rs:275](../../packages/libos/src/pal/native.rs#L275)
- **周边 · 接入与直接依赖。** 私有 `mod pal;`、Unix 上的直接 libc 依赖与两个锁文件的依赖边符合此次任务，未发现其它顺手加入的功能。标记了许可延期的 macOS futex，候选是 `os_sync_wait_on_address` 或 `__ulock_wait`，最低系统版本和返回语义未确认。 [lib.rs:50](../../packages/libos/src/lib.rs#L50) · [Cargo.toml:19](../../packages/libos/Cargo.toml#L19) · [实施报告](codex-report-step1-native-pal-20261123.md#设计取舍)

## 独立复核门禁

| 问题 | 判断与证据 |
| --- | --- |
| 是否触及现行沪深 A 股的交易、撮合、结算或存档语义 | **否。** 核对了 `c29ec088` 上的 tracked diff 和尚未跟踪的 PAL 五文件，没有修改 engine、宿主的业务入口或存档类型。PAL 只在 LibOS 内部声明，未替换交易相位时钟、持久化或线程门面。本批没有新的交易制度需要援引交易所规则。 [lib.rs:43](../../packages/libos/src/lib.rs#L43) · [architecture.md:34](../../docs/architecture.md#L34) |
| 范围内各项是否必要 | **是。** Claude 的四个端口、静态分发、红灯用例及两端模块为骨架所需。Codex 的 Native 实现、`FaultCode::PANIC` 关联常量、双故障用例隔离和补充断言均对应请求。`mod.rs` 相对备份另有现状说明更新，属于同一范围。周边仅有模块声明及依赖边。 [备份对照](../../.tmp/review-native-pal/snapshot-diffs.log) |
| 是否存在顺手加入的功能 | **否。** 排除下述三个格式化文件后，未发现。 |
| `libc` 是否必要，有无现成替代 | **是，按实施简报指定的 Linux syscall 与 `CLOCK_MONOTONIC` 路径。** stable std 可用 `Instant` 加共享锚点实现单调相对时钟，现有 Native clock 即重导出它。Rust std 内部有 futex，但未公开接收任意 `&AtomicU32`、同时返回三种等待结局及实际唤醒数的等价 API。park/unpark、Condvar 和 mpsc 不提供这个端口合同。直接用 libc 比本地硬编码 syscall 编号和结构更小，前提是按必须项限定 ABI。根锁继续使用 0.2.186，独立 probe 继续使用 0.2.191，两份 diff 都只增加依赖边。 [clock.rs:24](../../packages/libos/src/clock.rs#L24) · [Cargo.lock:2395](../../Cargo.lock#L2395) · [consumer-probe/Cargo.lock:22](../../packages/libos/consumer-probe/Cargo.lock#L22) |
| 是否漏测不变量或存在跨层语义漂移 | **是。** 缺少真实唤醒、并发发布、跨等待熔断及生命周期边界证据。现有线程门面仍承诺原有类型、错误和输出语义，接线前须处理兼容问题。当前没有业务路径的语义漂移。 |
| 新增断言与独立进程隔离是否合理 | **是。** 数值断言和 self join 的实际句柄移交都可验证，重启进程能覆盖真实锁存且避免并行测试互相污染。发现的易碎点只涉及 runner 的选中检查与跨目标复用，见建议项。 |
| 契约测试改动是否保留原有断言 | **是。** 13 个原测试和原断言全部保留，逐处核对如下。保留断言无法填补原先弱覆盖，且新的进程委派有单独的选中风险。 [备份对照](../../.tmp/review-native-pal/snapshot-diffs.log) |

三个格式化文件的 `git diff -w` 仍有输出，因为 Git 按行比较，重排或增删尾逗号会显示差异。用当前同版本 `rustfmt --edition 2024 --emit stdout` 格式化各文件的 `c29ec088` 内容，再与工作树执行 `cmp`，三项均为 0。确认 `clock.rs`、`generic_library_quality.rs` 和 `terminology_guard.rs` 均只含 rustfmt 变化，应按简报从本批提交排除。 [git diff -w 原始结果](../../.tmp/review-native-pal/format-noise-diff-w.log) · [rustfmt 对照](../../.tmp/review-native-pal/format-and-snapshot-compare.log)

### 逐处对照测试备份

| 位置 | 对照结果 |
| --- | --- |
| [文件头及隔离函数，3、21 行](../../packages/libos/src/pal/contract_tests.rs#L3) | 文件头更新运行状态，删去预期全红与原文件直接双跑的说明。添加二进制重启、完整用例名环境标记、轮询与 5 秒终止回收。旧断言无变化。 |
| [零超时，66 行](../../packages/libos/src/pal/contract_tests.rs#L66) | 原有相等时 `TimedOut` 保留，新增不等时 `ValueMismatch`。 |
| [线程正常 join，126 行](../../packages/libos/src/pal/contract_tests.rs#L126) | 原有正常 join 和值 7 保留，新增用 channel 把句柄转交给线程自身并断言 `SelfJoin`。宜拆成独立命名用例便于定位。 |
| [线程 panic，174 行](../../packages/libos/src/pal/contract_tests.rs#L174) | 原有匹配 `Panicked` 和 ID 大于 0 保留，新增句柄 ID、数值码 1、级联为 0 和 `poll` 完整记录相同。数值 1 固定了码表值。 |
| [Fault，228 行](../../packages/libos/src/pal/contract_tests.rs#L228) | 原有非零故障字、首记录身份、级联为 1 和 `join` 成功均保留，移动到子进程执行。新增发起有效 spawn 时返回同一份 `WorldAborted` 记录。现有串行报告及唤醒断言仍有上述覆盖缺口。 |
| 其余九条原用例 | 无差异。另核实 `ports.rs` 相对备份只添加 `FaultCode::PANIC`，其它签名和不变量注释均保留。 [备份对照](../../.tmp/review-native-pal/snapshot-diffs.log) |

## Native 针对性检查

### Futex 与 Clock

- **EINTR 剩余时间正确。** 有限等待始终以同一个 `Instant` 的已耗时间重算，`saturating_sub` 防下溢，到期即退出，无累计重启预算。相对 syscall 仍会包含从计算剩余量到进内核期间的调度延迟，无超时的调用也可在持续收到信号时持续重试，这是该无期限调用的语义。可将反例设为连续中断两次并检查第三次超时递减。实测向现有 20 ms 用例注入一次约 6 ms 的 `EINTR`，PAL 下一次调用给出 13.821656 ms，最终得到 `ETIMEDOUT`。 [native.rs:61](../../packages/libos/src/pal/native.rs#L61) · [EINTR 跟踪](../../.tmp/review-native-pal/futex-eintr.strace)
- **相对时间和零超时顺序正确。** `FUTEX_WAIT_PRIVATE` 使用相对 `timespec`，无 `FUTEX_CLOCK_REALTIME` 标志。内核先比较字，值不同即 `EAGAIN`，当前零超时短路以 Acquire 比较先于 `TimedOut`，可在线性化点解释并发变化。两个零超时分支的现有用例均通过，跟踪未见 PAL 的 `FUTEX_WAIT_PRIVATE`。正常正超时路径仍由内核重新原子检查。 [native.rs:31](../../packages/libos/src/pal/native.rs#L31) · [FUTEX_WAIT 手册](https://man7.org/linux/man-pages/man2/FUTEX_WAIT.2const.html) · [零超时跟踪](../../.tmp/review-native-pal/futex-zero.strace)
- **本机 ABI 的大时长转换无整数溢出。** 秒用检查转换和 `time_t::MAX` 封顶，纳秒小于十亿，Linux 内核的时间域还会封顶。极大输入无法承诺完整的原始 `Duration`。若需统一严格的跨目标期限，建议明定可表示上限及 `InvalidDuration`，或按单调 deadline 分段等待。可用已登记等待者传极大时长后被唤醒，断言不会立即超时或 panic，另对转换边界做纯值检查。32 位 ABI 另见必须项。 [native.rs:66](../../packages/libos/src/pal/native.rs#L66) · [Linux futex 超时实现](https://github.com/torvalds/linux/blob/v7.0/kernel/futex/syscalls.c)
- **异常 errno 与 wake 数值处理正确。** 在 Linux wait 的返回约定下，成功为 0，失败为 -1 并置 errno。除三个已知 errno 外分支显式 panic 并附错误。wake 的 `libc::syscall` 返回 `c_long`，wake 上限由 `c_int` 的 1 或 `i32::MAX` 传入，内核返回实际唤醒计数。`u32::try_from` 拒绝负值及超范围结果，没有负数转大正数的风险。 [native.rs:86](../../packages/libos/src/pal/native.rs#L86) · [native.rs:107](../../packages/libos/src/pal/native.rs#L107) · [FUTEX_WAKE 手册](https://man7.org/linux/man-pages/man2/FUTEX_WAKE.2const.html)
- **普通时钟路径未发现语义问题。** Unix 通过单一 `OnceLock` 锚定 `CLOCK_MONOTONIC`，跨线程因果顺序由同一宿主时钟支持。已测最小 sleep 时长。熔断中断、Browser 新 Worker 的时钟锚以及其它目标的实跑证据另计。 [native.rs:144](../../packages/libos/src/pal/native.rs#L144) · [contract_tests.rs:105](../../packages/libos/src/pal/contract_tests.rs#L105)

### Fault

- **根因及级联计数。** CAS 只选中一个报告者，根因字段只写一次。其它报告执行饱和原子递增，不会丢并发增量或回绕。计数含义是后来报告的次数，读取时仍在途的报告不要求都已纳入。对并发报告者全部 join 后可验证根因未被覆盖、计数为报告数减 1。选中首个报告和完成发布的进展问题见必须项。 [native.rs:275](../../packages/libos/src/pal/native.rs#L275)
- **已置位的可见性成立。** 根因的两个 Relaxed store 先于故障字的 Release store，`poll` 的 Acquire load 读到该非零发布后，两个 Relaxed load 读取的是已发布且不再修改的同一条根因。按当前 PAL 唯一写者约定，先 Acquire 看到非零，同线程随后 `poll` 不会退回初始状态。发布之前故障字仍为零，因此这个窗口本身不违反“非零则有记录”。真正的问题是另一个 `report` 已结束，调用方仍看到健康。 [native.rs:281](../../packages/libos/src/pal/native.rs#L281) · [native.rs:297](../../packages/libos/src/pal/native.rs#L297)
- **第二个 panic payload 被遗忘。** `mem::forget` 会泄漏它及其持有的资源，句柄不会保管第二份 payload。对这个终止路径，避免继续析构造成第三次 panic、让原始故障可返回的取舍合理。建议明确诊断存在 payload 析构次错，说明泄漏边界，并在独立进程里用第一个 payload 的 `Drop` 调用 `panic_any`，第二个 payload 的 `Drop` 也会 panic，验证可返回原记录。接线前另按现有门面决定第一份真实 payload 的移交。 [native.rs:251](../../packages/libos/src/pal/native.rs#L251) · [thread_facade.rs:68](../../packages/libos/src/thread_facade.rs#L68)

### Thread 与 Carbon §3.4

- **线程 ID。** 从 1 起的 Relaxed `fetch_add` 原子分配，同一次进程生命周期的正常分配唯一，顺序调用严格递增。并发返回的先后不等于编号的分配顺序，宿主拒绝启动也可留下编号空洞。当前预留上半区使跨耗尽边界的现实并发不会回绕。建议将阈值检查与递增合并为一次有界原子更新，使保证可直接证明，并明确严格递增指分配次序。 [native.rs:15](../../packages/libos/src/pal/native.rs#L15) · [native.rs:241](../../packages/libos/src/pal/native.rs#L241)
- **捕获边界。** `catch_unwind` 只兜住入口 unwind，无法捕获 `panic=abort`、栈溢出、原生信号、进程级资源故障或主动退出。std TLS 析构在入口之外，析构 panic 也可能终止进程。若 `report` 自己因底层异常而 panic，外层 std 句柄拿到 payload，`RawJoin` 会 `resume_unwind`。可给 `thread_local!` 的析构植入 panic，在隔离子进程中验证进程终止边界。当前的结构化 panic 保证应限定为可 unwind 的线程入口，并区分宿主级失败。 [native.rs:202](../../packages/libos/src/pal/native.rs#L202) · [native.rs:249](../../packages/libos/src/pal/native.rs#L249) · [Rust catch_unwind 文档](https://doc.rust-lang.org/std/panic/fn.catch_unwind.html)
- **SelfJoin 与 detach。** 通过当前 std 线程 ID 与底层句柄的 std ID 比较识别自 join，规避错误使用逻辑 ID 或可复用的 OS ID。自 join 失败会消费并 drop 该句柄，测试实际经 channel 传递句柄。普通 drop 按 std 语义 detach，线程继续运行并在退出时由 OS 回收，无额外 Native PAL 资源滞留。另需注意 `is_finished()` 可以在用户入口结束后、TLS 析构尚在执行时返回 true。若上层把它当作无需阻塞的 join 依据，应定义更窄或更强的就绪合同。可让 TLS 析构在 gate 上阻塞，观察 `is_finished` 与最终 join 的分界。 [native.rs:187](../../packages/libos/src/pal/native.rs#L187) · [contract_tests.rs:135](../../packages/libos/src/pal/contract_tests.rs#L135) · [std JoinHandle 文档](https://doc.rust-lang.org/std/thread/struct.JoinHandle.html)
- **栈参数。** `Some(0)` 有已测的结构化错误。`Some(1)` 在 Linux std 按最小栈提升。当前非零超大值未按 `InvalidStackSize` 分类，具体分支和建议见必须项。 [native.rs:221](../../packages/libos/src/pal/native.rs#L221) · [contract_tests.rs:160](../../packages/libos/src/pal/contract_tests.rs#L160)

| Carbon §3.4 场景 | Native 是否对得上 |
| --- | --- |
| join 先于完成 | **部分。** std 阻塞等待，目标正常退出后返回，其线程局部析构已完成。其它线程的熔断无法中断这次等待。 |
| 完成先于 join | **部分。** 已物理退出时可立刻得到结果，线程无需等 join 才结束。实现仍调用 OS join，无直接取 `T` 或零系统调用保证。若所谓完成仅指 `is_finished()`，仍可等 TLS。 |
| detach | **是，按 Native 生命周期语义。** drop 不等待，OS 线程继续运行并自行回收。没有 Worker 池槽，PAL 目前只有 `()` 输出，未来门面还需验证 `T` 恰好析构一次。 |
| panic | **部分。** 入口的可 unwind panic 得到 `Panicked(FaultRecord)`，并走全局报告。std join 仍等物理退出，Fault 只唤醒故障字订阅者，宿主级异常不在入口捕获范围内。 |
| 自 join | **是。** 比较真实 std 线程 ID 后立即返回 `SelfJoin`，未进入 OS join。 |

对照来源为 [Carbon §3.4](/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/agy-carbon-greenfield-20261123.md#L344) 与 [NativeJoin](../../packages/libos/src/pal/native.rs#L187)。

### 骨架对上层兼容性的判断

- **是否已经增加“不改上层”的难度：是。** 现有 Native 公开重导出真实的 std `Builder` 和 `JoinHandle<T>`，还以测试固定符号/类型同一性。两端公开 Builder 的 `spawn` 保持 `io::Result`，统一的 `WorkerHandle<T>::join` 返回 `Result<T, JoinFailure>`。Carbon §3.1 的 `Builder::new(tag)` 和新增错误型也与实际签名不同。保护上层调用语义需要明确哪些旧门面保留、哪些等价接口经过适配，第三方依赖 std 真实类型时包装器无法保持类型同一性。 [thread_facade.rs:25](../../packages/libos/src/thread_facade.rs#L25) · [thread_facade.rs:155](../../packages/libos/src/thread_facade.rs#L155) · [thread_facade.rs:308](../../packages/libos/src/thread_facade.rs#L308) · [thread_facade.rs:434](../../packages/libos/src/thread_facade.rs#L434) · [Carbon §3.1](/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/agy-carbon-greenfield-20261123.md#L219)
- **能否直接对接：否。** `Result<(), RawJoinFailure>` 无法直接给调用方原来的 `T` 或真实 Native panic payload。可保留 raw 端口做完成与宿主生命周期，让 LibOS 门面通过 `Arc<Tcb<T>>` 或等价共享结果槽搬运 `T`，将 spawn 错误映射回带上下文的 `io::Error`。要定义正常发布、join 取走、detach 丢弃、spawn 失败回收及故障竞争的所有权。Native 的真实 panic payload 如仍属兼容承诺，需留给 join 路径并独立发布故障摘要。用现有返回 42、原样取回 `panic_any(42_u32)` 的用例及 `T: Drop` 计数验证。当前已有职责注释和 Carbon 的 `Stage::Output(T)` 设计，但缺少接线契约和实现。 [ports.rs:100](../../packages/libos/src/pal/ports.rs#L100) · [ports.rs:165](../../packages/libos/src/pal/ports.rs#L165) · [thread_facade.rs:454](../../packages/libos/src/thread_facade.rs#L454) · [Carbon §3.2](/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/agy-carbon-greenfield-20261123.md#L266)

## 独立执行记录

| 命令 | 本次结果与原始日志 |
| --- | --- |
| `timeout 120 cargo test -p libos --lib pal::` | 13/13，退出码 0，命令 0.480 秒。外加普通测试的 10 秒总上限。 [原始日志](../../.tmp/review-native-pal/pal.log) |
| `cargo test -p libos` | 86 个单测、24 个集成用例全部通过，退出码 0，命令 0.449 秒。两个自启动隔离用例不重复计数。 [原始日志](../../.tmp/review-native-pal/libos-full.log) |
| `cargo clippy -p libos --all-targets` | 退出码 0，0.347 秒。`src/pal/` 零警告，PAL 外共 5 条警告。 [原始日志](../../.tmp/review-native-pal/clippy.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 3/3，退出码 0，0.781 秒。 [原始日志](../../.tmp/review-native-pal/platform-boundary.log) |
| 从 `apps/web-wasm` 执行 `RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/review-wasm-target cargo check -p libos --target wasm32-unknown-unknown` | 退出码 0，17.155 秒。有 manifest、atomics 及 PAL 外源码告警。 [原始日志](../../.tmp/review-native-pal/wasm-check.log) |
| 将本次 Cargo 产出的同一 libtest 二进制直接运行 `pal:: --test-threads=16` 200 次 | 200 轮通过、0 失败、0 缺失，总计 2.518 秒，单轮最慢 0.031 秒。各轮均检查退出码与 13 条通过，4 路并行以覆盖调度变化并省去重复 Cargo 包锁。 [汇总与二进制校验值](../../.tmp/review-native-pal/stress-summary.log) · [第 001 轮](../../.tmp/review-native-pal/stress/001.log) · [第 200 轮](../../.tmp/review-native-pal/stress/200.log) |

Native 主机为 Linux x86_64、128 个逻辑 CPU，Rust 1.96.1。Cargo 构建 8 jobs，libtest 并发 16，WASM 使用独立 target。全量和编译命令用进程外 deadline，执行 299 秒并预留 1 秒强制终止时间。压力批次经仓库 supervisor 限制在共享 300 秒内，单轮限制 10 秒。WASM 构建耗用约 24.9 CPU 秒，压力批次约 14.1 CPU 秒。日志与临时目录均在当前 worktree 的 `.tmp/` 下。 [环境与原始文件校验值](../../.tmp/review-native-pal/environment.log) · [源码与依赖复核后的校验值](../../.tmp/review-native-pal/integrity-after.log)

补充实验使用现有用例和独立 `strace` 运行。压力循环验证的是现有断言与重复执行稳定性，必须项中的并发暂停点、TLS 析构边界、异常栈参数、非本机 ABI 均为源码反例或待实现的回归用例，未计入实测结果。 [EINTR 与零超时原始日志](../../.tmp/review-native-pal/futex-independent.log) · [唤醒覆盖原始日志](../../.tmp/review-native-pal/wake-coverage.log)

## 可否合并

**修完必须项后可以。** 合并前应由实施者修复熔断中断与发布语义，限定未完成或 ABI 未验证目标的测试和实现范围，明确并校验非法栈请求。修复后重新跑定向、全量及所支持目标的检查，并独立复核修订 diff。排除三份已核实的格式化噪声。
