# Native PAL 第六次独立复核（2026-11-25）

**可以合并第六轮 Native PAL 增量。** 完成通知单次失败时，目标线程在 `/dev/full` 和读端持锁的 stderr 管道上都完成写槽与物理退出。两个 joiner 收到同一 `WorldAborted`，两次 detach 均成功。 [生产分支](../../packages/libos/src/pal/native.rs#L652) · [/dev/full 实测](../../.tmp/rereview6-native-pal/probe-full-device.log) · [持锁管道实测](../../.tmp/rereview6-native-pal/probe-contended.log)

## 必须修

未发现。

## 建议修

- 将“目标线程未向 fd 1/2 输出”变成可重复的回归断言。当前 `check_recoverable` 检查原 stderr 捕获管道为空，但子进程已用 `dup2` 替换 fd 2。若有人增加一次向 `/dev/full` 的写入并忽略错误，或改向 fd 1 追加诊断，现有断言可能仍通过。可增加目标线程输出观测。本轮独立 `strace` 已核实两种场景无此问题。 [回归断言](../../packages/libos/src/pal/fatal_tests.rs#L172) · [重定向](../../packages/libos/src/pal/fatal_tests.rs#L438) · [目标线程 syscall](../../.tmp/rereview6-native-pal/strace-full-device.2466603)
- 产品接线时在部署说明里登记实际链接产物的 glibc ABI 下限。源码中的 2.27 对应 `abort()` 行为。本机探针的 `pthread_tryjoin_np`、`pthread_detach`、`pthread_setspecific` 动态符号均要求 `GLIBC_2.34`。若要支持在 2.27 上运行，需用对应的构建基线生成产物并验证。 [平台约束](../../packages/libos/src/pal/mod.rs#L38) · [符号证据](../../.tmp/rereview6-native-pal/final-audit.log)

## 可接受

- `native.rs:652–691` 在可恢复分支以进程内原子记录替换 stderr 输出，结果继续写槽。 [生产分支](../../packages/libos/src/pal/native.rs#L652)
- `fatal_tests.rs:277–305` 在 TLS 回执之后读取唤醒计数，仍要求准确命中两个 joiner。 [计数与退场断言](../../packages/libos/src/pal/fatal_tests.rs#L277)
- 第六轮改动限于 Native PAL 退场、对应注释和夹具。沪深 A 股交易、撮合、结算和存档语义无改动。 [范围核对](../../.tmp/rereview6-native-pal/scope.log)

## 逐项复核

### 1. 完成通知单次失败

**是，两种 stderr 配置下均完成写槽和退场。** 实测将 Native 模块按非 `cfg(test)` 编译。临时探针保留生产源码的完整字节，只附加读取完成槽与诊断的观察点。链接包装器向目标完成字的第一次 `FUTEX_WAKE_PRIVATE` 注入 `EIO`，其余唤醒交给内核。在两个目标各自的完成字与同一熔断字上实查 `futex_waitv` 向量。熔断唤醒返回 2。两个 joiner 都返回 `WorldAborted(FaultCode(2), thread_id=1, cascade=0)`，各自的 `pthread_detach` 返回 0。目标在 ELF TLS 析构发送通知后，经探针确认完成槽已有 `WorldAborted`，随后执行 POSIX key 回调，TID 消失并以线程退出状态 0 结束。两个场景均未观察到额外 panic。 [生产分支](../../packages/libos/src/pal/native.rs#L652) · [join 裁定](../../packages/libos/src/pal/native.rs#L486) · [探针构建](../../.tmp/rereview6-native-pal/probe-build.log)

- `/dev/full` 的对照写入返回 `ENOSPC`。目标线程的 `strace` 未记录向 fd 1/2 的输出，包装器的观测记录写入单独 fd。 [实测](../../.tmp/rereview6-native-pal/probe-full-device.log) · [目标 syscall](../../.tmp/rereview6-native-pal/strace-full-device.2466603)
- 持锁管道中仅有 1 字节，容量 65536 字节。目标启动前后均确认读端的 `splice` 以相同 fd 和参数阻塞于 `sock_alloc_send_pskb`。目标已经物理退出后才排空 socket，`splice` 返回 1。目标线程的 `strace` 未记录向 fd 1/2 的输出。 [实测](../../.tmp/rereview6-native-pal/probe-contended.log) · [目标 syscall](../../.tmp/rereview6-native-pal/strace-contended.2466654)

### 2. 生产输出路径

**否，未发现 PAL 直接向可能阻塞的描述符输出。是，既有异常路径可经 Rust panic hook 间接输出。** 逐个检查生产 syscall。第 194、234、274 行执行 futex，第 708 行执行 gettid，均未传入 fd。第 385、524、540、606 行调用 pthread API，第 294、553、569 行读取时钟或宿主配置。第 626–631、664–669 行的致命路径汇合于第 780 行的 `libc::abort()`，在 glibc ≥ 2.27 上不冲刷 stdio。自定义信号处理器、用户入口与析构仍可自行执行 I/O。

- 通过默认 panic hook 可能间接写 stderr 的生产位置：futex 错误第 213、258、286、787 行，时钟不变量第 295、303、306、315 行，退出 key 初始化或锁失败第 379、391、403、454 行，join 裁定及 pthread 回收不变量第 492、494、496、500、518、531、541 行，页大小不变量第 554–555 行，完成通知分支内部不变量第 681、690 行。用户入口或 panic payload 析构可分别在第 634、645 行先运行 hook，再被捕获；第 439 行的 `resume_unwind` 不会再调用 hook。第 681 行的根因已经发布且不会清零，第 690 行在该复核用例中只有正常完成槽临界区，未发现单次唤醒失败能触发其 panic。 [生产路径](../../packages/libos/src/pal/native.rs#L633) · [扫描与调用清单](../../.tmp/rereview6-native-pal/native-descriptor-audit.log)

### 3. 两个静态诊断槽

**是，Release CAS 发布完整的第一条成功记录。否，按约定读取时不会撕裂，也不会把诊断记录误当作首因。** 可恢复槽第 35–39、673–679 行以一个 `AtomicU64` 存 TID 和 errno。致命槽第 27–33、759–772 行以同样方式存操作、TID 和两种 errno。CAS 只从零发布，成功所用的 Linux errno 非零，获取不到时编码为全 1。竞争失败者不覆盖已有记录。Acquire 读取第 99–105 行只取一次整字。离线按目标字节序从停稳进程或 core dump 取完整 8 字节。若运行中调试器做分段读取，或进程在发布前退出，完整诊断未确认。

- `FAULT_WORD` 先选结构化根因，两个诊断槽另行竞争。其他线程可先熔断，也可先执行 abort。致命槽中的唤醒 errno 为 0 时表示初次成功，重试成功保留首次错误，重试仍失败保留末次错误。结构化根因 `FaultRecord` 仍用 PAL 逻辑线程编号，独立槽使用 Linux TID。探针和新回归验证了 `EIO` 与实际 TID。 [诊断布局](../../packages/libos/src/pal/native.rs#L27) · [熔断根因 CAS](../../packages/libos/src/pal/native.rs#L713) · [致命诊断发布](../../packages/libos/src/pal/native.rs#L756) · [构建符号](../../.tmp/rereview6-native-pal/probe-build.log)
- 新增的 `unsafe` 调用点是第 708 行的 `SYS_gettid`。它无用户指针参数，无 fd；失败时 TID 记为 0。静态槽读写只使用 Rust 原子接口。单次 CAS 和一个 8 字节静态槽足以保留原始 errno，无资源分配、锁、重试循环或新增跨平台类型。并发发布者的胜出顺序由 CAS 语义核对。当前 PAL 尚未接到产品门面，真实宿主产物的调试符号及离线脚本消费未确认。 [TID 安全前提](../../packages/libos/src/pal/native.rs#L706) · [模块状态](../../packages/libos/src/pal/mod.rs#L21)

### 4. 回归停点与计数

**是，两条回归命中所述停点。是，计数断言后移合理。否，既有断言未弱化。** `/dev/full` 子进程先用 `dup2` 替换 fd 2，再放行目标。红灯记录 `ENOSPC` 引发额外 panic，退出后观测为 `(false, true, 1)`。持锁用例先用阻塞 `splice` 将读端停在 socket 等待点，联合验证 syscall 和全部六个参数。红灯采到目标的 `SYS_write`、fd 2 和 `anon_pipe_write`，TLS 未开始。绿灯保持占锁条件，核对真实 `futex_waitv` 地址、内核命中两个等待者、同一根因、脱离句柄、TLS、POSIX key、完成槽、TID 消失和零额外 panic。 [重定向与持锁夹具](../../packages/libos/src/pal/fatal_tests.rs#L338) · [回归断言](../../packages/libos/src/pal/fatal_tests.rs#L193) · [红灯](../../.tmp/fix6-native-pal/red-pal.log#L206) · [绿灯](../../.tmp/fix6-native-pal/green-pal.log)

- 内核唤醒 joiner 后，目标还有一步 Relaxed store 才保存计数。joiner 先返回时读到旧值 0 是测试竞态。计数写入在目标发出 TLS channel 通知之前，同线程顺序与 channel 交接建立 happens-before。旁观线程被放行后成功完成，只唤醒自己的完成字，该夹具没有第二次熔断报告。断言仍要求计数精确为 2。既有十条致命用例保留退出信号、3 秒上限、诊断、入队及适用场景的精准唤醒断言；持锁判定还新增了 syscall 参数核对。 [计数写入](../../packages/libos/src/pal/native.rs#L749) · [TLS 通知与计数断言](../../packages/libos/src/pal/fatal_tests.rs#L201) · [既有致命断言](../../packages/libos/src/pal/fatal_tests.rs#L139) · [首次压力失败](../../.tmp/fix6-native-pal/pre-refactor/stress-16-001-100-rounds.log#L5305) · [本轮 diff](../../.tmp/fix6-native-pal/pal.diff)

### 5. 注释与平台承诺

**是，三处新增说明与实现一致。否，未把 Native 能力写入跨平台承诺。** `RawJoin::join` 保留逻辑完成、熔断顺序与本地 panic 优先的通用语义。第 189–190 行在同一 Native 专属段落说明健康时继续等物理回收，熔断时可 detach 并继续 POSIX key 与 libc 收尾。Native 的裁定和回收分别见第 488–505、536–541 行。WASM 的 `WasmJoin::join` 仍为骨架，运行语义未确认。 [端口说明](../../packages/libos/src/pal/ports.rs#L180) · [Native 实现](../../packages/libos/src/pal/native.rs#L486) · [WASM 骨架](../../packages/libos/src/pal/wasm_pool.rs#L55)

- `mod.rs:38–46` 把 glibc 2.27 记为 `abort()` 无 stdio 冲刷的行为下限，并注明 GNU target 条件仅选择 libc 家族。不冲刷行为与 `abort(3)` 的版本记录一致。本轮主机为 glibc 2.43，glibc 2.27 上构建及实跑未确认。部署时仍须用实际产物检查链接所需的符号版本。 [平台条件](../../packages/libos/src/pal/mod.rs#L38) · [abort(3)](https://man7.org/linux/man-pages/man3/abort.3.html#HISTORY) · [主机环境](../../.tmp/rereview6-native-pal/environment.log)
- `FATAL_DIAGNOSTIC` 对首个成功发布者、缺席值、errno、TID、重试和整字读取的说明与第 759–772 行匹配。操作位的数值映射由第 43–45 行给出。 [诊断注释](../../packages/libos/src/pal/native.rs#L27) · [编码](../../packages/libos/src/pal/native.rs#L756)

### 6. 范围与大 A 语义

**否，未触及交易、撮合、结算或存档语义。否，未发现无关改动。** 以第六轮接手快照比较六个文件，生产变化集中于 `native.rs` 的故障记录和 `mod.rs`、`ports.rs` 的说明。测试变化是两条退场回归、观察点和共用的 `/proc` syscall 参数解析。已有 tracked diff 与接手快照逐字节一致，`wasm_pool.rs` 与接手副本一致。PAL 尚未接到产品门面，因此本次结论来自代码边界和完整增量，未引入需要依据交易所或中国结算现行规则建模的业务行为。 [范围核对](../../.tmp/rereview6-native-pal/scope.log) · [完整 PAL 比较](../../.tmp/rereview6-native-pal/pal-comparison.diff) · [模块状态](../../packages/libos/src/pal/mod.rs#L21) · [ADR-0046](../../docs/decisions/0046-shared-session-authority.md#L83)

### 7. 压力批次证据

**是，实施报告的最终批次可信。** 独立解析四份历史原始日志。16 线程的编号 1–100、101–200、201–300 连续，64 线程的编号 1–60 连续。每轮具备退出码 0、48 个唯一通过用例和整轮通过摘要。六个批次（历史四个、独立两个）记录的二进制 SHA-256 一致，并与本轮定向 Cargo 测试使用的二进制一致。前置失败批次的第 25 轮保留为测试竞态证据，未计入最终通过数。 [逐轮核对](../../.tmp/rereview6-native-pal/stress-audit.log) · [二进制指纹](../../.tmp/rereview6-native-pal/stress-binary.sha256)

独立复验 16 线程 100/100 轮、64 线程 30/30 轮，每轮 48/48。每批各用共享 300 秒期限，预留最后 1 秒清理，每轮最长预算 9 秒。同批最多并行两轮，限制为 24 个可用 CPU。采样核对了两个在途轮次、测试线程与 CPU 分布。 [16 线程逐轮](../../.tmp/rereview6-native-pal/stress-16-001-100-rounds.log) · [16 线程采样](../../.tmp/rereview6-native-pal/stress-16-001-100-process.log) · [64 线程逐轮](../../.tmp/rereview6-native-pal/stress-64-001-030-rounds.log) · [64 线程采样](../../.tmp/rereview6-native-pal/stress-64-001-030-process.log)

## 独立验收

起始负载为 10.43 / 13.88 / 22.36，I/O pressure 的 `full avg10` 为 56.56。共享机器上 Cargo 限制 16 个 jobs。Native 使用项目现有构建缓存的独立 reflink 副本，WASM 使用复核目录内的独立目标目录 `.tmp/rereview6-native-pal/wasm-target`，将构建写入限制在简报允许的目录。复核后的 PAL 源码指纹与开工时一致。 [起始环境](../../.tmp/rereview6-native-pal/environment.log) · [缓存记录](../../.tmp/rereview6-native-pal/native-cache.log) · [最终指纹与 tracked diff](../../.tmp/rereview6-native-pal/final-audit.log)

| 命令与范围 | 结果 |
| --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16` | 48/48，退出 0，墙钟 0.267 秒，外层整命令期限 10 秒。 [日志](../../.tmp/rereview6-native-pal/pal-targeted.log) |
| `cargo test -j 16 -p libos` | 145/145，退出 0，墙钟 2.820 秒。16 个测试线程，进程外共享期限 300 秒。 [日志](../../.tmp/rereview6-native-pal/libos-full.log) · [进程采样](../../.tmp/rereview6-native-pal/libos-full-process.log) |
| `cargo clippy -j 16 -p libos --all-targets` | 退出 0，墙钟 0.365 秒，PAL 零告警，范围外 5 条告警。 [日志](../../.tmp/rereview6-native-pal/clippy.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 3/3，退出 0，墙钟 0.672 秒。脚本三个用例各自声明 20000 ms，整命令仍受 10000 ms 监督。本项按简报仅记录观测。 [日志](../../.tmp/rereview6-native-pal/platform-boundary.log) · [用例设置](../../scripts/libos-platform-boundary.test.mjs#L46) |
| `apps/web-wasm` 下固定 `nightly-2026-09-05` 和 `CARGO_BUILD_JOBS=16` 执行 `cargo check -p libos --target wasm32-unknown-unknown` | 退出 0，墙钟 169.895 秒，范围外 19 条 Rust 告警及 2 条 manifest 告警。覆盖编译，浏览器运行未确认。 [日志](../../.tmp/rereview6-native-pal/wasm-check.log) · [进程采样](../../.tmp/rereview6-native-pal/wasm-check-process.log) |

## 可否合并

**可以。** 第五次复核的阻塞项已消除。两种 stderr 配置均证明目标线程不依赖 fd 1/2 即可写入完成槽、完成 TLS 与 POSIX key 退场并退出，两个 joiner 得到一致的结构化错误。诊断发布、回归和范围检查通过。本结论覆盖第六轮 Native PAL 增量。
