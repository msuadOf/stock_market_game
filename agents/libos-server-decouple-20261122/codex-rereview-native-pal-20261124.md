# Native PAL 第二次独立复核（2026-11-24）

## 结论

**修完必须项后可以合并。当前有三项阻塞。** 上轮的并发 `report` 发布窗口、目标测试隔离、栈大小和 futex 时间 ABI 已按边界修复。`sleep` 和入口仍在运行时的 `join` 能被熔断打断，宿主退出边界仍有问题。Linux x86_64 常规定向 22/22、LibOS 全量 119/119，360 轮压力测试无失败。受控复现另外发现 musl 回收阻塞、`join` 丢失故障优先级、完成通知 panic 被报告为成功。PAL 仍为私有骨架，本批未触及沪深 A 股交易、撮合、结算或存档语义。

## 必须修

1. **明确 Native 支持的 libc，并保证回收不会阻塞熔断。** 当前 64 位 Linux 条件也启用 musl。目标已走到 `SYS_exit` 但尚未退出时，musl 1.2.5 的 `pthread_tryjoin_np` 阻塞 699 ms，同条件 glibc 2.43 在 0 ms 返回 `EBUSY`。系统 musl 的 `pthread_detach` 在特定退出竞态也走 join。最小修法是把后端与测试限定到可证实的 ABI 和非阻塞回收实现，显式标明其它 Linux 后端未实现。若本批仍要支持 musl，需要实现并实测可中断的回收和非阻塞 detach。 [后端条件](../../packages/libos/src/pal/mod.rs#L51) · [tryjoin](../../packages/libos/src/pal/native.rs#L365) · [detach](../../packages/libos/src/pal/native.rs#L412) · [musl 探针日志](../../.tmp/rereview-native-pal/tryjoin-musl.log)
2. **定义并实现 `join` 的终态优先级。** TLS gate 未释放时先熔断，再让目标退出并恢复被暂停的 joiner，当前会返回 `Ok(())`，与端口按熔断时宿主状态决定的承诺不符。另一个已报告自己 panic 的目标，如果仍在析构 payload，会被同一实现归为其它线程的 `WorldAborted`，丢失 Carbon §3.4 约定的本地 panic。应给本地终态及全局取消明确的发布和观察顺序，保留已退出目标结果与已知本地异常。若只能保证观测顺序，须同步批准并修改端口与 Carbon 语义，补齐两种先后顺序及后到 panic 的有界测试。 [端口约定](../../packages/libos/src/pal/ports.rs#L181) · [本地异常判定](../../packages/libos/src/pal/native.rs#L293) · [结果优先路径](../../packages/libos/src/pal/native.rs#L355) · [TLS 竞态日志](../../.tmp/rereview-native-pal/repro-abort_before_target_exit_during_join.log) · [后到 panic 日志](../../.tmp/rereview-native-pal/repro-second_panicking_thread_loses_its_local_panic.log)
3. **完成通知发生 panic 时禁止报告成功。** 受控注入目标线程的 `FUTEX_WAKE_PRIVATE=EIO` 后有明确 panic 日志，但在目标退出后 `join` 返回 `Ok(())`，`poll=None`。结果槽先发布成功，唤醒在 `catch_unwind` 外，转移 pthread 时丢弃了 std 结果。应统一完成结果与通知失败的错误边界，保留真实线程结果，或把不能恢复的通知故障明确升级到进程级失败。已有等待者也必须有明确退出路径。 [完成发布](../../packages/libos/src/pal/native.rs#L487) · [句柄转移](../../packages/libos/src/pal/native.rs#L365) · [对照](../../.tmp/rereview-native-pal/repro-completion-standalone-control.log) · [故障注入](../../.tmp/rereview-native-pal/repro-completion-standalone-injected.log)

## 建议修

1. **把 procfs 探测失败带入明确的收尾路径。** 屏蔽 procfs 时已复现唤醒、进展与 Fault 失败。权限错误可在主线程放行 gate 之前直接 panic。先做能力探测，保留失败 errno，并用统一收尾完成放行、回收和报告。隔离 runner 可用独立完成回执，或并行读取管道，避免超量输出在 `try_wait` 阶段造成假超时。 [探测](../../packages/libos/src/pal/contract_tests.rs#L37) · [隔离 runner](../../packages/libos/src/pal/contract_tests.rs#L91) · [进展测试](../../packages/libos/src/pal/contract_tests.rs#L319)
2. **按实际需要保留根因表示与等待机制。** 当前根因槽覆盖整个 `u16` 码域，占 512 KiB 静态空间。若码表只需要少量枚举值，可用小型固定槽保留一次发布。接线前应确定屏障与熔断如何共用通知机制，并实测 waitv 回退和 TLS 收尾的轮询成本。 [根因槽](../../packages/libos/src/pal/native.rs#L18) · [waitv](../../packages/libos/src/pal/native.rs#L119) · [TLS 轮询](../../packages/libos/src/pal/native.rs#L375)
3. **准确描述观测与拒绝来源。** `is_finished` 可以在 TLS 完成前返回，调用方若把它作为不再等待的保证会误判。最高可按页对齐的栈请求也由 PAL 直接拒绝，当前却标为 `HostRefused`。明确文档中的入口完成和宿主退出之分，并使栈诊断反映实际拒绝来源。 [`is_finished`](../../packages/libos/src/pal/native.rs#L322) · [栈校验](../../packages/libos/src/pal/native.rs#L423)

## 可接受

- **首因选择与发布。** 后到者在首次报告方仍暂停时可读取完整根因、拒绝 spawn、唤醒已入队的等待者，最终级联计数准确。熔断字的写权限留在 PAL。保留这些用例作为回归边界。 [实现](../../packages/libos/src/pal/native.rs#L528) · [并发反例运行](../../.tmp/rereview-native-pal/repro-later_reporters_return_and_notify_while_first_is_paused.log)
- **正常路径和分阶段交付。** x86_64 glibc 的正常 join、TLS 析构、self join、单字 sleep 熔断、栈边界与既有断言保留有证据。aarch64 原生、其余 Native 目标与 Browser 行为按阶段登记。 [阈值与目标](../../packages/libos/src/pal/mod.rs#L21) · [测试日志](../../.tmp/rereview-native-pal/pal-targeted.log)

## 必答问题与证据

### 1. 上一轮五项必须修

**五项都修好：否。**

| 上轮问题 | 是否修好 | 独立证据 |
| --- | --- | --- |
| 1. 熔断打断长期 `sleep` / `join` | **否，基本路径已修。** | 独立夹具先确认 joiner 和 sleeper 进入 syscall，目标 gate 未释放。两者都在同一 1 s 预算内返回同一个 `WorldAborted`，正常 waitv 约 145 µs，注入 `ENOSYS`、`EPERM` 的回退约 4.8 ms。目标放行后退出。TLS 阶段另有可复现顺序错误：joiner 进入 `try_join` 前暂停，目标仍卡在 TLS，报告故障，放行并确认退出，恢复 joiner 会返回 `Ok(())`。此外，后到目标已报告本地 panic、payload 析构尚未完成时，`join` 只返回其它线程的 `WorldAborted`。musl 的回收也能阻塞，见问题 3。 [双等待夹具](../../.tmp/rereview-native-pal/repro.rs#L64) · [正常运行](../../.tmp/rereview-native-pal/repro-abort_two_real_waiters.log) · [ENOSYS](../../.tmp/rereview-native-pal/repro-fallback-ENOSYS.log) · [EPERM](../../.tmp/rereview-native-pal/repro-fallback-EPERM.log) · [TLS 顺序反例](../../.tmp/rereview-native-pal/repro-abort_before_target_exit_during_join.log) · [后到 panic](../../.tmp/rereview-native-pal/repro-second_panicking_thread_loses_its_local_panic.log) |
| 2. 并发 `report` 发布窗口 | **是。** | 独立夹具把第一个报告方停在 CAS 后、wake 前，六个后到者并发 report，每个同线程 poll 并发起有效 spawn，均看到相同首因，spawn 全部被拒。第一个报告方仍暂停时，已入队的无超时订阅者被实际唤醒。最终 `cascade=6`。单个 Release CAS 已同时选择并发布根因。 [并发夹具](../../.tmp/rereview-native-pal/repro.rs#L113) · [运行日志](../../.tmp/rereview-native-pal/repro-later_reporters_return_and_notify_while_first_is_paused.log) · [发布](../../packages/libos/src/pal/native.rs#L528) |
| 3. 未实现目标跑契约测试 | **是，按 OS 与字宽。** | `mod.rs` 要求 `test`、Linux、64 位，排除 macOS、Windows、i686 和 WASM。x86_64 GNU 与 aarch64 GNU 符合门槛。x86_64 musl 同样被选中，它的语义支持见问题 3。 [编译门槛](../../packages/libos/src/pal/mod.rs#L50) · [目标 cfg](../../.tmp/rereview-native-pal/target-cfg.log) |
| 4. 栈可表示性与错误分类 | **是，核实 x86_64 GNU。** | 独立用例覆盖 0、1、`usize::MAX`、`MAX-page+2` 和最高可对齐的 `MAX-page+1`。前述三个非法值返回 `InvalidStackSize`，1 成功 join，最后一个值由 PAL 主动映射为 `HostRefused(InvalidInput)`，防止锁定版 std 中 `size + page_size - 1` 的中间溢出。当前没有调用宿主来拒绝最后一个值，诊断宜明确实际拒绝层。 [栈校验](../../packages/libos/src/pal/native.rs#L423) · [独立边界日志](../../.tmp/rereview-native-pal/repro-stack_size_boundaries.log) |
| 5. Linux futex time32/time64 ABI | **是，按已要求的边界修复。** | 64 位 Linux 使用 `SYS_futex` 与编译期断言过的 16 字节 `timespec`，纳秒字段偏移 8，32 位显式进入未实现路径。x86_64 GNU 实测，aarch64 GNU 只有实施批的交叉编译。这个修复解决了前轮的时间结构问题，不能据此推出 libc 线程退出契约也已验证。 [ABI guard](../../packages/libos/src/pal/native.rs#L81) · [未实现分支](../../packages/libos/src/pal/native.rs#L213) · [交叉编译](../../.tmp/fix-native-pal/aarch64-check.log) |

### 2. 复杂度与 `unsafe`

**新增复杂度全都必要：否。指针、布局及独占回收前提有可核查的依据：是，限已核实目标。当前全部 libc 上的行为前提成立：否。**

| 新机制 | 必要性、边界与较小做法 |
| --- | --- |
| `futex_waitv` | 若要求同时等两个独立谓词且健康路径无限期睡眠，这是直接的 Linux 方案。端口只要求可中断，未要求该 syscall。单一事件字也能做到无轮询，但需要通知方共用同一协议。单字有限等待可减少实现规模，代价是常态唤醒和取消延迟，采用前需明确并测量预算。 |
| `ENOSYS` / `EPERM` 回退 | 在继续支持旧内核和拒绝 waitv 的过滤器这一前提下有必要。当前等待入口完成字、每 5 ms 复查故障。在两种注入下都能中断。健康的长 join 也会周期性重试 waitv 和普通 futex。可选方案是声明明确的最低内核/运行条件，或统一使用可跨两端测量的单字等待协议。未证实真实老内核的产品行为。 |
| `pthread_tryjoin_np`、1 ms TLS 轮询和回收包装 | 仅观察入口完成不足以保证 TLS，未加限制的 std join 又可能阻塞。glibc 的所有权和非阻塞尝试成立，但轮询仍引入系统调用和竞态，musl 的尝试和 detach 均可能进入阻塞 join。最小回退是缩小已验证后端范围。若需要可移植回收，可由有明确生命周期的回收方调用 std join，再发布真实宿主退出；需要计入资源消耗，并处理熔断后仍在执行的线程，不能把责任留给无界单线程队列。 |
| 512 KiB 静态根因槽 | 保证完整根因一次发布、无动态分配，保留任意 `u16` 码和完整 `u64` ID。按码使用 65,536 个 8 字节槽，零初始化，ID 0 另编码，只有实际访问页被触碰。AcqRel 槽写入或 Acquire 读到既有候选，随后 Release 发布索引，`poll` 的 Acquire 可看到稳定槽。无专门保留全码空间的契约时，最小改法是收敛为明确的有限码表，每类预留槽。若冻结完整码/ID 域，缩表必须显式定义容量用尽后的语义，不能覆盖首因。计数用饱和 RMW，可并发重试，具有无锁进展，无单个调用固定重试上界。 |
| 独立 `ExitState` 与 panic 路径 | 原始句柄移交后确实需要独立结果，`Mutex<Option<_>>` 只由入口写，回收后独占取用，它本身不是热路径锁竞争。问题在于完成唤醒位于两层 `catch_unwind` 之外、成功结果先发布。注入目标线程的完成 `FUTEX_WAKE_PRIVATE=EIO` 后确认线程已 panic 且退出，`join` 仍返回 `Ok(())`，`poll=None`。std packet 中的外层 panic 已被移交路径丢弃，已有无期限 waiter 在失败通知下也缺少进展保证。应保留 std 的真实结果，或让通知失败走可观测终态/明确进程级失败，同时证明已睡 waiter 能退场。 |

[waitv 与回退](../../packages/libos/src/pal/native.rs#L119) · [根因槽](../../packages/libos/src/pal/native.rs#L18) · [并发发布](../../packages/libos/src/pal/native.rs#L528) · [完成发布](../../packages/libos/src/pal/native.rs#L507) · [正常对照](../../.tmp/rereview-native-pal/repro-completion-standalone-control.log) · [异常探针](../../.tmp/rereview-native-pal/repro-completion-standalone.rs) · [异常日志](../../.tmp/rereview-native-pal/repro-completion-standalone-injected.log) · [syscall trace](../../.tmp/rereview-native-pal/repro-completion-standalone-injected.strace) · [musl detach 反汇编](../../.tmp/rereview-native-pal/evidence-fresh.log)

逐块核对 Native 的 `unsafe` 如下。

| 位置 | SAFETY 判断 |
| --- | --- |
| [`futex_waitv`](../../packages/libos/src/pal/native.rs#L121) | 24 字节 UAPI 项、`repr(C)`、两段活借用、4 字节对齐的原子字、零 reserved、私有 32 位 flags、空时间指针均成立。地址只在 syscall 内用。已测 x86_64，aarch64 仅编译。 |
| [`FUTEX_WAIT_PRIVATE`](../../packages/libos/src/pal/native.rs#L161) | 原子对象与相对 `timespec` 在调用中有效、对齐满足，64 位结构大小及偏移有断言。EINTR 按同一单调起点减去耗时。 |
| [`FUTEX_WAKE_PRIVATE`](../../packages/libos/src/pal/native.rs#L193) | 原子对象活借用，`limit` 为合法整数。异常 errno 触发 panic，调用者在完成发布路径出现遗漏，见上表。 |
| [`clock_gettime`](../../packages/libos/src/pal/native.rs#L230) | 可写、对齐的 `timespec`，成功后再 `assume_init`，字段转换失败显式 panic。 |
| [`pthread_tryjoin_np`](../../packages/libos/src/pal/native.rs#L397) | 公共 API 交出唯一未回收句柄，输出指针可为空，成功后清空 owner。此处内存所有权成立，musl 上无阻塞的活性假设不成立。 |
| [`pthread_detach`](../../packages/libos/src/pal/native.rs#L413) | `Option::take` 加唯一所有权保证未双重释放。musl 反汇编显示 detach 对退出竞态可调用 join，不能据此承诺非阻塞 Drop。 |
| [`sysconf(_SC_PAGESIZE)`](../../packages/libos/src/pal/native.rs#L429) | 仅查询宿主页大小，调用不接收指针，正值和 `usize` 转换均校验。测试的 `gettid` 与 `sysconf` 同样符合无指针查询前提。 |

### 3. `pthread_tryjoin_np` 与 Rust 句柄

**依赖 std 私有布局：否。Rust 1.96.1 + libc 0.2.186 在已测 x86_64 glibc 的所有权与 ABI：是。musl 有该符号：是。musl 能提供当前实现要求的非阻塞语义：否。**

- `JoinHandleExt::into_pthread_t` 是 stable Unix API，文档明确移交唯一 `pthread_t` 所有权，要求调用方执行一次 join 或 detach。此版本 std 以 `ManuallyDrop` 取出 OS 句柄，PAL 没有读 `JoinHandle` 布局、做 transmute 或二次回收。libc 0.2.186 的 GNU 和 musl 声明都使用各目标的 `pthread_t` 和 `*mut *mut c_void`。此 API 不提供 std closure 结果。 [Native 转移与回收](../../packages/libos/src/pal/native.rs#L365) · [本机 std、libc 声明与符号](../../.tmp/rereview-native-pal/abi-sources.log)
- Linux x86_64 的对照探针把目标停在 `SYS_exit` 约 700 ms。glibc 2.43 立即返回 `EBUSY`（16，0 ms），musl 1.2.5 返回 0 前阻塞 699 ms，原始 trace 显示 joiner 等待 futex。musl 的实现仅在 `DT_JOINABLE` 返回 `EBUSY`，其它状态进入无超时 join。当前 `cfg` 也选中 musl，卡在该调用时不会再检查熔断。此轮实跑是系统 libc 的 C 对照，当前 Rust worktree 的 musl 目标未安装，未执行整套 Rust/musl 验收。最小边界为明确限定已验证的 libc 后端及测试，或采用 musl 上可验证的可中断回收。 [C 探针](../../.tmp/rereview-native-pal/tryjoin-probe.c#L32) · [glibc 日志](../../.tmp/rereview-native-pal/tryjoin-glibc.log) · [musl 日志](../../.tmp/rereview-native-pal/tryjoin-musl.log) · [musl trace](../../.tmp/rereview-native-pal/tryjoin-musl.strace) · [musl 实现](../../.tmp/rereview-native-pal/musl-pthread_join.c#L33)

### 4. 接口、Carbon 与 Browser

**`SleepFailure` 与 Carbon 相容：是。`RawJoinFailure::WorldAborted` 作为全局取消分类可行：是。现有实现完整符合 §3.4：否。`wait_while_healthy` 可由 WASM 实现：是。它要求 WASM 多地址等待：否。四个端口目前独立满足屏障熔断：否。**

| Carbon §3.4 时序 | 本批判断 |
| --- | --- |
| `join` 先于完成 | 正常结果及 TLS 回收通过。Native 的入口阶段支持双地址等待，旧内核 5 ms 重查，TLS 阶段则用 1 ms 超时。可中断性受退出竞态和 musl 限制。 |
| 完成先于 `join` | 已物理退出的目标仍可取回结果。Carbon 的 WASM Tcb 快路径没有额外 syscall，Native 仍需回收 pthread。std 的 `is_finished` 只观察入口收尾，不能证明 TLS 已完成。 |
| 提前 detach | glibc 普通 drop 委托 std/pthread 回收，熔断反例确认放行后目标退出。丢弃上层 `T` 的所有权在门面接线阶段定义。 |
| 目标 panic / WASM trap | 首故障入口 panic 返回 `Panicked`，后到的目标 panic 可返回全局 `WorldAborted`，与矩阵每目标交付的语义有差距。Browser trap 路径尚未实现。 |
| self join | Native 用真实 std 线程 ID 拒绝，独立测试实跑通过。Browser 仍须验证 ID、禁阻检查及错误优先级。 |

`SleepFailure` 对应 Carbon §1.2 的禁阻与全局终止。错误携完整 `FaultRecord`，补充首因诊断。删除可写 `fault_word` 关闭了随意置位或清除的入口。`wait_while_healthy` 只等一个地址，Browser 可以在 Worker 上对共享字调用 `Atomics.wait` 或 `memory.atomic.wait32`，主线程先返回 `WaitForbidden`。`Atomics.wait` 一次只接收一个 typed array 索引，Native 的 `futex_waitv` 私有于 `native.rs`。如果上层只用现有端口在业务字和熔断字间切换，任一方向都可能遗漏通知。接线前需明确双方共同通知的协议，例如用同一个事件序列字，让完成方与故障方在发布谓词后推进序列并通知，waiter 先取序列再检查谓词，随后在该序列等值时才等待，同时定义序列回绕与作用域。另一条可测路线是 Carbon §3.4 所述的每个活跃 Tcb/屏障登记与故障广播，登记和回收也需遵守 trap 路径的约束。 [Carbon §3.4](/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/agy-carbon-greenfield-20261123.md#L344) · [端口](../../packages/libos/src/pal/ports.rs#L181) · [WASM 占位](../../packages/libos/src/pal/wasm_pool.rs#L88) · [ECMAScript Atomics.wait](https://tc39.es/ecma262/multipage/structured-data.html#sec-atomics.wait)

### 5. 测试目标、受限环境与断言

**正常环境能证明实际唤醒和进展：是，以下边界除外。受限环境可移植：否。失败一律有显式清理：否。暂停钩子只在测试编译中：是。旧断言被弱化：否。**

- `/proc/self/task/<tid>/syscall` 是 Linux 的 syscall 状态快照，受内核 `CONFIG_HAVE_ARCH_TRACEHOOK`、procfs 挂载和 ptrace 访问检查影响。观察到匹配地址、操作码仍不能代替本次内核唤醒计数，`wake_one == 1`、Fault 的实际唤醒数和 500 ms 内收到 `Woken` 补齐了证明。`is_join_waiting` 的 waitv 分支只核对两个参数项的数量，旧 futex 分支只核对操作码，TLS 用例另核对故障字地址。专用线程及 channel 限定了候选路径。 [探测器](../../packages/libos/src/pal/contract_tests.rs#L37) · [唤醒断言](../../packages/libos/src/pal/contract_tests.rs#L164) · [proc_pid_syscall(5)](https://man7.org/linux/man-pages/man5/proc_pid_syscall.5.html)
- 复用私有 PID namespace 的受限记录。procfs 有效的对照通过。屏蔽 procfs 后，`wake_one` 和进展用例在约 2 秒因未观察到 futex 失败，Fault 外层因 `current_exe` 无法读取 `/proc/self/exe` 立即失败。直接进入 Fault 子用例也在约 2 秒因无法确认等待失败。缺失时把 `ENOENT` 当瞬态，最终报告未进入等待。对 `EACCES` 等其它读取错误立即 panic。此次证据覆盖缺失 procfs；单独的 ptrace 拒绝/容器策略未复现。 [对照](../../.tmp/rereview-native-pal/proc-control.log) · [wake_one](../../.tmp/rereview-native-pal/proc-masked-futex_wake_one_releases_a_waiter.log) · [进展](../../.tmp/rereview-native-pal/proc-masked-many_blocked_threads_do_not_starve_new_spawns.log) · [Fault 外层](../../.tmp/rereview-native-pal/proc-masked-fault_first_wins_counts_cascade_and_wakes_waiters.log) · [Fault 子用例](../../.tmp/rereview-native-pal/proc-masked-fault-inner.log)
- 进展用例在缺失 procfs 的已测路径会放行并逐个 join 后报错，但 procfs 返回权限错误时，探测在到达放行前直接 panic；`wake_one` 探测失败也直接展开，线程靠等待超时或测试进程退出收尾，若随后向已丢弃的 channel 回传还可能触发次生 panic。Fault 的子进程正常情况下校验恰好一条通过，超时走 kill/wait，外部 supervisor 给整命令兜底。`host_thread_exited` 将任务路径不存在解释为退出，单独使用时也受挂载和 PID 命名空间影响。建议把探测错误带到统一收尾路径，准确区分平台前置条件与行为失败。 [清理与断言](../../packages/libos/src/pal/contract_tests.rs#L318) · [隔离 runner](../../packages/libos/src/pal/contract_tests.rs#L91)
- `AFTER_CLAIM`、设置入口、调用点及唤醒统计均有 `#[cfg(test)]`。核对 `.tmp/step1-native-pal/contract_tests.before.rs`、上一轮复核和修复 diff。原 13 条都保留，匹配值等待和实际 wake 更严格，Fault 原来的非零字断言由零超时 `ValueMismatch` 等价覆盖，根因、级联、join 和 spawn 拒绝均保留，SelfJoin 独立成例。 [测试钩子](../../packages/libos/src/pal/native.rs#L27) · [钩子调用](../../packages/libos/src/pal/native.rs#L550) · [原测试快照](../../.tmp/step1-native-pal/contract_tests.before.rs) · [快照 diff](../../.tmp/rereview-native-pal/snapshot-diffs.log)

### 6. 大 A 语义与范围

**是否触及沪深 A 股交易、撮合、结算或存档语义：否。是否夹带范围外功能：未发现。** PAL 仍为私有模块，现有 `thread_facade`、行情时钟、撮合、结算和持久化没有调用本批接口。周边只新增 `mod pal` 和两份锁文件的直接 `libc` 依赖边。三个已知 rustfmt 文件不在本批。此次没有改动交易制度，无需新增交易所规则依据。平台 scope 与实现复杂度另见问题 2、3。 [模块现状](../../packages/libos/src/pal/mod.rs#L21) · [LibOS 入口](../../packages/libos/src/lib.rs#L50) · [实施 diff](../../.tmp/fix-native-pal/implementation.diff)

### 7. 遗留项

**是否如实披露实施报告列出的目标和接线前事项：是。** aarch64 是交叉编译（含测试）、原生未实跑，源码有标注。macOS、Windows 和 32 位 Linux 未覆盖 Native PAL 行为，Browser 只有固定 nightly 的 `cargo check`，四端口占位不能视为可用。实施报告已列返回值 `T`、TLS/线程退出顺序、错误映射、原 panic payload、熔断作用域、恢复及可熔断屏障。另需把 Linux libc 支持边界和不同退出竞态的结果优先级列入接线前检查，见问题 1、3、4。 [aarch64 交叉编译](../../.tmp/fix-native-pal/aarch64-check.log) · [WASM 占位](../../packages/libos/src/pal/wasm_pool.rs#L21) · [遗留事项](codex-report-fix-native-pal-20261124.md#遗留与接线前问题)

## 运行记录

干净比对以 `c29ec0888c02f069c2eee6bcb50d7b8ee8bdc4b6` 为基准。当前工作树对实施 diff 和 PAL 完整 diff 的 `git apply --check --reverse` 均通过，普通 `git diff --check` 无输出。五个 PAL 源文件和依赖边有 SHA-256 记录。前两次中断运行留下了完整原始日志，本会话按简报复用这些已完成运行。当前 Native 测试二进制 SHA-256 与两组压力汇总相同，360 份逐轮日志也重新核对。已有的定向、全量、Clippy、平台守卫和 WASM 编译未重复执行。 [证据校验](../../.tmp/rereview-native-pal/evidence-fresh.log)

| 项目 | 结果及运行边界 |
| --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16` | 复用，22/22，测试体 0.02 s，退出 0。定向运行按普通测试 10 s 外层预算。 [原始日志](../../.tmp/rereview-native-pal/pal-targeted.log) |
| `cargo test -j 16 -p libos` | 复用，长验收共享 300 s，16 个测试线程。95 条单元测试及 24 条其它测试，共 119/119。首轮误用普通监督器传 300000 ms 被拒，后续长验收日志退出 0。 [第一次起动](../../.tmp/rereview-native-pal/full-initial-launch.log) · [全量](../../.tmp/rereview-native-pal/libos-full.log) |
| `cargo clippy -j 16 -p libos --all-targets` | 复用，退出 0，`src/pal/` 零告警。非 PAL 文件有既有告警。 [原始日志](../../.tmp/rereview-native-pal/clippy.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 复用，3/3。最初的测试输出通过，shell 随后写只读 `status` 报错，采用纠正后的退出 0 日志。 [初次](../../.tmp/rereview-native-pal/platform-boundary-initial.log) · [最终](../../.tmp/rereview-native-pal/platform-boundary.log) |
| `apps/web-wasm` 中用 `RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/rereview-wasm-target cargo check -p libos --target wasm32-unknown-unknown` | 复用，退出 0，16.70 s，存在已有告警。编译验收不执行 Browser 分支。 [原始日志](../../.tmp/rereview-native-pal/wasm-check.log) |
| `--test-threads=16` 压力测试 | 复用，300/300，失败 0，每轮核对 22 通过，两轮并发，总计 4.894 s。 [汇总](../../.tmp/rereview-native-pal/stress-16.log) · [逐轮目录](../../.tmp/rereview-native-pal/stress-16/) |
| `--test-threads=64` 超额订阅组 | 复用，60/60，失败 0，每轮核对 22 通过，两轮并发，绑 8 核，总计 0.974 s。64 是 harness 上限，PAL 套件本身只有 22 条，进展用例另按可用核数派生阻塞线程。 [汇总](../../.tmp/rereview-native-pal/stress-64.log) · [逐轮目录](../../.tmp/rereview-native-pal/stress-64/) |
| 受控时序、旧内核回退与受限 procfs | 复用先前复核会话的独立探针、原始运行及 trace，见问题 1、3、5。反例的退出 101 保留为失败证据。 [探针源码](../../.tmp/rereview-native-pal/repro.rs) |
| 目标完成通知的 `EIO` 注入 | 本会话补跑。原有追加测试未通过 `UnwindSafe` 编译。本会话在临时副本补 `AssertUnwindSafe`，第一次跟踪还命中 libtest 自身 futex 而超时。改用无 libtest 的独立程序，正常对照退出 0。注入组确认唯一命中的 futex 是目标线程的完成 wake，线程 panic 后 `join` 依旧成功，断言退出 101。构建和每次探针以 9 s 执行加 1 s 终止为上限。 [前次编译失败](../../.tmp/rereview-native-pal/repro-build.log) · [harness 干扰](../../.tmp/rereview-native-pal/repro-completion-injected.log) · [独立构建](../../.tmp/rereview-native-pal/repro-completion-standalone-build.log) · [独立对照](../../.tmp/rereview-native-pal/repro-completion-standalone-control.log) · [独立反例](../../.tmp/rereview-native-pal/repro-completion-standalone-injected.log) |

前序会话起始 load average 为 14.68 / 26.39 / 29.10，I/O pressure `some avg10=20.78`、`full avg10=19.87`，机器 128 逻辑核。当前会话开始为 17.35 / 16.54 / 15.94，I/O pressure `some avg10=66.25`、`full avg10=65.37`。本次复用压力和编译日志，新增运行仅编译小探针并并行执行注入和对照。保留前序压力批的并发与进程采样。 [前序环境](../../.tmp/rereview-native-pal/environment.log) · [当前环境](../../.tmp/rereview-native-pal/environment-fresh.log) · [前序进程采样](../../.tmp/rereview-native-pal/during-stress.log)

### 复现入口

在 worktree 根目录运行复核二进制，每条进程独立，避免共享单向熔断锁存。前两条应通过，后三条用于暴露当前失败。两条 Rust 时序反例可用本会话已编译的 `repro-fresh` 重跑，夹具从同一工作树引用 PAL 源文件。C 夹具对 glibc 和 musl 使用同一源码及 exit 暂停条件。 [夹具](../../.tmp/rereview-native-pal/repro-fresh.rs) · [Rust 构建](../../.tmp/rereview-native-pal/repro-fresh-build.log) · [C 夹具](../../.tmp/rereview-native-pal/tryjoin-probe.c)

```sh
timeout -k 1s 9s .tmp/rereview-native-pal/repro-fresh --exact abort_two_real_waiters --nocapture
timeout -k 1s 9s .tmp/rereview-native-pal/repro-fresh --exact later_reporters_return_and_notify_while_first_is_paused --nocapture
timeout -k 1s 9s .tmp/rereview-native-pal/repro-fresh --exact abort_before_target_exit_during_join --nocapture
timeout -k 1s 9s .tmp/rereview-native-pal/repro-fresh --exact second_panicking_thread_loses_its_local_panic --nocapture
timeout -k 1s 9s strace -f -e trace=futex -e inject=futex:error=EIO:when=1 \
  .tmp/rereview-native-pal/repro-completion-standalone injected
```

## 可否合并

**修完必须项后可以。** 当前不应合并。回收路径在已选中的 musl 目标可能阻塞，Native 在熔断与退出竞争时可返回错误类别甚至成功，完成通知异常可变成静默成功。修复后应在声明支持的目标重新验证三类反例，并保留首因发布、正常 TLS 回收及普通进展的验收。Browser 运行、aarch64 原生实跑及门面接线维持已登记的阶段边界。
