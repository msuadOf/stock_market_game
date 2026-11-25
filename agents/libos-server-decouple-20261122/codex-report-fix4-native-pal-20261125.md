# Native PAL 第四轮修复报告（2026-11-25）

## 结论

| 必修项 | 状态 |
| --- | --- |
| `RawJoin::join` 按退出标记与熔断的定序裁定 | 已修。四种顺序用例通过，`EBUSY` 只影响回收方式。CAS 临界区仍受宿主调度影响。 |
| 两条不可恢复失败路径独立于 stderr 退场 | 已修。两条路径的 8 个隔离用例均在 3 秒内收到 `SIGABRT`。 |

本轮由 Codex 直接实施。Claude 负责独立复核与 Git 写操作。接手时全机负载为 106.04 / 94.12 / 73.13，I/O pressure `full avg10=40.66`。 [开始环境](../../.tmp/fix4-native-pal/start.log) · [接手基线](../../.tmp/fix4-native-pal/before/)

## 红灯

仅加入用例与 `cfg(test)` 注入后运行 44 条 PAL 测试，38 通过、6 失败，退出码 101。后置 key 内恢复的标记优先用例错误返回 `WorldAborted`，另三项顺序对照通过。双通知与登记失败各在 `/dev/full` 和满阻塞管道下超出 3 秒，正常和关闭 stderr 对照通过。释放一个 key 后重试仍被拒绝。 [正式红灯](../../.tmp/fix4-native-pal/red-final.log) · [红灯源码](../../.tmp/fix4-native-pal/red-final-source/)

本机启用 Apport，`RLIMIT_CORE=0` 仍可能触发管道收集。最初双通知正常 stderr 在已经打印诊断后仍超时。把隔离进程提前设为非 dumpable 会使其无法读取 `/proc/thread-self/syscall`。最终仅在完成等待字采样后关闭测试子进程的 core dump，登记失败用例在注入前关闭。 [初始红灯](../../.tmp/fix4-native-pal/red-pal.log) · [夹具修正中间日志](../../.tmp/fix4-native-pal/red-confirm.log)

## 定向绿灯

44 条 PAL 用例全部通过。两条致命路径分别覆盖普通管道、`/dev/full`、关闭的 fd 2 和满阻塞管道，子进程均收到 `SIGABRT`，观察耗时 3.399–5.131 毫秒。双通知的四个用例均采样到 joiner 已实际进入 `futex_waitv`，并核对两个等待字地址。登记失败用例的用户入口若运行会以退出码 97 退场。POSIX key 资源释放后重试通过。 [定向绿灯](../../.tmp/fix4-native-pal/green-pal.log)

## 接口和契约注释

