# Native PAL 第三次独立复核（2026-11-25）

## 结论

**当前不应合并。** musl 排除、普通时序下的本地 `Panicked` 优先级和单次完成通知 `EIO` 已独立验证。两个必修问题仍能复现。物理退出顺序有反例，依赖 stderr 成功的进程终止路径会挂住等待者。Native 定向 31/31、LibOS 全量 128/128，Clippy 的 PAL 范围零告警，WASM 编译通过。首批压力 16 线程档有两轮超时，原样保留。同二进制完整复验失败数为 0 / 0。 [定向](../../.tmp/rereview3-native-pal/pal-targeted.log) · [全量](../../.tmp/rereview3-native-pal/libos-full.log) · [压力复验](../../.tmp/rereview3-native-pal/stress-repeat.log)

### 必须修

1. **兑现或经批准调整 `RawJoin::join` 的终态边界。** 较晚的 POSIX key 析构仍在运行时发布熔断，目标继续存活至少 230.125 ms。待物理退出再恢复 joiner，返回 `Ok(())`，与端口承诺冲突。相同时序下提前恢复 joiner 则返回 `WorldAborted`。应使用能与熔断定序的宿主退出事件落实当前承诺。如果现有公开 pthread API 无法实现，应先批准收窄为可验证的契约，明确逻辑完成、物理回收、全局取消和本地 panic 的关系，并以同一组时序复核。现有行为仅改文字仍会在两种探测时机给出不同结果。 [端口](../../packages/libos/src/pal/ports.rs#L182) · [裁定](../../packages/libos/src/pal/native.rs#L407) · [退出后恢复](../../.tmp/rereview3-native-pal/probe-window-after-exit.log) · [仍运行时恢复](../../.tmp/rereview3-native-pal/probe-window-running.log)
2. **让不可恢复的通知与 key 登记失败可靠退场。** 完成字和熔断字同时注入 `EIO`，或对 PAL 的 key 注入 `pthread_setspecific=ENOMEM`，正常 stderr 下进程退出 134。stderr 指向 `/dev/full` 时，两个场景均在 3 秒外部 deadline 后才停止。前置 `eprintln!` 的 panic 跳过 `abort()`。诊断通道失败或阻塞时也须保证退场。登记失败还须处理未被 TSD 析构接管的 Arc。替代的结构化故障路径须确保用户入口未运行、等待者收到通知且不会挂住。 [登记路径](../../packages/libos/src/pal/native.rs#L524) · [双通知失败](../../packages/libos/src/pal/native.rs#L553) · [双 EIO 日志](../../.tmp/rereview3-native-pal/probe-double-eio-full.log) · [登记失败日志](../../.tmp/rereview3-native-pal/registration-targeted-full.log)

### 建议修

1. **只缓存已成功创建的 key，并登记 fork 边界。** 临时耗尽 key 后，释放容量也无法重新 spawn。区分可恢复的宿主资源失败和成功初始化。明确多线程 fork 后的 PAL 状态仅适用直接 exec 等受支持路径。 [初始化](../../packages/libos/src/pal/native.rs#L313) · [耗尽复现](../../.tmp/rereview3-native-pal/probe-exhaustion.log)
2. **登记压力及 Node 平台守卫的门禁波动。** 保留首批压力超时和历史 Node deadline 失败，恢复时继续使用原预算。下一次超时优先保存进程状态与具体等待点。压力复验与同机第二轮/第三轮对照均未复现，具体归因仍待现场采样。 [压力逐轮](../../.tmp/rereview3-native-pal/stress-verification.log) · [Node 历史超时](../../.tmp/fix2-native-pal/platform-boundary.log) · [Node 扫描](../../scripts/libos-platform-boundary.test.mjs#L13)
3. **补齐契约回归。** 修复必修项时，将后置 POSIX key 析构、stderr 写失败、登记失败和准确的等待字检查转为常规回归用例。`libc` 直接依赖若仅供 PAL 使用，可在同一层后续收紧目标条件。 [当前等待探测](../../packages/libos/src/pal/contract_tests.rs#L90) · [当前依赖条件](../../packages/libos/Cargo.toml#L19)

### 可接受

- GNU Linux 64 位的 Native 模块守卫及测试范围，musl 的排除，aarch64 和 Browser 的证据边界均有如实标注。Native PAL 仍为私有层，无沪深 A 股交易、撮合、结算或存档语义改动。 [目标守卫](../../packages/libos/src/pal/mod.rs#L21) · [目标校验](../../.tmp/rereview3-native-pal/target-cfg.log)
- POSIX 退出标记与首因的 CAS 定序成立，常规路径新增 `unsafe` 的所有权成立。N=100、16 逻辑核的 A/B 未显示明显开销，仍需视修订后契约决定是否保留标记。 [CAS 与回调](../../packages/libos/src/pal/native.rs#L313) · [性能日志](../../.tmp/rereview3-native-pal/oversubscription.log)
- 三个暂停点与五个新隔离用例的行为一致。改用 std 句柄仍覆盖 RawFault 唤醒所需断言。单次完成通知 `EIO`、正常 TLS 回收及已发布的本地 panic 有独立证据。 [测试](../../packages/libos/src/pal/contract_tests.rs#L667) · [独立探针](../../.tmp/rereview3-native-pal/probe-summary.log)

## 必答问题与证据

### 1. 上次三项必须修是否关闭

**否。** musl 排除和单次完成通知故障已修。严格的宿主退出顺序仍有反例，异常退场也有可复现缺口。

#### 1.1 musl 排除

**是。** `native`、Native `Platform` 和 `contract_tests` 都要求 Linux、64 位、`target_env = "gnu"`，测试再要求 `test`。独立读出九个 Rust target 的 cfg，GNU x86_64/aarch64 命中，musl x86_64/aarch64、GNU x32/i686、macOS 和 Windows 均排除。排除的 Native 目标仅编译 `ports`，没有 Native 占位后端可调用。WASM 的 `todo!()` 只在 `target_family = "wasm"` 的私有骨架中保留。当前 Rust sysroot 未装 musl，结论限于 cfg 和模块引用核对。 [模块条件](../../packages/libos/src/pal/mod.rs#L31) · [目标日志](../../.tmp/rereview3-native-pal/target-cfg.log) · [已安装目标](../../.tmp/rereview3-native-pal/environment.log)

#### 1.2 join 终态优先级

**部分修复，整体否。** 调度顺序由独立线程 gate 控制，链接包装器记录每个 joiner 实际调用的 `pthread_tryjoin_np` 次数与 `EBUSY` 次数。每个场景在新进程运行，恢复 joiner 前以 Linux task 路径确认物理退出。

| 暂停点 | 熔断先于退出标记，之后目标物理退出 | 目标物理退出先于熔断 | 目标的后到本地 panic |
| --- | --- | --- | --- |
| 读到入口未完成后、检查熔断前 | `WorldAborted` | `Ok(())` | payload 仍在析构时，已暂停的 joiner 返回本地 `Panicked` |
| 第一次 `pthread_tryjoin_np` 前，实测 0 次探测 | `WorldAborted` | `Ok(())` | 目标已报告本地 panic，仍停在 Rust TLS 析构，joiner 返回本地 `Panicked` |
| 已有一次 `EBUSY` 且短等结束 | `WorldAborted` | `Ok(())` | 健康进入此暂停点要求此前观察到 `ENTRY_RETURNED`，入口 panic 必在该位之前发布。先有全局熔断则 `EBUSY` 分支直接裁定。该暂停点再发生目标入口 panic 的组合不可构造 |

已知的 `Panicked` 优先于 `WorldAborted`，并保留独立的全局首因和一次级联计数。尚未发生或尚未发布本地标记的 panic 无法由已经返回的取消结果预知。退出标记与物理退出之间仍有反例，见问题 3。 [夹具](../../.tmp/rereview3-native-pal/probe.rs) · [六组时序与 panic 日志索引](../../.tmp/rereview3-native-pal/probe-summary.log) · [入口级 panic](../../.tmp/rereview3-native-pal/probe-panic-entry.log) · [宿主级 panic](../../.tmp/rereview3-native-pal/probe-panic-first.log) · [裁定源码](../../packages/libos/src/pal/native.rs#L388)

#### 1.3 完成通知异常

**单次 `EIO` 是，双通知失败的退出保证否。** 链接包装器只在目标线程拦截 PAL 的 `FUTEX_WAKE_PRIVATE` 且唤醒上限为 `i32::MAX`，生产式 syscall 调用获取 `errno=EIO`，PAL 自带注入钩子保持关闭。物理退出后首次 join 返回 `WorldAborted(FaultCode(2))`。另一场景从内核 syscall 快照和等待向量读出已入队 joiner 的完成字，与实际注入地址相同。joiner 被熔断唤醒后也返回同一 `WorldAborted`，两个场景的 `poll` 均返回同一根因。额外注入完成字与熔断字两次失败，正常 stderr 时退出码 134。将 stderr 重定向到 `/dev/full` 后，两次注入均命中，无超时的 `futex_waitv` 等待者在外部 3 秒 deadline 结束前无法退场，退出码 124。源码中 `eprintln!` 先于 `abort()`，Rust 在 stderr 写失败时会 panic，绕过进程终止。 [单次，已退出](../../.tmp/rereview3-native-pal/probe-eio-after-exit.log) · [单次，已入队](../../.tmp/rereview3-native-pal/probe-eio-waiting.log) · [双次，正常 stderr](../../.tmp/rereview3-native-pal/probe-double-eio-normal.log) · [双次，写失败的 stderr](../../.tmp/rereview3-native-pal/probe-double-eio-full.log) · [故障分支](../../packages/libos/src/pal/native.rs#L553)

### 2. POSIX key 机制

**(a) 是，CAS 能为标记和首因定序。** 两次操作针对同一 `AtomicU32`。强 CAS 成功执行的 `0→0` 仍是 RMW，读取原子修改序中紧邻它的上一个值，并占用该序中的位置。如果首因的 `0→非零` 已在它之前，标记 CAS 必然读到非零并失败。失败分支以 Acquire 读取首因 CAS 写入的非零值，可接收其 Release 发布。标记 CAS 成功时使用 Acquire，写半边为 Relaxed，修改序本身已足够排序，也无需经熔断字发布每线程状态。回收成功后的 joiner 以 Acquire 读取目标的 `exit_order.store(Release)`，目标必须先执行该存储才能被 glibc 回收。该论证的终点是退出标记和首因，问题 3 的物理退出竞态仍在。 [标记 CAS](../../packages/libos/src/pal/native.rs#L326) · [首因 CAS](../../packages/libos/src/pal/native.rs#L613) · [回收后读取](../../packages/libos/src/pal/native.rs#L411) · [Rust Ordering](https://doc.rust-lang.org/std/sync/atomic/enum.Ordering.html) · [原子 RMW 的修改序](https://eel.is/c++draft/atomics.order)

**(b) 否，未发现破坏熔断字值语义。** 成功的标记 RMW 保持健康值 0，失败路径没有写入。首因非零只发布一次，标记不会清零、替换根因、增加级联计数或唤醒 futex。等值等待者仍按字值和显式 wake 观察故障。健康线程成批退出时会竞争同一 cache line，这是性能副作用，见 (d)。 [熔断字](../../packages/libos/src/pal/native.rs#L18) · [标记 CAS](../../packages/libos/src/pal/native.rs#L334) · [计数与 wake](../../packages/libos/src/pal/native.rs#L594)

**(c) 一进程一个 key 合理，当前失败路径否。** 本机 glibc 上限为 1024，析构再登记最多 4 轮。用尽剩余 1023 个 key 后首次 spawn 返回 `HostRefused(WouldBlock)`，释放一个 key 并验证 libc 可重新分配后，PAL 仍返回该错误。原因是 `OnceLock<Result<…>>` 永久缓存临时资源失败。进程常驻一个成功创建的 key 成本有限。建议缓存成功 key，使明确可恢复的初始化错误允许重试。Rust 的 ELF TLS 在本机先于 POSIX TSD 执行。使用 POSIX fallback 的 Rust TLS 与外部 key 同属 glibc 遍历，受索引及后续析构轮次影响，旧配置未实跑。多线程 `fork` 后子进程只有调用线程，进程静态状态继承，代码没有重置 `OnceLock`、故障字或旧 handle 的协议。POSIX 对 child 在 `exec` 前调用的接口有限制，当前只能认可正常进程生命周期及 fork 后直接 exec 的使用边界。建议注明边界。 [key 初始化](../../packages/libos/src/pal/native.rs#L313) · [耗尽探针](../../.tmp/rereview3-native-pal/probe-exhaustion.log) · [本机 ABI](../../.tmp/rereview3-native-pal/host-abi.log) · [glibc 析构顺序](../../.tmp/fix3-native-pal/sources/glibc-2.43-pthread_create.c#L459) · [POSIX fork](https://pubs.opengroup.org/onlinepubs/9799919799/functions/fork.html)

目标启动后确实要在登记失败时停止该入口。当前退场路径先 `eprintln!` 再 `abort()`，会把退场保证交给 stderr。接续会话用链接包装器捕获首次 PAL spawn 在调用线程分配的 key 0，再仅对该 key 注入 `ENOMEM`。正常 stderr 时输出线程 2、errno 12 并退出 134。stderr 指向 `/dev/full` 时，3 秒达到外部 deadline，退出 124。日志写失败会 panic，跳过 `abort()`，且入口完成字和熔断字均未发布。最早两份登记日志命中 std 所用的 key 1，保留作无效注入记录。实现如选择终止进程，至少保证诊断写失败或阻塞时仍能终止，恢复未移交给 POSIX TSD 的 Arc 所有权。如选择结构化错误，须同时保证入口未运行、故障发布与已等待 joiner 退场，保持 spawn 的非阻塞契约。 [登记代码](../../packages/libos/src/pal/native.rs#L524) · [更正后的包装器](../../.tmp/rereview3-native-pal/interpose-registration.c) · [正常 stderr](../../.tmp/rereview3-native-pal/registration-targeted-normal.log) · [写失败 stderr](../../.tmp/rereview3-native-pal/registration-targeted-full.log) · [原无效注入](../../.tmp/rereview3-native-pal/probe-registration-normal.log)

**(d) 本机样本未发现显著税，主风险外推不确定。** 每次 spawn 增加一次 Arc 引用计数增量及 `pthread_setspecific`，退出增加 TSD 回调和扫描、Arc 引用计数减量、共享 CAS 与 per-thread 标记 store。若 key 处于索引 32 及以上，glibc 对首次访问的 32 项 TSD 块可能额外分配，在线程退出时清理。固定 16 个逻辑核、100 个工作线程、每次 16 tick 且每 tick 两次 barrier 的 A/B，每臂每档 15 个样本。零预占 key 的第二轮→第三轮中位数为启动 4.005→3.619 ms、tick 批次 24.402→23.040 ms、回收 3.159→3.096 ms。预占 64 个 key 的中位数分别为 4.093→3.715 ms、23.400→23.390 ms、3.284→3.062 ms。较小中位数不能证明加速，正常档第三轮回收尾值由 4.061 ms 到 5.253 ms。此夹具覆盖启动、同步和成批退出，生产调度、其它 libc/分配器及更大规模尾延迟仍待验证。 [夹具](../../.tmp/rereview3-native-pal/oversubscription.rs) · [原始 A/B](../../.tmp/rereview3-native-pal/oversubscription.log) · [本机 pthread_setspecific 反汇编](../../.tmp/rereview3-native-pal/pthread-setspecific-abi.log#L28) · [glibc TSD 清理](../../.tmp/rereview3-native-pal/glibc-nptl_deallocate_tsd.html)

**(e) 正常路径的新增 `unsafe` 成立，失败路径的所有权论证须补全。** `pthread_key_create` 获得对齐的可写输出参数及正确的 `extern "C"` 回调。成功登记时 key 持续有效，指针由同类型 `Arc::into_raw` 产生，glibc 在调用析构前清空槽位，该回调只消费一次引用。joiner 在 pthread 成功回收后才进行 `Arc::try_unwrap`，detach 时则由活跃线程和回调保有引用。登记失败不触发该析构，目前遗漏 `Arc::from_raw` 对应的释放，并在 stderr 失败时留下无法完成的句柄。复核未发现这三处新增调用在正常支持进程中的内存不安全。测试的新增暂停点本身无 `unsafe`。 [创建及析构](../../packages/libos/src/pal/native.rs#L313) · [登记](../../packages/libos/src/pal/native.rs#L524) · [join 所有权](../../packages/libos/src/pal/native.rs#L361)

### 3. 残余窗口与 Carbon §3.4

**描述诚实，契约满足否，必须再修。** 已独立复现。先让 PAL 初始化退出 key，再分配后续 POSIX key。目标在较晚 key 的析构中向测试线程发回执并等待，joiner 停在第一次 tryjoin 前。熔断发布后，目标在该析构中继续存活 230.125 ms。放行并确认目标物理退出后恢复 joiner，结果为 `Ok(())`。在目标依然被该析构阻塞时恢复 joiner 的对照返回 `WorldAborted`。故障字 CAS 到 glibc 报告可回收的窗口还包含每线程退出标记写入、后续 key 回调、libc 收尾、内核退出及可能的调度暂停。glibc 2.43 的 `pthread_tryjoin_np` 只在内核更新 `joinstate` 后允许回收。窗口无固定上界。 [恢复时已退出](../../.tmp/rereview3-native-pal/probe-window-after-exit.log) · [恢复时仍在析构](../../.tmp/rereview3-native-pal/probe-window-running.log) · [glibc tryjoin](../../.tmp/fix3-native-pal/sources/glibc-2.43-pthread_tryjoin.c) · [Native 分支](../../packages/libos/src/pal/native.rs#L407)

`RawJoin::join` 按熔断时宿主是否已退出裁定。用 marker 替换物理退出实质改变此保证，且现实现中仍运行时的 `EBUSY` 会取消，单改文字也无法得到一致的 marker 裁定。Carbon §3.4 描述 WASM Tcb 的逻辑完成和结果交付，其五行矩阵没有定义 Native 宿主物理退出与全局熔断竞态。端口在该处给出了更明确的保证。 [RawJoin](../../packages/libos/src/pal/ports.rs#L177) · [Carbon §3.4](../../../../agents/libos-server-decouple-20261122/agy-carbon-greenfield-20261123.md#L344)

| Carbon §3.4 场景 | 复核判断 |
| --- | --- |
| join 先于完成 | 健康时正常等待并取结果，入口和宿主阶段均能响应熔断，普通退出顺序通过。窗口内恢复先后可改变结果。Native 在宿主收尾用 1 ms 等待，旧内核入口用 5 ms 重查。 |
| 完成先于 join | 已在熔断之前物理退出的目标保留真实结果。WASM 矩阵的 Tcb 零 syscall 取值与 Worker 复用是 WASM 机制。Native 仍需回收 pthread。 |
| detach 先于完成 | GNU Native 在普通 drop 由 std detach，熔断途中由唯一 raw owner detach。受控取消后目标可以完成 TLS 并退出。 |
| panic 或 WASM trap | 已发布的 Native 本地入口 panic 通过。Browser trap 与 Worker 复用仍待实现。双通知与 stderr 联合失败仍可挂住，因此全局退场未完全保证。 |
| self join | Native 以 std 线程 ID 立即返回 `SelfJoin`，定向用例通过。 |


### 4. 测试质量

**暂停点是，测试专用是，既有用例实质弱化未发现。** 四条宿主顺序用例在目标的 Rust TLS 析构停住时创建 joiner。`BEFORE_TRY_JOIN` 在第一次 libc 调用之前，取出 handle 后且该轮已采样故障字。`AFTER_HOST_WAIT` 在一次 `EBUSY` 及随后短等返回之后，由尚未释放的 TLS gate 保证首探测必然忙。入口用例的钩子位于 Acquire 读到未完成之后、熔断检查与首次等待之前。各用例先接到暂停回执再控制熔断、放行目标及确认线程消失。独立链接包装器已核对三个停点的 tryjoin 次数为 0、1（其中一次 `EBUSY`）、0。三处暂停点及钩子状态、注册函数都在 `cfg(test)` 内。五条都通过同一隔离 runner 在新进程执行。记录已有的四条时序红灯和入口红灯保存了预期失败。 [钩子定义](../../packages/libos/src/pal/native.rs#L27) · [入口钩子](../../packages/libos/src/pal/native.rs#L388) · [宿主等待钩子](../../packages/libos/src/pal/native.rs#L425) · [首次 tryjoin 钩子](../../packages/libos/src/pal/native.rs#L438) · [五条用例](../../packages/libos/src/pal/contract_tests.rs#L667) · [红灯](../../.tmp/fix3-native-pal/red-order.log) · [入口红灯](../../.tmp/fix3-native-pal/red-entry-order.log)

从 Step 1 的 13 条，经上一轮复核的 22 条、第二轮修复的 26 条到当前 31 条，测试名称无删除。第三轮对原 26 条仅更换 RawFault 唤醒夹具订阅者的句柄类型。原断言仍检验实际入队、至少唤醒一人、收到 `Woken`、物理退出、线程无 panic、熔断字非零、首因和级联，以及熔断后 spawn 拒绝。换用 std 句柄取消了该用例对 PAL join 成功的隐含要求，因为已入队订阅者在熔断时仍然存活，PAL 应取消这次 join。RawFault 的覆盖未弱化。PAL join 的取消、正常回收及 TLS 析构由专用用例分别检验。 [逐版用例核对](../../.tmp/rereview3-native-pal/test-baseline.log) · [原 13 条快照](../../.tmp/step1-native-pal/contract_tests.before.rs) · [上一轮复核](codex-rereview-native-pal-20261124.md#5-测试目标受限环境与断言) · [第三轮 diff](../../.tmp/fix3-native-pal/pal.diff) · [RawFault 断言](../../packages/libos/src/pal/contract_tests.rs#L429)

建议为修订后的契约增加 POSIX key 后置析构场景、登记失败及双通知失败时 stderr 不可写的回归。入口未完成且熔断先发生的顺序已有独立夹具，若继续保留入口阶段的独立分支，宜纳入常规隔离矩阵。`is_join_waiting` 自带测试只检查 waitv 数量或 futex 操作码，本次独立 EIO 夹具还核对了内核等待向量里的完成字地址。 [自带探测](../../packages/libos/src/pal/contract_tests.rs#L90) · [独立 EIO 日志](../../.tmp/rereview3-native-pal/probe-eio-waiting.log)

上一轮的三项建议也按当前源码核对。procfs 能力探测已前移，核心夹具先尝试放行和回收再断言，隔离进程 stdout 与 stderr 已并行读取。此次未重跑限制 procfs 的环境。根因槽仍覆盖完整 `u16` 码域，占 512 KiB，屏障共用通知机制仍待接线。诊断建议已落实，`is_finished` 明确只观察入口结束，最高可对齐但会造成 std 中间计算溢出的请求由 PAL 返回 `InvalidStackSize`。 [第二轮 diff](../../.tmp/fix2-native-pal/implementation.diff) · [隔离 runner](../../packages/libos/src/pal/contract_tests.rs#L106) · [根因槽](../../packages/libos/src/pal/native.rs#L18) · [入口观测](../../packages/libos/src/pal/ports.rs#L180) · [栈校验](../../packages/libos/src/pal/native.rs#L468)

### 5. 范围与大 A 语义

**触及交易、撮合、结算、存档语义否。第三轮夹带范围外功能未发现。目标能力的披露是。** 第三轮 diff 只修改 `native.rs` 与 `contract_tests.rs`。PAL 是私有模块，当前上层 `thread_facade`、`wait`、`clock` 均未调用它。Engine、产品宿主、存档契约与交易规则文件无 diff，因此沪深 A 股概念、单位及业务裁定没有变化，本轮无需新增交易所规则依据。整个 worktree 的 `clock.rs` 折行、两份 LibOS 通用性守卫和 Cargo 依赖边早于本次复核，已用接手快照核对。 `libc` 为必要的 ABI 依赖，但初始 Cargo 条件覆盖所有非 WASM Unix，比实现目标更宽。若只服务 PAL，建议后续对齐 GNU Linux 64 位模块条件。 [私有模块](../../packages/libos/src/lib.rs#L50) · [现状](../../packages/libos/src/pal/mod.rs#L21) · [Cargo 依赖](../../packages/libos/Cargo.toml#L19) · [第三轮 diff](../../.tmp/fix3-native-pal/pal.diff) · [范围检查](../../.tmp/rereview3-native-pal/final-fingerprint.log)

| 目标 | 实际证据 |
| --- | --- |
| Linux x86_64 GNU | Rust 1.96.1、glibc 2.43 上的构建、测试、压力运行和独立探针。 |
| Linux aarch64 GNU | 当前目标 cfg 命中。较早修复有测试交叉编译日志。第三轮无交叉编译和原生运行证据。 |
| Linux musl、32 位 Linux、macOS、Windows | 当前 Native PAL 被明确排除。现有 LibOS 公开门面是另一条路径。 |
| Browser | 固定 nightly 的 `wasm32-unknown-unknown` 编译通过。私有 `WasmPoolPal` 仍是 `todo!()` 骨架，尚无 Browser 行为验证。 |

[目标 cfg](../../.tmp/rereview3-native-pal/target-cfg.log) · [早期 aarch64 交叉编译](../../.tmp/fix-native-pal/aarch64-check.log) · [WASM 骨架](../../packages/libos/src/pal/wasm_pool.rs#L18) · [本轮 WASM 编译](../../.tmp/rereview3-native-pal/wasm-check.log)

### 6. 平台守卫的 10 秒预算

**是，登记为独立的门禁稳定性问题。** 第二轮修复同一受限命令两次耗尽 10000 ms 的整树预算。Node 输出只显示文件级 8.818 s 和 8.894 s 后被终止，无用例级归因。简报另记 L0 的约 22 秒墙钟、约 0.5 秒 CPU，当前目录未找到该次原始计时，作为历史观察使用。第三轮修复的两次墙钟 5.73 / 1.66 s。本轮独立复核两次 3/3 通过，墙钟 0.84 / 3.17 s，初始全机 I/O pressure `full avg10` 分别为 8.96 / 16.22。用例按目录逐层 `readdir`，随后逐个 `readFile`，第三轮修复日志中最慢的是扫描消费方的第一条，实测 4.724 秒。这些现象与等待文件系统相容。无历史超时进程的 syscall 或调度采样，具体归因未确认。三个用例各声明内部 `timeout: 20000`，实际 10 秒门禁由外部进程树监督器强制执行。保留 10 秒上限，建议单独测量目录遍历和读文件并保留超时证据。本次守卫源码与接手时一致。 [守卫源码](../../scripts/libos-platform-boundary.test.mjs#L13) · [历史超时一](../../.tmp/fix2-native-pal/platform-boundary-first.log) · [历史超时二](../../.tmp/fix2-native-pal/platform-boundary.log) · [L0 历史观察](codex-brief-fix3-native-pal-20261124.md) · [第三轮修复初测](../../.tmp/fix3-native-pal/platform-boundary.log) · [复核初测](../../.tmp/rereview3-native-pal/platform-boundary.log) · [复核复测](../../.tmp/rereview3-native-pal/platform-boundary-repeat.log)

## 压力超时复验

| 批次 | `--test-threads=16` | `--test-threads=64` |
| --- | --- | --- |
| 首批，同一 Native 测试二进制 | 298/300。第 290、291 轮超过执行预算，被进程组监督器杀死 | 60/60 |
| 同一二进制完整复验 | 300/300。最慢 5.523177 s | 60/60。最慢 5.523176 s |
| 第二轮和第三轮源码对照，筛出四条关联用例 | 第二轮 80/80，第三轮 80/80。最慢 0.032988 / 0.033613 s | 由上面的完整压力复验覆盖 |

**未确认源头，证据更支持共享宿主或运行器延迟。** 首批两次分别在 8.802 和 8.805 秒被杀，均只有 28 条通过行。两次未输出通过的共同用例是 15 ms 休眠和 20 ms futex 超时。两者在第三轮的相关函数与断言均未改变，独立测试进程中的这两条不会执行新增的 POSIX key 登记和退出 CAS。第 290 轮另有目标退出后注入 `EIO` 的用例未输出通过，第 291 轮则是已入队注入 `EIO` 的用例。首批无超时现场进程或 syscall 快照，因此日志无法确定各用例究竟仍在执行，还是进程及输出路径遇到调度或 I/O 延迟。保留为两次失败。 [第 290 轮](../../.tmp/rereview3-native-pal/stress-16/290.log) · [第 291 轮](../../.tmp/rereview3-native-pal/stress-16/291.log) · [逐轮核对](../../.tmp/rereview3-native-pal/stress-verification.log)

两套并行运行的进程绑定互不重叠的 CPU 0–15 与 16–31。首批两组各有一条用例体总计约 0.03 秒而进程计时约 4.8 秒的记录，结束时间相差 31 ms。复验两组第 2 轮在外部均耗时约 5.523 秒，结束时间在日志精度下相同，libtest 内部都记录 0.03 秒。首批两次失败前后的第 289、292 轮分别仅耗时 0.032、0.065 秒。接续会话使用同一 Rust 编译器和 libc 分别构建第二轮与当前源码，在同两组 CPU 上交替执行四条关联用例，每臂 80 轮均未复现。初始和复验各自处于共享负载，不能用全机 pressure 单独定位。首次两次超时未发现第三轮回归证据，根因仍需在现场采集进程状态、等待点与 I/O 调度。 [首批慢轮一](../../.tmp/rereview3-native-pal/stress-16/008.log) · [首批慢轮二](../../.tmp/rereview3-native-pal/stress-64/007.log) · [复验慢轮一](../../.tmp/rereview3-native-pal/stress-repeat-16/002.log) · [复验慢轮二](../../.tmp/rereview3-native-pal/stress-repeat-64/002.log) · [两臂构建](../../.tmp/rereview3-native-pal/stress-compare-build.log) · [对照汇总](../../.tmp/rereview3-native-pal/stress-compare.log)

## 验收与原始日志

接续前两次会话的原始运行和独立夹具。复核开始与结束比对五个 PAL 文件及 Cargo 依赖的 SHA-256，tracked diff 与接手快照逐字节相同，第三轮 PAL diff 的逆应用检查通过。压力日志指向的测试二进制指纹一致。接续会话补跑精确 key 注入和窄范围的第二轮/第三轮对照。 [首次环境](../../.tmp/rereview3-native-pal/environment.log) · [接续环境](../../.tmp/rereview3-native-pal/continuation-environment.log) · [接续结束](../../.tmp/rereview3-native-pal/continuation-end.log) · [指纹与范围](../../.tmp/rereview3-native-pal/final-fingerprint.log)

| 项目 | 结果与边界 |
| --- | --- |
| 定向 `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16` | 复用。31/31，测试体 0.02 s，整条墙钟 0.57 s，退出 0。普通用例仍按 10 秒上限管理。 [定向日志](../../.tmp/rereview3-native-pal/pal-targeted.log) |
| `cargo test -j 16 -p libos` | 复用。128/128，16 个 Cargo jobs 和 16 个测试线程，共享 300000 ms，预留 1000 ms 确认进程退场。墙钟 50.38 s，累计 CPU 148.06 s，进程树采样见同份日志。 [长验收](../../.tmp/rereview3-native-pal/libos-full.log) · [监督器入口](../../.tmp/rereview3-native-pal/full.mjs) |
| `cargo clippy -j 16 -p libos --all-targets` | 复用。退出 0，墙钟 244.07 s，PAL 零告警，其它文件五条告警。 [Clippy](../../.tmp/rereview3-native-pal/clippy.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 复用。两次 3/3，墙钟 0.84 / 3.17 s，退出均为 0。 [初测](../../.tmp/rereview3-native-pal/platform-boundary.log) · [复验](../../.tmp/rereview3-native-pal/platform-boundary-repeat.log) |
| `apps/web-wasm` 下用 `nightly-2026-09-05` 执行 `cargo check -p libos --target wasm32-unknown-unknown` | 复用。构建目录选 `../../.tmp/rereview3-native-pal/wasm-target`，限制在简报允许的证据目录。16 个 Cargo jobs，24.47 s，退出 0。存在 PAL 范围外告警。 [WASM](../../.tmp/rereview3-native-pal/wasm-check.log) |
| 压力首批及完整复验 | 复用。按两个 CPU 组并行，每组逐轮启动新进程，单个进程组上限 9 秒，共享上限 300 秒。首批失败数 2 / 0，复验 0 / 0。 [首批](../../.tmp/rereview3-native-pal/stress.log) · [复验](../../.tmp/rereview3-native-pal/stress-repeat.log) |
| 受控时序、EIO、退出窗口、TSD 耗尽及性能对照 | 复用。独立夹具通过暂停点计数、线程存活或消失、内核实际等待字和独立故障记录区分结果。反例夹具成功复现时可退出 0，产品错误结果有明确断言。 [探针源码](../../.tmp/rereview3-native-pal/probe.rs) · [探针入口](../../.tmp/rereview3-native-pal/run-probes.bash) · [探针索引](../../.tmp/rereview3-native-pal/probe-summary.log) · [性能对照](../../.tmp/rereview3-native-pal/oversubscription.log) |
| 精确登记失败及压力归因对照 | 接续补跑。登记失败正常 stderr 为 134，不可写 stderr 为 124。关联用例第二轮与当前各 80/80。 [登记注入夹具](../../.tmp/rereview3-native-pal/probe-registration.rs) · [正常 stderr](../../.tmp/rereview3-native-pal/registration-targeted-normal.log) · [写失败 stderr](../../.tmp/rereview3-native-pal/registration-targeted-full.log) · [压力对照](../../.tmp/rereview3-native-pal/stress-compare.log) |

## 可否合并

**修完必须项后可以。** 当前两个阻塞均有独立可复现证据。修订时须复验残余窗口的两种恢复时机，以及正常和写失败 stderr 下的登记与双通知故障，证明没有将已入队等待者留在原地。压力历史失败及平台守卫波动继续登记。此次复核按简报复用仍有相同源码指纹的已完成验收，只补跑缺少的对照。交付范围为本报告及指定的临时证据目录。 [最终指纹与范围](../../.tmp/rereview3-native-pal/final-fingerprint.log)
