# Native PAL 第五次独立复核（2026-11-25）

## 结论

**不可合并。** 仅完成通知的 `FUTEX_WAKE_PRIVATE` 失败、全局熔断唤醒成功时，`eprintln!` 仍在完成槽写入之前执行。`/dev/full` 可使目标线程额外 panic 并跳过写槽。持锁 stderr 管道可使目标线程停在 `write(2, …)`，已成功 detach 的线程仍无法执行 TLS 和 POSIX key 退场。两种场景中，实测已入队的两个 joiner 均收到结构化熔断错误。 [完成通知路径](../../packages/libos/src/pal/native.rs#L626) · [/dev/full 日志](../../.tmp/rereview5-native-pal/probe-single-full-device.log) · [持锁管道补测](../../.tmp/rereview5-native-pal/probe-single-contended-final.log)

本轮复核限定于私有 PAL 的退场路径、接口注释和对应夹具。当前 PAL 尚未接入产品门面。相对第五轮接手快照，差异仅在 `native.rs`、`ports.rs` 和 `fatal_tests.rs`。已有 tracked diff 和接手快照逐字节一致。沪深 A 股交易、撮合、结算、行情和存档语义沿用现有契约。本轮没有新增交易制度。 [基线核对](../../.tmp/rereview5-native-pal/fix5-baseline-audit.log) · [第五轮 PAL diff](../../.tmp/fix5-native-pal/pal.diff) · [平台分层](../../docs/architecture.md#L36) · [PAL 接线状态](../../packages/libos/src/pal/mod.rs#L21)

## 必须修

### 1. 可恢复的完成通知错误仍依赖 stderr

- **(a) 是，结果槽会写不上。** 源码先发布 `ENTRY_RETURNED`，尝试完成字唤醒，失败时发布根因并唤醒熔断字。第 648 行在第 607–625 行的两个 `catch_unwind` 之外，且先于第 652–656 行写槽。`/dev/full` 场景记录了目标线程的 `failed printing to stderr: No space left on device (os error 28)`，随后退出回调走完且 TID 消失。此时写槽被 unwind 跳过，结论来自源码控制流。持锁管道场景在只占 1 字节、容量 65536 字节的 pipe 上采到目标停在 `anon_pipe_write`，syscall 为 `write(2, …)`。首次采样持续约 3.100 秒。补测持锁约 250 ms，排空 socket 后 `splice` 返回 1，目标完成退出回调，TID 消失，探针退出 0。锁持续被持有时，结果槽持续未写。 [Native 写槽与 panic 边界](../../packages/libos/src/pal/native.rs#L607) · [/dev/full 日志](../../.tmp/rereview5-native-pal/probe-single-full-device.log) · [首次持锁采样](../../.tmp/rereview5-native-pal/probe-single-contended.log) · [端到端补测](../../.tmp/rereview5-native-pal/probe-single-contended-final.log)
- **(b) 两个 joiner 均能退场。目标线程的回收仍受 stderr 影响。** 每个探针让目标 joiner 和另一个 PAL 线程的 joiner 先等待两组不同的完成字与同一熔断字，然后仅给目标完成字的唤醒注入一次 `EIO`。两次实际熔断唤醒都返回 2。两个 joiner 各自返回同一 `WorldAborted(FaultCode(2), thread_id=1, cascade=0)`，两个调用者的 `pthread_detach` 都返回 0。因为本目标先报告熔断，退出标记只能在熔断之后发布，`join_host` 不会取空槽。后来到达的 joiner 可观察已置位的熔断字。若目标入口已发布本地 panic，现有 `interrupted` 保留 `Panicked`。老内核的 5 ms 重查是源码结论，本轮探针使用真实 `futex_waitv`。detach 释放句柄的 join 权责，目标仍可能无限等 stderr 的 pipe mutex。该线程的 TLS 析构、POSIX key 退出标记和物理退出都可能被推迟。 [等待与裁定](../../packages/libos/src/pal/native.rs#L436) · [detach](../../packages/libos/src/pal/native.rs#L510) · [兼容旧内核的等待](../../packages/libos/src/pal/native.rs#L175) · [持锁管道日志](../../.tmp/rereview5-native-pal/probe-single-contended-final.log)
- **(c) 是，应让本分支不接触输出描述符。** 移除第 648 行的输出，继续通过 `FaultRecord` 和 `RawJoinFailure` 报告结构化错误。若确需保留原始 errno，使用一次有界的进程内发布，由不在退场路径上的读取者消费。回归应同时覆盖两种 stderr 配置，验证 join 返回、正常写槽并物理退出，以及 `/dev/full` 下没有二次 panic。把输出移到槽写入之后仍可卡住实际退场，`O_NONBLOCK` 也不能保证避开 pipe mutex。 [故障发布与结果写入](../../packages/libos/src/pal/native.rs#L629) · [持锁管道日志](../../.tmp/rereview5-native-pal/probe-single-contended-final.log)

两种实测均使用按生产配置编译的 PAL 模块。探针仅包装目标线程的 futex 广播调用与 pthread 观测点，stdout 事件为夹具输出。持锁矩阵在已有 3.100 秒采样后耗尽整命令预算。第一次单例补跑也超时，但已保留两个 join 和 detach 的实时输出。最终采用独立的 `splice` holder 进程、单次排空 socket 和较短的观察窗口，在 10 秒整命令预算内完成复验，保留前两次超时日志。 [探针源码](../../.tmp/rereview5-native-pal/probe.rs) · [链接包装器](../../.tmp/rereview5-native-pal/interpose.c) · [矩阵](../../.tmp/rereview5-native-pal/probe-matrix.log) · [单例首次补跑](../../.tmp/rereview5-native-pal/probe-single-contended-retry.log) · [最终补测脚本](../../.tmp/rereview5-native-pal/probe-single-contended-retry.py)

## 建议修

### 2. 终止路径的描述符依赖

**是，本机 glibc 2.43 的两条生产终止路径均无文件描述符写入。否，源码当前的 Linux GNU 64 位门控不足以把该结论推广到所有 glibc 版本。**

| 位置 | 核对结果 |
| --- | --- |
| [`native.rs:578–605`](../../packages/libos/src/pal/native.rs#L578) | 调用 `pthread_setspecific` 登记退出回调。登记失败时仅还回额外一份 `Arc` 引用，闭包仍持有 `entry_state`。随后调用 `report_and_wake` 和 `abort_after_fault`。用户入口尚未执行。 |
| [`native.rs:629–642`](../../packages/libos/src/pal/native.rs#L629) | 完成通知与第一次熔断唤醒都失败时直接进入 `abort_after_fault`，不会到达第 648 行的 `eprintln!`。 |
| [`native.rs:672–712`](../../packages/libos/src/pal/native.rs#L672) · [`native.rs:249–268`](../../packages/libos/src/pal/native.rs#L249) | 根因发布与计数使用原子操作。唤醒调用 `SYS_futex(FUTEX_WAKE_PRIVATE)`，错误路径获取 errno。 |
| [`native.rs:715–742`](../../packages/libos/src/pal/native.rs#L715) | 需要时补一次 futex 唤醒，经 `SYS_gettid` 取得 Linux TID，打包后写入原子记录，再调用 `libc::abort()`。仅测试编译执行第 735–740 行的观察回调。 |

本机正常信号配置下，两条路径分别在持锁管道中以 `SIGABRT` 结束。双通知失败补一次唤醒成功及持续失败的日志均存在。glibc 2.27 起 `abort()` 不冲刷 stdio，2.26 及更早版本会尝试冲刷，可能卡在描述符写入。当前门控未写明最低 glibc 版本。建议明确支持的 glibc 下限，或在确需兼容更老版本时单独验证无 stdio 的终止机制。用户安装的信号处理器行为、启用真实 core 收集后的退场耗时均未确认。本轮隔离用例在取样后关闭 core dump。 [本机 glibc 反汇编](../../.tmp/rereview5-native-pal/glibc-abort.log) · [abort(3)](https://man7.org/linux/man-pages/man3/abort.3.html#HISTORY) · [平台门控](../../packages/libos/src/pal/mod.rs#L38) · [双通知失败](../../.tmp/rereview5-native-pal/probe-double-contended.log) · [登记失败](../../.tmp/rereview5-native-pal/probe-registration-contended.log) · [持续唤醒失败](../../.tmp/rereview5-native-pal/probe-persistent-contended.log)

### 3. `FATAL_DIAGNOSTIC` 的并发发布与读法

- **是，最多保留第一条成功发布的完整记录。** 四个字段先在寄存器或栈上打包为单个 `u64`，随后用一次从 0 出发的 Release CAS 发布。失败的竞争者只读该槽并继续 abort。实际触发操作的 errno 非零，或以 `0xffff` 表示未取到 errno，因而成功记录不会重新变成 0。测试以单次 Acquire load 读整字。若进程在该路径完成 CAS 前因外部原因终止，记录可仍为零。实测覆盖两个操作各自的编码。并发双致命发布的胜出顺序未单独实测，此处依据 CAS 实现。 [静态槽](../../packages/libos/src/pal/native.rs#L27) · [原子读](../../packages/libos/src/pal/native.rs#L89) · [打包与发布](../../packages/libos/src/pal/native.rs#L725) · [字段断言](../../packages/libos/src/pal/fatal_tests.rs#L317)
- **是，读者可能误把该记录当成全局首因或第一个退出的线程。** `FAULT_WORD` 先选结构化根因，`FATAL_DIAGNOSTIC` 随后独立竞争，发布之间还可能发生唤醒重试和调度切换。建议把第 27–29 行的“首个”写成“首个成功发布该槽的致命线程”，注明其顺序与全局首因、实际发出 `SIGABRT` 的线程均可不同。解码时将 0 值识别为缺席，TID 0 识别为未知，唤醒 errno 0 表示初次成功。若重试成功，仍保留第一次唤醒的错误。对运行中进程的任意 debugger 读内存方式，原子读取前提未确认。使用停稳的进程或 core dump 时，需按目标字节序解释完整的 8 字节。当前仅确认 x86_64 探针保留了该符号。 [全局根因 CAS](../../packages/libos/src/pal/native.rs#L677) · [诊断重试与 CAS](../../packages/libos/src/pal/native.rs#L715) · [8 字节符号证据](../../.tmp/rereview5-native-pal/probe-build.log)
- **是，记录发布的安全前提成立。** 静态 `AtomicU64` 的读写均走 Rust 原子接口，无裸指针转换、未初始化内存或非原子访问。相邻的 `unsafe` 用于 Linux `SYS_gettid` 和 `libc::abort()`，两者均无用户指针参数。`gettid` 无有效结果时编码为 0。宿主旧 glibc 与 signal handler 的退场边界见第 2 项。 [安全前提与调用](../../packages/libos/src/pal/native.rs#L725)

### 4. `RawJoin::join` 注释与平台承诺

**是，与 Native 实现一致。否，物理回收没有明确写成跨平台承诺。** 健康时 Native 短等并反复尝试 `pthread_tryjoin_np`，直到物理回收后领取结果。观察到熔断后，退出标记先于熔断则交付完成槽中的结果。其余分支在裁定时保留已发布的本地 `Panicked`，否则返回带根因的 `WorldAborted`，仍忙的 pthread 由 drop 调用 detach。完成槽锁可因宿主暂停持锁者而无墙钟上界，Native 注释已披露。第 187 行把健康期物理回收显式限定于 Native。后两行紧接 Native 条件，但 POSIX key 和 libc 的修饰范围可以更清楚，建议将第 187–189 行写在同一段 Native 专属说明。WASM 的 `WasmJoin::join` 仍为骨架，跨平台运行一致性未确认。 [端口注释](../../packages/libos/src/pal/ports.rs#L178) · [退出标记锁](../../packages/libos/src/pal/native.rs#L381) · [Native 裁定与回收](../../packages/libos/src/pal/native.rs#L460) · [WASM 骨架](../../packages/libos/src/pal/wasm_pool.rs#L55)

## 可接受

### 5. 新增持锁用例与既有断言

**是，两条新增用例到达声称的停点。否，针对退场要求的既有断言没有弱化。** 夹具在 stderr pipe 放入一字节，然后填满 Unix socket 对端的发送缓冲，再从 pipe 读取并执行阻塞 `splice`。父侧保留 socket 对端且不消费，触发故障前已经观测到 splice 线程处于 `sock_alloc_send_pskb`。独立补测同时确认了 `splice` syscall、pipe 读端 fd、尚有容量的 pipe 和目标 `write(2, …)` 的 `anon_pipe_write` 停点。测试在 `futex_waitv` 核对两个等待字，取得内核的唤醒计数 1，再由父进程验证 3 秒内收到 `SIGABRT`。红灯使用同一新夹具运行旧实现，两条新例触发父进程超时。建议把用例较宽的 `sock/unix` 字符串判定与 `splice` 的 syscall、fd 校验联合使用，并保留真实 `futex_waitv` 和 procfs 的环境要求。唤醒计数证明内核命中等待者，信号到达前 joiner 是否取得用户态调度取决于宿主。 [两条新增入口](../../packages/libos/src/pal/fatal_tests.rs#L80) · [持锁夹具](../../packages/libos/src/pal/fatal_tests.rs#L184) · [等待与放行](../../packages/libos/src/pal/fatal_tests.rs#L283) · [唤醒断言](../../packages/libos/src/pal/fatal_tests.rs#L348) · [红灯](../../.tmp/fix5-native-pal/red-fatal.log) · [绿灯](../../.tmp/fix5-native-pal/green-pal.log) · [独立停点](../../.tmp/rereview5-native-pal/probe-single-contended-final.log)

44 个旧测试名全部保留，原八条 fatal 场景仍执行原有 stderr 配置、退出信号和 3 秒门限。普通 stderr 的故障位置断言从文本输出迁到进程内诊断，新断言覆盖十条场景，并验证操作、Linux TID、两个 errno 和根因。登记失败夹具仍以退出码 97 捕获用户入口意外执行。第四轮夹具曾在 joiner 返回后主动 panic，本轮保持夹具存活以等待进程收到 `SIGABRT`。这是对允许 joiner 先被唤醒并获得调度的契约的修正。两条新增例要求实际 `futex_waitv`。旧例继续允许 `FUTEX_WAIT_PRIVATE` 的短期限重查。 [测试名与基线](../../.tmp/rereview5-native-pal/fix5-baseline-audit.log) · [测试 diff](../../.tmp/fix5-native-pal/pal.diff) · [父进程断言](../../packages/libos/src/pal/fatal_tests.rs#L118) · [登记夹具](../../packages/libos/src/pal/fatal_tests.rs#L271) · [诊断字段](../../packages/libos/src/pal/fatal_tests.rs#L342)

### 6. 压力批次完整性

**是，修复报告的累计通过结果可信。** 首批退出 124，编号 1–232 有 `46 passed` 和 `exit=0` 的逐轮原始输出。233、234 的首批文件为空，两轮由单独重跑补齐，各有完整通过输出。第 235–300 轮与 64 线程的 1–60 轮有逐轮编号、通过标记及退出码。编号无缺漏或重复。首批、单独重跑、补跑及现存测试二进制记录相同的 SHA-256（`817620b8da28a4f520e3a988e43fc2c9fb02cbbbe4d58820fb536009d18a4658`）。原 233、234 两次在途运行的结果未确认，也未计入通过。 [修复报告验收](codex-report-fix5-native-pal-20261125.md#L28) · [首批](../../.tmp/fix5-native-pal/stress-batch.log) · [第 233 轮重跑](../../.tmp/fix5-native-pal/stress-gap-233.log) · [第 234 轮重跑](../../.tmp/fix5-native-pal/stress-gap-234.log) · [补跑](../../.tmp/fix5-native-pal/stress-resume.log) · [基线核对](../../.tmp/rereview5-native-pal/fix5-baseline-audit.log)

复核目录已有完整独立长批次。逐段复核了连续编号、每段的 `46 passed` 和 `exit=0`，确认 `--test-threads=16` 的 300/300 轮和 `--test-threads=64` 的 60/60 轮均在同一共享时限内结束，整批退出 0，墙钟 128.488 秒。实际使用两个并行轮次，限制在 CPU 0–23，每轮预算 9 秒，保留全部原始输出。按简报复用既有完整日志，未再次启动压力批次。 [批次概要](../../.tmp/rereview5-native-pal/stress.log) · [进程采样](../../.tmp/rereview5-native-pal/stress-process.log) · [16 线程逐轮日志](../../.tmp/rereview5-native-pal/stress-16-rounds.log) · [64 线程逐轮日志](../../.tmp/rereview5-native-pal/stress-64-rounds.log)
