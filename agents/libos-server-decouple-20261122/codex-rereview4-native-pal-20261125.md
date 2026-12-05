# Native PAL 第四次独立复核（2026-11-25）

## 结论

**当前有一项合并阻塞。** 退出标记定序已修好。双通知失败与 POSIX key 登记失败仍会被继承的 stderr 拖住。两条路径实测在 `vmsplice(SPLICE_F_NONBLOCK)` 中超过 3 秒，释放管道锁后才以 `SIGABRT` 退出。Native 定向 44/44、LibOS 全量 141/141，压力循环 300/300 和 60/60。Clippy 的 PAL 范围零告警，固定 nightly 的 WASM 编译通过。平台守卫一次超时，随后八次原命令复验通过，已登记独立缺陷。 [原始运行与指纹](#验收与原始日志)

### 必须修

1. **从两条致命路径移除对继承 stderr 的同步依赖。** `native.rs:495–526,599–605,635–640`。管道有剩余容量时，读端仍可持有 pipe mutex，`vmsplice` 会在检查剩余空间之前等锁。双通知失败和登记失败此时均能把已入队 joiner 留挂超过 3 秒。建议在致命线程中发布已预分配的故障状态并直接 `abort`。宿主若需要故障细节，应由独立观察者记录，明确跨进程可见性。保留原八例，并加入管道锁竞争组。 [实现](../../packages/libos/src/pal/native.rs#L495) · [双通知轨迹](../../.tmp/rereview4-native-pal/trace-certified-double-wake.186345#L8) · [登记失败轨迹](../../.tmp/rereview4-native-pal/trace-certified-registration.190159#L7)

### 建议修

1. **把健康等待和熔断裁定写清。** `ports.rs:183–187` 的“否则”可被读成健康时标记尚未发布也会返回 `WorldAborted`。明确熔断后才比较退出标记，并注明健康 Native 路径仍等待物理回收。另在 `native.rs:357–375,439–454` 的进展说明登记完成槽持有者若被宿主暂停，joiner 仍需等它释放锁。 [端口](../../packages/libos/src/pal/ports.rs#L183) · [持锁暂停证据](../../.tmp/rereview4-native-pal/probe-target-between-cas-store.log)
2. **单列平台守卫的超时缺陷。** `scripts/libos-platform-boundary.test.mjs:13–36,46–65`。扫描遇上文件 I/O 尾延迟会耗尽预算，三个用例内部还各有 20 s 超时。分阶段采样启动、扫描和清理，评估减少重复遍历及有界并发，将 case 超时对齐到 10 s，保留现有断言与整树预算。 [扫描实现](../../scripts/libos-platform-boundary.test.mjs#L13) · [首轮超时](../../.tmp/rereview4-native-pal/platform-01.log) · [慢轮线程样本](../../.tmp/rereview4-native-pal/platform-02-process.log#L76)

### 可接受

- **退出标记定序与回收。** 四种分支的结果均由标记和熔断顺序决定。已发布的本地 `Panicked` 优先，仍忙的 pthread 交给 detach。每线程完成槽锁封住 CAS 到结果可见的间隔，未发现锁顺序环。 [裁定](../../packages/libos/src/pal/native.rs#L435) · [顺序实证](#1a-退出标记与熔断定序)
- **基本退场矩阵及测试增量。** 四种指定 stderr 的两类故障合计八例均在 3 秒内收到 `SIGABRT`。登记失败的 Arc 引用实测由 3 降到 2，用户入口未运行。既有 31 条测试保留，第四轮共 44 条。 [基本矩阵](../../.tmp/rereview4-native-pal/probe-summary.log) · [Arc 实证](../../.tmp/rereview4-native-pal/probe-registration-arc.log) · [用例台账](../../.tmp/rereview4-native-pal/test-baseline.log)
- **最小范围与平台披露。** 生产改动集中在私有 PAL 的生命周期与退场。沪深 A 股业务语义未见漂移。musl 排除，aarch64 GNU 仅核对 cfg，Browser PAL 仍是骨架。Carbon §3.4 保留原文。 [范围与目标](../../.tmp/rereview4-native-pal/scope-and-targets.log)

## 逐项证据

### 1. 两项必须修

#### 1(a). 退出标记与熔断定序

**是。** 独立夹具直接编译工作树的 Native 源码，不启用 `cfg(test)`。链接包装器在真实 `pthread_tryjoin_np` 前截住 joiner，实际调用后记录 `EBUSY` 或成功。两个析构 gate 依次确认目标处于 Rust ELF TLS 与 PAL key 之后的 POSIX key。恢复前用 `/proc/self/task` 验证活跃或物理退出。四组即使探测结果不同，join 结论仍只取决于标记顺序。

| 顺序 | 目标仍在后置 key 析构时恢复 | 目标物理退出后恢复 |
| --- | --- | --- |
| 标记先于熔断 | `EBUSY`，`Ok(())`，结果已交付时目标仍活跃。[原始日志](../../.tmp/rereview4-native-pal/probe-marker-live.log) | tryjoin 成功，`Ok(())`。[原始日志](../../.tmp/rereview4-native-pal/probe-marker-reaped.log) |
| 熔断先于标记 | `EBUSY`，`WorldAborted`，首因编号 202。[原始日志](../../.tmp/rereview4-native-pal/probe-fault-live.log) | tryjoin 成功，仍为相同 `WorldAborted`。[原始日志](../../.tmp/rereview4-native-pal/probe-fault-reaped.log) |

先熔断、再触发目标入口 panic，直到 payload 开始析构才恢复 joiner，仍返回该目标的 `Panicked`。全局根因保留为 202，`cascade=1`。目标尚未发布 panic 时，已经返回的 join 结果无法预知未来状态。 [本地 panic](../../.tmp/rereview4-native-pal/probe-panic.log) · [导入工作树源码的夹具](../../.tmp/rereview4-native-pal/probe.rs) · [链接包装器](../../.tmp/rereview4-native-pal/interpose.c)

**标记 CAS 到完成槽写入的裁定竞态已消除。** 目标持锁跨过 CAS 和状态写入。目标成功执行 `0→0` 后，即使首因立即发布，joiner 也必须等到标记可见才裁定。若 joiner 已观察熔断并先拿到锁，尚未落槽的目标只能在稍后取得锁，并且 CAS 必定观察已发布的首因。若 joiner 停在锁外，最终持锁时用同一个判定读取已序列化状态。另一个分支是已成功物理回收，回调已结束，标记已经写入。临时源码副本在四个位置插入 gate，实测目标持锁、CAS 前熔断返回 `WorldAborted`，CAS 后熔断返回 `Ok(())`；joiner 停在锁外或先持锁时，已先发布首因的两组均返回 `WorldAborted`。挂起引入的进展限制见问题 3。 [标记](../../packages/libos/src/pal/native.rs#L357) · [首因 CAS](../../packages/libos/src/pal/native.rs#L689) · [裁定](../../packages/libos/src/pal/native.rs#L439) · [临时插桩 diff](../../.tmp/rereview4-native-pal/instrumentation.diff) · [目标 CAS 前](../../.tmp/rereview4-native-pal/probe-target-before-cas.log) · [目标 CAS 后](../../.tmp/rereview4-native-pal/probe-target-between-cas-store.log) · [joiner 锁外](../../.tmp/rereview4-native-pal/probe-join-outside-lock.log) · [joiner 锁内](../../.tmp/rereview4-native-pal/probe-join-inside-lock.log)

#### 1(b). 双通知与 POSIX key 登记失败

**四种指定 stderr 是。整体退场保证否。** 普通管道、`/dev/full`、关闭 fd 2、无人读取的满阻塞管道合计八例均实际收到 `SIGABRT`，用时见逐例日志。独立链接夹具直接向两个生产 `FUTEX_WAKE_PRIVATE` 注入 `EIO`，对首次 PAL spawn 捕获的 key 注入 `pthread_setspecific=ENOMEM`。两类夹具都等到 joiner 实际在 `futex_waitv` 中等待才放行目标，双通知失败例的两个注入地址与向量逐一相等。两个等待者随进程退出，未观察到正常返回。登记失败时用户入口如运行会立即输出标志并退出 97，所有八例均未走该路径；另一组加计数的独立夹具证实目标回收未移交的引用，强引用计数从 3 降到 2。登记以错误返回时仍持有 `entry_state`，所以只回收该次 `Arc::into_raw` 所增加的引用。 [普通管道双 EIO](../../.tmp/rereview4-native-pal/probe-double-wake-normal.log) · [普通管道登记失败](../../.tmp/rereview4-native-pal/probe-registration-normal.log) · [八例索引](../../.tmp/rereview4-native-pal/probe-summary.log) · [Arc 验证](../../.tmp/rereview4-native-pal/probe-registration-arc.log)

stderr 管道被转发线程持锁时，两类故障都在注入后至少 3.35 秒仍存活。解除转发阻塞后，两者都以 `SIGABRT` 退出。独立 strace 分别记录 `vmsplice` 阻塞 3.350061 s 和 3.349857 s，之后才出现 `tgkill(SIGABRT)`。因此单独满足四个指定基础场景不足以关闭前轮的必须修项。 [双通知直接复现](../../.tmp/rereview4-native-pal/probe-double-wake-contended-direct-certified.log) · [登记失败直接复现](../../.tmp/rereview4-native-pal/probe-registration-contended-direct-certified.log) · [双通知 syscall](../../.tmp/rereview4-native-pal/trace-certified-double-wake.186345#L8) · [登记失败 syscall](../../.tmp/rereview4-native-pal/trace-certified-registration.190159#L7)

### 2. 致命路径的诊断机制

**否，现有复杂度未兑现“退场不依赖 stderr”。** 独立进程用真实阻塞管道作为 stderr，管道只放了 1 字节，读端通过真实的 `splice` 转向缓冲已满的 UNIX socket。内核把 `splice` 线程停在 `sock_alloc_send_pskb` 并持有 pipe mutex。双通知失败进程超过 3 秒仍活着，释放 socket 后才走到 `SIGABRT`。`native.rs:522` 的 `vmsplice(SPLICE_F_NONBLOCK)` 先调用 `pipe_lock`，然后才按标志跳过等待管道空间。该标志无法让锁获取非阻塞。管道容量空闲也可复现。直接 `libc::write` 加 `poll` 或查询空余空间仍有检查与写入之间的窗口，也无法绕过管道锁；在复制的 fd 上设 `O_NONBLOCK` 会改变原 fd 共享的 open file description，且仍无法规避锁竞争。宜让致命线程先完成结构化状态发布和 `abort`，由宿主独立观察者尽力记录诊断，或使用独立管理且明确受支持的诊断通道；避免把任意继承的 fd 2 放在退场依赖链上。现有 `FAULT_WORD` 能保留双通知失败的进程内首因，但登记失败目前未写结构化记录。进程私有字也不会自动传到父进程，设计时须说明观察者及证据如何跨越进程退出。 [助手](../../packages/libos/src/pal/native.rs#L495) · [探针](../../.tmp/rereview4-native-pal/probe-double-wake-contended-pipe.log) · [逐线程 syscall](../../.tmp/rereview4-native-pal/trace-double-wake.3984187) · [Linux splice 实现](../../.tmp/rereview4-native-pal/linux-v7.0-splice.c#L1534)

**内存和 ABI 的前提成立，非阻塞性质不成立。** `fcntl(F_DUPFD_CLOEXEC)` 固定诊断期间的 open file description，额外占一个 fd，并延长共享对象引用至退场。`F_DUPFD_CLOEXEC` 只在新 fd 上设 `FD_CLOEXEC`，`MSG_DONTWAIT` 只作用于本次 socket 调用，两者均不改变共享的 `O_NONBLOCK`。Linux v7.0 的 `vmsplice_to_pipe` 会在取锁前调用 `pipe_clear_nowait`，可能清掉同一 open file description 上的内核 `FMODE_NOWAIT`。持有同一对象的其他 fd 也能受影响，即使随后写入未成功。该副作用已核对内核源码，未单独实测调用方的异步 I/O 行为。`F_GETFL` 的 access mode 检查避免让 `vmsplice` 走 pipe→用户内存；可变指针只是写端 iovec 的 ABI 形式，实际数据为静态只读字节，内核的管道缓冲会持有页引用。传给 `send` 的指针和长度有效，两个 MSG flag 按调用生效。信号集合由 `sigemptyset` 写入、`sigaddset` 修改，`pthread_sigmask` 仅改变当前线程，可能留下 pending SIGPIPE，正常退场后由内核清理。它不改变进程的 SIGPIPE handler。`abort` 无指针前提。源注释的内存论证成立，“满管道立即返回”依赖锁可取得，须纠正。GNU Linux 目标已有 glibc 依赖。glibc 外的库实现未验证，当前 cfg 排除 musl。`vmsplice` 自 Linux 2.6.17 / glibc 2.5 提供，`F_DUPFD_CLOEXEC` 自 Linux 2.6.24 / glibc 2.9 提供；老内核或过滤器返回错误时当前尝试会退场。拦截器若会阻塞或以信号杀进程，则不在该结论内。对普通文件的独立两例均是 SIGABRT 且文件零字节；当前文本也丢失原来的 errno 与线程编号。 [助手](../../packages/libos/src/pal/native.rs#L495) · [普通文件证据](../../.tmp/rereview4-native-pal/probe-registration-regular.log) · [内核清除 FMODE_NOWAIT](../../.tmp/rereview4-native-pal/linux-v7.0-splice.c#L42) · [写端调用](../../.tmp/rereview4-native-pal/linux-v7.0-splice.c#L1544) · [vmsplice 手册](https://man7.org/linux/man-pages/man2/vmsplice.2.html) · [fcntl 手册](https://man7.org/linux/man-pages/man2/F_DUPFD.2const.html)

### 3. 完成槽锁及进展

**有竞争。未发现锁顺序死锁。当前进展模型下可接受，等待无固定墙钟上界。** 健康的目标在写结果和标记时分别取一次 per-thread mutex；健康 joiner 只在成功物理回收后读取，正常没有同一完成槽并发等待。熔断时 joiner 可以在目标写结果、提交标记时争锁；没有跨目标的共享完成槽锁。其目标侧临界区只有内存操作和 CAS，joiner 锁内取结果或读取原子根因，`pthread_tryjoin_np` 在锁外，return 销毁 guard 后才 detach，直接丢弃原始句柄也不获取完成槽。未发现执行用户代码、回收线程或等待另一个锁造成的闭环。全体目标退出时仍争用同一 `FAULT_WORD` cache line，当前未测这轮的热路径延迟分位数。 [目标写结果](../../packages/libos/src/pal/native.rs#L648) · [退出标记](../../packages/libos/src/pal/native.rs#L357) · [join 与 detach](../../packages/libos/src/pal/native.rs#L435)

当目标在完成槽中被暂停时，joiner 可无限等待宿主给目标调度机会，熔断字的唤醒不解除这次 mutex 等待。插桩验证两种阶段分别在完成槽地址阻塞 160.144 / 160.077 ms，放行后结果符合顺序；joiner 先持锁时，也确认目标等待相同地址。第四轮报告已如实登记没有固定墙钟上界。当前 PAL 私有，契约可要求故障能打断入口和较晚析构，无实时调度上界；建议把“已熔断后仍可短暂依赖目标离开完成槽”记到 Native 进展说明。若未来要求目标被单独无限期暂停时 join 也能退场，这个设计需要改变。 [持锁暂停实测](../../.tmp/rereview4-native-pal/probe-target-between-cas-store.log) · [joiner 先持锁实测](../../.tmp/rereview4-native-pal/probe-join-inside-lock.log) · [第四轮实施记录](codex-report-fix4-native-pal-20261125.md#实现与窗口)

仅把标记写入 per-thread 原子字仍会在两个原子之间留下 CAS 与结果发布的间隙。若必须提供无锁进展，可评估在共享排序状态中发布可由其他线程完成的描述符，把目标身份、结果就绪及首因定序绑定到同一线性化点，并明确描述符寿命与并发回收。当前范围内这比每线程短临界区更复杂。

### 4. 端口措辞与 Carbon §3.4

**是，核心契约与 Native 实现一致，措辞有一处建议澄清。** `RawJoin`（`ports.rs:183–188`）将先后顺序定义为目标退出标记与熔断的顺序。只有描述 Native 回收时提到 OS 线程及 detach；共享端口无需引入 POSIX key、pthread 或相同的回收机制。`RawThread`（`ports.rs:162–164`）把实际保证限定在 Rust ELF TLS，允许较晚的 POSIX key 延续。`native.rs:439–454` 在健康路径继续尝试物理回收，在熔断后才允许带着已发布结果 detach。建议把“否则”改为“若熔断先于标记，或熔断后裁定时标记尚未发布”，并注明健康路径仍会等待物理回收，免得把健康且标记待发布读成 `WorldAborted`。Carbon §3.4 的正常完成、detach、panic/trap、自 join 矩阵对共享语义仍自洽。Tcb、Worker 回池、零 syscall 属于 WASM 设计；该矩阵未规定 Native 的 pthread 回收顺序，且本轮不能据此宣布 Browser 行为已实现。 [端口](../../packages/libos/src/pal/ports.rs#L162) · [资源回收](../../packages/libos/src/pal/native.rs#L435) · [Carbon §3.4](../../../../agents/libos-server-decouple-20261122/agy-carbon-greenfield-20261123.md#L344)

### 5. 测试质量与既有断言

**是，时序夹具的停点可核对，既有断言未见弱化。** 第四轮保留 Step 1 的 13 个测试名、第三轮的 31 个测试名，新增 4 个退出顺序、1 个 key 耗尽后重试、8 个进程退场测试，共 44 条。逐段对照的既有差异是公共隔离 runner 提取、相同次数的单次唤醒注入和更严格的等待字观测。`futex_waitv` 检查两个具体地址，旧内核分支只接受指定完成字的 wait。隔离用例仍核对根因、唤醒、TLS 以及本地 panic。四个顺序场景用 ELF TLS 与较晚 POSIX key 的回执及 joiner 首次 tryjoin 钩子构造因果顺序。轮询间隔用于观察进展，未用固定 sleep 推定目标到达。`native.rs:27–82,226–233,405–408,424–427,455–458,468–471,591–598` 的生产注入及暂停点只在 `cfg(test)` 编译。 [历史用例与逐项计数](../../.tmp/rereview4-native-pal/test-baseline.log) · [顺序夹具](../../packages/libos/src/pal/contract_tests.rs#L806) · [等待字检查](../../packages/libos/src/pal/contract_tests.rs#L90)

**八条覆盖声明有边界。** 父进程检查 `SIGABRT`、3 秒预算和普通管道的诊断文本；满管道按内核容量填充，全程保留读端，关闭 fd、`/dev/full` 均真实配置。双通知用例确认两个地址并保持目标 gate，旧内核允许 5 ms 的 `FUTEX_WAIT_PRIVATE` 分支，后者不能证明无超时 waitv 时也已入队。本机独立夹具实际确认 waitv 和注入地址一致。仓库登记失败用例通过入口退出码 97 反证入口未运行，未单独安排已入队的 joiner 或核对 Arc 引用计数；补充证据见问题 1。两类测试覆盖满容量，不覆盖 pipe mutex 被其他进程长时间持有。 [退场用例](../../packages/libos/src/pal/fatal_tests.rs#L71) · [双字采样](../../packages/libos/src/pal/fatal_tests.rs#L175) · [登记失败](../../packages/libos/src/pal/fatal_tests.rs#L212)

**采样后关闭 core dump 合理，适用范围须保留。** `PR_SET_DUMPABLE=0` 在双通知用例的 `/proc` 采样之后、解除入口 gate 之前执行。这样能观察真实队列并隔离 Apport 等外部收集器。它不改变错因、`vmsplice` 或 `abort` 分支，仍能确认内核终止信号。它不证明默认 core 配置下父进程也总能在 3 秒内回收。共同的 `wait_for_child` 在 kill 后调用同步 `wait` 并 join 输出读取线程，夹具本身应继续受进程外监督。 [core 处理](../../packages/libos/src/pal/fatal_tests.rs#L170) · [隔离 runner](../../packages/libos/src/pal/contract_tests.rs#L169) · [宿主 core 配置](../../.tmp/rereview4-native-pal/environment-final.log)

### 6. 范围、大 A 语义与可用平台

**是，第四轮范围适当，未发现交易语义漂移。** 修复快照逆向应用检查通过，第四轮仅改变 `native.rs`、`ports.rs`、`contract_tests.rs` 和新增 `fatal_tests.rs`。已有 tracked diff 与修复前快照一致，其中已有 `Cargo`、`clock.rs`、测试和 `lib.rs` 的差异，本轮不归属这些文件。`lib.rs:51` 的 `mod pal` 仍私有，生产门面没有调用 PAL。没有改动沪深 A 股的交易、撮合、结算、行情或存档代码、单位与接口，领域基线仍以仓库现有 ADR 与交易规则为准。这次未涉及新的交易制度判断。`libc` 的依赖目标范围可另行收紧，它超出第四轮范围。 [范围与 cfg 实测](../../.tmp/rereview4-native-pal/scope-and-targets.log) · [私有模块](../../packages/libos/src/lib.rs#L51) · [交易规则](../../docs/trading-rules.md)

**平台描述基本诚实。** `mod.rs:38–60` 的 GNU Linux 64 位守卫排除 musl、32 位 Linux、macOS 和 Windows。aarch64 GNU 命中配置，本轮仅实测 x86_64 glibc 2.43。WASM 使用固定 nightly 编译通过，Browser PAL 各端口仍在 `wasm_pool.rs` 的 `todo!()` 阶段，未验证 Worker、TLS 或 trap。其开头的“暂不写占位代码”容易被读成没有 `todo!()`，属于原有措辞问题，本轮逐字节一致。旧 glibc 的 Rust TLS fallback 未实跑。 [守卫](../../packages/libos/src/pal/mod.rs#L38) · [WASM 骨架](../../packages/libos/src/pal/wasm_pool.rs#L1) · [WASM 构建](../../.tmp/rereview4-native-pal/wasm-check.log)

### 7. 平台守卫的 10 秒预算

**是，登记为独立的测试稳定性缺陷。超时的具体 I/O 文件未确认。** 第四轮实施的两次原命令分别在 9.703 s 和 9.702 s 以 1 退出，均在 9 s 执行预算附近被监督器结束，未得到平台断言的结果。实施开始时 1 分钟 load 为 106.04，两个失败当刻的 load 未采样。两个失败结束时全机 I/O PSI `full avg10` 分别为 8.95% 和 25.23%。复核首轮也预算耗尽。Node 测试层记录 8.905 s，外部采样记录 37.557 s，首个进程树快照已在 28.150 s。原采样器合计了进程启动与采样等待，缺少逐阶段时间，无法把这段差值独归到 Node、`Popen` 或采样。该轮 I/O PSI `full avg10` 从 28.73% 到 21.53%，主线程经常处于 `ep_poll`。 [实施两次结果](../../.tmp/fix4-native-pal/platform-boundary.log) · [第二次](../../.tmp/fix4-native-pal/platform-boundary-repeat.log) · [复核超时](../../.tmp/rereview4-native-pal/platform-01.log) · [首次进程采样](../../.tmp/rereview4-native-pal/platform-01-process.log)

复核后续八次使用同一命令，均通过三项断言。八次墙钟最小值、中位数、最大值为 0.754、0.902、4.874 s，进程树采样的累计 CPU 下限为 0.480–0.880 核秒，宿主 CPU 忙碌率为 15.75–17.32%，`iowait` 为 2.66–4.65%。4.874 s 的慢样本里，消费方扫描占 4.175 s。同一 libuv worker 在 0.644–4.498 s 间的 19 个样本均为 `D/folio_wait_bit_common`，线程 CPU 计数没有增加。该样本 I/O PSI `full avg10` 为 17.24–18.33%，CPU PSI `some avg10` 为 0.21–0.35%。更快样本也经历了相近的全机 I/O PSI，因此单凭 PSI 无法预测哪一轮会超时。带 strace 的 2.560 s 成功对照里，观测到最慢的目标路径文件 syscall 为 1.057 ms，慢轮等待的具体文件未确认。 [八轮耗时与 CPU](../../.tmp/rereview4-native-pal/platform-batch.log) · [慢轮逐线程采样](../../.tmp/rereview4-native-pal/platform-02-process.log#L76) · [成功 strace](../../.tmp/rereview4-native-pal/platform-trace-strace.185469#L364)

`libos-platform-boundary.test.mjs:13–36,46–52` 串行遍历目录、逐个读取 Rust 文件，消费者扫描样本对文件 I/O 尾延迟敏感。`run-with-deadline.mjs:245,297–298` 预留 1 s 清理时间，测试实际有 9 s 执行预算。三个 `it` 自带的 20 s 超时也与仓库单 case 10 s 规则不一致。建议单独处理，先量化启动、扫描、清理耗时，再评估减少重复遍历及有界并发，保留扫描覆盖和 10 s 硬上限。平台守卫复核通过与其超时缺陷均应登记。 [遍历及断言](../../scripts/libos-platform-boundary.test.mjs#L13) · [预算实现](../../scripts/run-with-deadline.mjs#L245)

## 验收与原始日志

复用本次复核前两段会话留下的已完成运行和独立夹具。接续时与收尾时均校验 PAL 六个文件的 SHA-256、tracked diff 及第四轮补丁逆向应用。定向重建后二进制的 SHA-256 与压力运行记录一致，逐轮检查每个日志均有完整的 44 条通过和退出 0。WASM target 放在本轮获准的证据目录内，避免向该目录之外写入。宿主为共享的 128 逻辑 CPU、x86_64 GNU Linux、glibc 2.43。 [起始环境](../../.tmp/rereview4-native-pal/environment-start.log) · [接续校验](../../.tmp/rereview4-native-pal/environment-resumed.log) · [最终校验](../../.tmp/rereview4-native-pal/environment-final.log)

| 运行项 | 结果 |
| --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16` | 缓存复跑 44/44，墙钟 0.966 s。清理隔离 target 中的 LibOS 缓存并重建后 44/44，墙钟 6.380 s，额外用 `--show-output` 保存八条退场时序。首次冷构建在 `tikv-jemalloc-sys` 的宿主 I/O 等待期间超时，退出 124，外部墙钟 134.081 s，当次未进入测试。 [原命令复跑](../../.tmp/rereview4-native-pal/pal-targeted-repeat.log) · [重建与实跑](../../.tmp/rereview4-native-pal/pal-rebuilt.log) · [首跑进程树](../../.tmp/rereview4-native-pal/pal-targeted-process.log) |
| `cargo test -j 16 -p libos` | 长验收在共享 300000 ms deadline 下退出 0。重建后 141/141，其中 117 单测和 24 集成测试，墙钟 1.634 s。记录并发为 Cargo 16 jobs、libtest 16 线程。 [全量输出](../../.tmp/rereview4-native-pal/libos-full-rebuilt.log) · [外部监督](../../.tmp/rereview4-native-pal/libos-full-rebuilt-process.log) · [deadline 配置](../../.tmp/rereview4-native-pal/run-full.mjs) |
| `cargo clippy -j 16 -p libos --all-targets` | 退出 0，墙钟 1.791 s。PAL 零告警。PAL 之外有 5 条告警，位于既有的通用库质量测试、构造清理测试及 WASM tombstone。 [Clippy 输出](../../.tmp/rereview4-native-pal/clippy-rebuilt.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 首次预算耗尽。随后八次原命令及一次 strace 对照均通过三条断言。耗时、CPU、PSI 及未确认的文件级归因见问题 7。 [首跑](../../.tmp/rereview4-native-pal/platform-01.log) · [八次复验](../../.tmp/rereview4-native-pal/platform-batch.log) · [带追踪对照](../../.tmp/rereview4-native-pal/platform-trace.log) |
| 在 `apps/web-wasm` 以 `nightly-2026-09-05` 执行 `cargo check -p libos --target wasm32-unknown-unknown` | 退出 0，墙钟 143.414 s，含已有的 manifest、目标特性和 dead-code 告警。原始进程树记录并行 rustc 工作。检查覆盖 WASM 编译。Browser Worker 运行未验证。 [WASM 输出](../../.tmp/rereview4-native-pal/wasm-check.log) · [编译进程树](../../.tmp/rereview4-native-pal/wasm-check-process.log) |
| PAL 压力循环 | `--test-threads=16` 为 300/300，`--test-threads=64` 为 60/60。按两轮并行运行，限制在 24 个逻辑 CPU，单轮 8 s 执行及最多 1 s 清理。批次墙钟 13.114 s，两档单轮最慢为 0.049 s 和 0.097 s，无本轮失败或超时。第三次复核的两轮超时留在原记录中，原因未确认。 [批次输出](../../.tmp/rereview4-native-pal/stress-batch.log) · [进程采样](../../.tmp/rereview4-native-pal/stress-process.log) · [16 线程逐轮](../../.tmp/rereview4-native-pal/stress-16/) · [64 线程逐轮](../../.tmp/rereview4-native-pal/stress-64/) |

## 可否合并

**修完必须项后可以。** 当前两条致命路径都能被继承的 stderr 拖过 3 秒，必须移除这条同步依赖并复核。修复后，用原有八例和已验证的管道锁竞争组复验 `SIGABRT`，继续核对已入队的 joiner 随进程退出、登记失败未执行用户入口且正确释放 Arc。退出标记的四种顺序和后到本地 `Panicked` 已通过。平台守卫超时登记为独立的测试稳定性缺陷。 [双通知证据](../../.tmp/rereview4-native-pal/trace-certified-double-wake.186345#L8) · [登记失败证据](../../.tmp/rereview4-native-pal/trace-certified-registration.190159#L7)