1. `RawJoin::join` 以目标退出标记为逻辑完成的边界。标记先于熔断时交付目标结果。先观察到熔断且目标标记排在其后或尚未发布时，返回 `WorldAborted`。目标已发布的本地 panic 仍优先以 `Panicked` 交付。熔断时仍不可物理回收的句柄交给现有 detach 路径。
2. `RawThread` 的线程局部析构不变量保留，并注明 Native 成功返回前已经完成 Rust ELF TLS 析构。Native 的标记在 POSIX key 析构阶段。其它较晚 POSIX key 析构、libc 收尾与内核线程退出仍可能继续。glibc 2.43 的顺序是先执行 `__call_tls_dtors`，再执行 `__nptl_deallocate_tsd`。本轮夹具也先在 Rust ELF TLS 析构阶段停住目标，再观察后置 key 回调。WASM 承载方式和 Carbon §3.4 维持原文。 [端口](../../packages/libos/src/pal/ports.rs#L164) · [glibc 源码](../../.tmp/fix3-native-pal/sources/glibc-2.43-pthread_create.c#L459)
3. Native 注释登记多线程 `fork` 后子进程直接 `exec` 的边界。退出 key 只缓存成功分配的值，初始化锁仅用于未缓存时。临时的 `EAGAIN` 映射为 `HostRefused(WouldBlock)`，后续 spawn 可重试。 [Native](../../packages/libos/src/pal/native.rs#L334)

## 实现与窗口

- 目标在 per-thread 完成槽锁内执行 `FAULT_WORD` 的 `0 → 0` CAS 并保存判定。它与首因 CAS 位于同一原子修改序。若首因 CAS 之后的 joiner 先取得完成槽锁且看不到标记，目标在此后取得锁并尝试标记时必定读到首因。若目标先成功 CAS，joiner 取得锁时就能读到保留结果的标记。结果槽在标记前写入，只由消耗唯一句柄的 joiner 取走。物理 tryjoin 成功会清空底层句柄，`EBUSY` 时退出路径由唯一的 `PthreadJoin` owner 执行 detach。 [排序与回收](../../packages/libos/src/pal/native.rs#L357)
- 标记到物理回收的时间仍可由后置 POSIX key 或宿主调度任意延长。第三轮复核实测至少 230.125 毫秒。本轮用 gate 验证 joiner 已返回时目标仍存活，也验证在目标物理退出后恢复 joiner。两种恢复时机均无结果分歧。完成槽临界区仅包含 CAS 和保存判定，但若宿主在该处暂停持锁线程，joiner 的等待仍没有固定墙钟上界。该延迟可观测，且不会改变返回结果或使 joiner 等待后置 POSIX key。 [历史窗口](../../.tmp/rereview3-native-pal/probe-window-after-exit.log) · [本轮夹具](../../packages/libos/src/pal/contract_tests.rs#L806)
- 两条致命路径共用非 panic 的诊断助手，优先用 `send(MSG_DONTWAIT | MSG_NOSIGNAL)` 写 socket，随后尝试 `vmsplice(SPLICE_F_NONBLOCK)` 写 pipe。复制 fd 避免重定向竞争，也避免修改共享 fd 的阻塞状态。每次诊断使用静态消息标识失败操作。普通文件、字符设备、不可用 fd 或诊断失败时直接执行 `libc::abort()`。登记失败在此之前恢复并释放未移交给 POSIX TSD 的 Arc，用户入口尚未运行。测试子进程在采样之后关闭 core dump，将外部收集器耗时排除在 PAL 退场测试之外。生产仍遵循宿主的 SIGABRT 与 core dump 配置。 [诊断助手](../../packages/libos/src/pal/native.rs#L495) · [退场测试](../../packages/libos/src/pal/fatal_tests.rs)

## 验收

| 项目 | 结果与证据 |
| --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16` | 44/44，退出 0。外层整树上限 10 秒，另带 `--show-output` 保存退场时间与等待字。测试体 0.03 秒。原命令复验同为 44/44，退出 0。 [定向绿灯](../../.tmp/fix4-native-pal/green-pal.log) · [原命令](../../.tmp/fix4-native-pal/pal-targeted.log) |
| `cargo test -j 16 -p libos` | 141/141，退出 0，墙钟 197.918 秒。16 个 Cargo jobs、16 个测试线程、共享 300000 ms deadline，最后 1000 ms 预留清理。采样见 6 个并行 rustc 和 17 线程的 rust-lld。 [全量](../../.tmp/fix4-native-pal/libos-full.log) · [进程采样](../../.tmp/fix4-native-pal/libos-full-process.log) |
| `cargo clippy -j 16 -p libos --all-targets` | 退出 0，墙钟 4.962 秒。`src/pal/` 零告警，范围外 5 条既有告警。 [Clippy](../../.tmp/fix4-native-pal/clippy.log) · [进程采样](../../.tmp/fix4-native-pal/clippy-process.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 未通过。两次耗尽原 10000 ms 预算，退出均为 1，监测墙钟 9.703 / 9.702 秒。监督器请求终止进程树并确认直接子进程关闭。文件级用例在约 8.9 秒被终止，未得到三个断言的单项结论。 [首轮](../../.tmp/fix4-native-pal/platform-boundary.log) · [首轮进程与 I/O](../../.tmp/fix4-native-pal/platform-boundary-process.log) · [复验](../../.tmp/fix4-native-pal/platform-boundary-repeat.log) · [复验进程与 I/O](../../.tmp/fix4-native-pal/platform-boundary-repeat-process.log) |
| 在 `apps/web-wasm` 下用 `nightly-2026-09-05` 和 `CARGO_TARGET_DIR=../../.tmp/fix4-wasm-target` 执行 `cargo check -p libos --target wasm32-unknown-unknown` | 编译通过，退出 0，墙钟 204.005 秒，16 个 Cargo jobs。Rust 构建 19 条既有范围外告警，另有 Cargo manifest 告警。覆盖到编译。 [WASM](../../.tmp/fix4-native-pal/wasm-check.log) · [进程采样](../../.tmp/fix4-native-pal/wasm-check-process.log) |
| PAL 16 线程 300 轮 | 300/300，每轮 44 条，最慢 0.043 秒，退出 0。 [汇总](../../.tmp/fix4-native-pal/stress-16.log) · [300 份逐轮日志](../../.tmp/fix4-native-pal/stress-16/) |
| PAL 64 线程 60 轮 | 60/60，每轮 44 条，最慢 0.034 秒，退出 0。 [汇总](../../.tmp/fix4-native-pal/stress-64.log) · [60 份逐轮日志](../../.tmp/fix4-native-pal/stress-64/) |

压力批次复用定向测试二进制。两种线程数依次执行，每档并行 2 轮，限制到 CPU 0–23。每轮最多 8 秒执行、1 秒清理，整批共享 300000 ms。实测整批墙钟 5.983 秒，逐轮失败和超时均为 0。 [批次与二进制指纹](../../.tmp/fix4-native-pal/stress-batch.log) · [进程采样](../../.tmp/fix4-native-pal/stress-process.log)

## 遗留与范围

- 平台守卫连续两次超时，按简报停止该项重试。两次超时前的 Node 主线程多次采样为 `ep_poll`，退出时全机 I/O pressure `full avg10` 分别为 8.95 和 25.23。样本未定位具体文件或 libuv 工作线程等待点。历史上第二轮两次超时，第三轮实施和复核在原预算内各通过两次。后续可在原预算下择较低共享负载复验，或先采集工作线程与文件 I/O 的等待点。守卫和预算保持原样。 [历史记录](codex-rereview3-native-pal-20261125.md#6-平台守卫的-10-秒预算)
- 第三轮复核的 16 线程压力首批在第 290 和 291 轮超时。相同二进制完整复验为 300/300 和 60/60，二、三轮源码的关联用例对照均为 80/80。历史超时缺少现场等待点，具体归因尚未确定。 [历史压力结论](codex-rereview3-native-pal-20261125.md) · [历史逐轮日志](../../.tmp/rereview3-native-pal/stress-16/)
- Native 实跑覆盖 x86_64、glibc 2.43。aarch64 和旧 glibc 上 std 可能使用的 POSIX TLS fallback 未运行。musl 维持排除。`libc` 在 LibOS 源码中仅用于 PAL，但修改依赖目标条件需要变更已在简报范围之外的 `packages/libos/Cargo.toml`，本轮只登记。
- 改动限定在私有 PAL 的线程生命周期、故障退场和测试，及本报告。无沪深 A 股交易规则、撮合、结算、行情、存档或产品 API 改动。独立复核、Git 提交由 Claude 接手。

## 交付

结束时全机负载为 36.54 / 44.51 / 53.44，I/O pressure `full avg10=15.45`。开始与结束采样均覆盖共享宿主。 [开始](../../.tmp/fix4-native-pal/start.log) · [结束](../../.tmp/fix4-native-pal/end.log)

完整 diff 以接手快照为基线，含 4 个 PAL 文件与本报告。已有 tracked diff 逐字节一致。 [完整 diff](../../.tmp/fix4-native-pal/implementation.diff) · [仅 PAL 的 diff](../../.tmp/fix4-native-pal/pal.diff) · [范围核对](../../.tmp/fix4-native-pal/scope.log)
