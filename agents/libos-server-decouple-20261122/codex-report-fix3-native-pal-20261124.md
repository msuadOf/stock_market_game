# Native PAL 第三轮修复报告（2026-11-24）

## 结论

**部分关闭。** 已修复首次 `pthread_tryjoin_np` 前、`EBUSY` 后以及入口状态读取后因 joiner 暂停导致的错误判定。熔断先于退出标记时，`join` 返回 `WorldAborted`。宿主先完成物理退出时，`join` 保留目标结果。目标本地 panic 保留 `Panicked` 优先级。

**熔断落在退出标记与 glibc 可回收时刻之间时，`join` 仍可能交付目标结果。** 实测后续 POSIX key 析构可把这个窗口延长至至少 200 毫秒。调度暂停和后续析构都没有固定耗时上界。该残余窗口仍可观测，严格物理时序契约尚未完全满足。 [物理退出后恢复](../../.tmp/fix3-native-pal/exit-window-after-exit.log) · [目标仍运行时恢复](../../.tmp/fix3-native-pal/exit-window-still-running.log)

## 红灯与绿灯

- 初版只加入测试和 `cfg(test)` 钩子。四种顺序中两条按预期失败。首次探测前先熔断，旧实现返回 `Ok(())`。已有 `EBUSY` 后先退出，旧实现返回 `WorldAborted`。另外两种顺序为通过的对照。初次构建的夹具借用错误已纠正。 [行为红灯](../../.tmp/fix3-native-pal/red-order.log) · [红灯源码](../../.tmp/fix3-native-pal/red-source/) · [初次构建诊断](../../.tmp/fix3-native-pal/red-build-first.jsonl)
- 四种宿主时序转绿后，第五个隔离用例从入口等待阶段复现同类问题。joiner 读到入口仍在运行后暂停，接着目标先退出、熔断后发布。旧入口分支仅凭先前的读数返回 `WorldAborted`。入口阶段观察到熔断时现在也进入宿主探测。 [入口阶段红灯](../../.tmp/fix3-native-pal/red-entry-order.log) · [入口阶段红灯源码](../../.tmp/fix3-native-pal/red-entry-source/) · [最终定向绿灯](../../.tmp/fix3-native-pal/green-pal.log)
- 原有 26 条用例及断言全部保留。定向首跑暴露一处夹具与契约冲突。RawFault 唤醒用例的订阅者在熔断时已确认仍在 futex 队列，夹具却用 PAL `join().expect()` 要求成功回收。该订阅者改用 std 句柄确认无 panic 并正常退出。实际入队、唤醒计数和 `Woken` 回执断言原样保留。五条新增用例各自使用独立进程，隔离 runner 给每个子进程 5 秒上限，测试命令外层给进程树 10 秒。 [定向首跑](../../.tmp/fix3-native-pal/green-pal-first.log) · [绿灯日志](../../.tmp/fix3-native-pal/green-pal.log)

## 接口与行为

- Native 在目标的 POSIX key 析构中向现有 `FAULT_WORD` 发出 `0 → 0` CAS，与首因发布的 `0 → 根因` CAS 共用同一原子修改序。成功即排在首因之前，失败以 Acquire 接收首因的 Release 发布。目标以 Release 写入 `ExitState`，joiner 只在非阻塞回收成功后 Acquire 读取，因此 CAS 和每线程存储之间的暂停不会使 joiner 使用尚未写入的标记。时序比较只区分首因前后，因此无需独立计数、跨原子发布协议或回绕处理。排序路径无分配、锁或等待。 [Native 实现](../../packages/libos/src/pal/native.rs#L307)
- 每进程初始化一个 POSIX key，登记时转移一份现有 `Arc<ExitState>`，析构回调收回它。初始化错误以 `SpawnFailure::HostRefused` 返回，初始化结果由 `OnceLock` 保留。目标启动后若 `pthread_setspecific` 失败，先输出线程 ID 与 errno，再终止进程，避免运行无法确定退出顺序的用户入口。glibc 在 key 索引较高时可能为线程分配第二级 TSD 存储，该操作发生在线程启动登记时。 [Native 实现](../../packages/libos/src/pal/native.rs#L313) · [本机 glibc 反汇编](../../.tmp/fix3-native-pal/sources/pthread_setspecific-disassembly.log)
- glibc 2.43 先执行 ELF TLS 析构，再执行 POSIX key 析构，随后执行 libc 收尾和内核退出。本机 Rust 1.96.1 动态链接 glibc，同一目标可控 Rust TLS 析构实际先于退出标记。使用 std 的 POSIX key TLS 回退时，标记与其它 key 析构的相对顺序取决于 glibc 的 key 遍历。其它 key 回调和 libc 收尾都归入窗口。选用 POSIX key 析构是因为它处于现有 pthread 公开 API 提供的最后一阶段，而且无需原始 TCB 布局或额外回收线程。反复登记回调会增加每次退出成本，仍无法覆盖 libc 收尾和内核清除 `CLONE_CHILD_CLEARTID` 的时刻。 [glibc 2.43 线程退出源码](../../.tmp/fix3-native-pal/sources/glibc-2.43-pthread_create.c) · [析构顺序探针](../../.tmp/fix3-native-pal/exit-window.rs)
- 宿主阶段先取熔断快照，再探测 pthread。有熔断且返回 `EBUSY` 时可立即取消。若已回收，则按目标标记决定真实结果或熔断。可证明的保守边界包括两个确定区间。熔断先于标记时，健康结果不会被交付。宿主先于熔断已可回收时，迟到的熔断不会遮蔽结果。标记和可回收之间是唯一的剩余区间，探测到 `EBUSY` 则取消，探测时已能回收则保留结果。两个区间均保留本地 `Panicked` 处理。实测 gate 从 `report` 返回到放行持续 200.170 毫秒，目标仍存活，确认退出后恢复 joiner 得到 `Ok(())`。对照在 gate 仍阻塞时恢复，得到 `WorldAborted`。 [Native 裁定](../../packages/libos/src/pal/native.rs#L380) · [glibc 2.43 tryjoin 源码](../../.tmp/fix3-native-pal/sources/glibc-2.43-pthread_tryjoin.c) · [窗口日志](../../.tmp/fix3-native-pal/exit-window-after-exit.log) · [对照日志](../../.tmp/fix3-native-pal/exit-window-still-running.log) · [内核退出 trace](../../.tmp/fix3-native-pal/exit-window.strace)

## 验收

| 验收 | 结果 | 退出码与证据 |
| --- | --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`，外层 10 秒进程树 deadline | 31/31，测试体 0.03 秒 | 0 · [定向测试](../../.tmp/fix3-native-pal/green-pal.log) |
| `cargo test -j 16 -p libos`，长验收共享 300000ms deadline，`RUST_TEST_THREADS=16` | 128/128，墙钟 31.01 秒 | 0 · [长验收](../../.tmp/fix3-native-pal/libos-full.log) |
| `cargo clippy -j 16 -p libos --all-targets` | PAL 零告警，范围外 5 条告警 | 0 · [Clippy](../../.tmp/fix3-native-pal/clippy.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 初测与终测均 3/3，墙钟分别为 5.73 秒和 1.66 秒 | 0 / 0 · [初测](../../.tmp/fix3-native-pal/platform-boundary.log) · [终测](../../.tmp/fix3-native-pal/platform-boundary-final.log) |
| 从 `apps/web-wasm` 使用 `nightly-2026-09-05`、`CARGO_TARGET_DIR=../../.tmp/fix3-wasm-target` 执行 `cargo check -p libos --target wasm32-unknown-unknown` | 16 个 Cargo jobs，30.40 秒，19 条范围外告警 | 0 · [WASM](../../.tmp/fix3-native-pal/wasm-check.log) |
| PAL `--test-threads=16` 循环 300 轮，每轮 31 条 | 300/300，失败 0，最慢一轮 0.046 秒 | 0 · [16 线程汇总](../../.tmp/fix3-native-pal/stress-16.log) · [逐轮日志](../../.tmp/fix3-native-pal/stress-16/) |
| PAL `--test-threads=64` 循环 60 轮，每轮 31 条 | 60/60，失败 0，最慢一轮 0.040 秒 | 0 · [64 线程汇总](../../.tmp/fix3-native-pal/stress-64.log) · [逐轮日志](../../.tmp/fix3-native-pal/stress-64/) |
| 受控物理窗口探针 | 复现残余窗口并验证仍运行时可立即取消 | 0 / 0 · [退出后恢复](../../.tmp/fix3-native-pal/exit-window-after-exit.log) · [仍运行时恢复](../../.tmp/fix3-native-pal/exit-window-still-running.log) |

全量首次误用仅支持 10 秒普通测试的 CLI，监督器在启动 Cargo 前拒绝，退出 1。使用同一监督模块的 `runBoundedCommand` 长验收入口完整运行，清理预留 1000ms。压力测试每模式并行两轮并限制 CPU affinity，16 线程模式使用 32 个逻辑核，64 线程模式使用 16 个逻辑核。两模式共享 300000ms 批次 deadline，每轮的外部进程组上限为 9 秒。 [全量启动诊断](../../.tmp/fix3-native-pal/libos-full-launch.log) · [压力批次](../../.tmp/fix3-native-pal/stress-batch.log) · [压力运行器](../../.tmp/fix3-native-pal/stress.py)

全量以同一参数热缓存复验 128/128，退出 0，墙钟 3.77 秒。150 毫秒进程树采样捕获到 Cargo，单测二进制在采样间隔内退出。首轮全量编译阶段墙钟 30.16 秒，整批 CPU 时间 3.24 秒。两次运行均显式使用 16 个 Cargo jobs 与 16 个测试线程。 [长验收](../../.tmp/fix3-native-pal/libos-full.log) · [带采样的复验](../../.tmp/fix3-native-pal/libos-full-sampled.log)

平台守卫先后两次都在原 10 秒预算内通过。初测最慢的是消费方目录遍历，耗时 4.72 秒，终测同一用例为 0.167 秒。初测墙钟 5.73 秒，CPU 时间合计 1.08 秒。两次运行前后均采集了全机 I/O pressure。全机指标与用例计时不足以归因上轮的 22 秒，守卫本轮保持原样。 [初测](../../.tmp/fix3-native-pal/platform-boundary.log) · [终测](../../.tmp/fix3-native-pal/platform-boundary-final.log)

开始负载为 25.77 / 25.48 / 31.05，I/O pressure `some avg10=12.06`、`full avg10=11.50`。结束负载为 125.35 / 101.36 / 62.71，I/O pressure `some avg10=14.18`、`full avg10=13.04`。环境计数覆盖全机共享负载。 [开始环境](../../.tmp/fix3-native-pal/start-environment.log) · [结束环境](../../.tmp/fix3-native-pal/end-environment.log)

## 遗留问题与范围

- 现有 glibc 接口只有能否回收，无法返回物理退出相对用户空间熔断 CAS 的先后。额外线程观察物理退出仍可能被调度延迟。若需要覆盖剩余区间，需由宿主提供与熔断共用排序的物理退出事件，或另行批准将端口界线明确为可控的退出标记。当前 `ports.rs` 与 Carbon §3.4 原文保留。
- 运行时证据来自 x86_64 GNU/glibc 2.43。aarch64 GNU、旧 glibc 的 Rust TLS 回退与 musl 未运行。本轮保留 musl 排除条件。WASM 验收到编译。
- 业务改动限于私有 PAL 和契约测试。PAL 尚未接入上层，沪深 A 股交易、撮合、结算、行情与存档语义未受影响。原 worktree 已有 tracked diff 以字节比较核对。

## 交付

- [完整 diff 含报告](../../.tmp/fix3-native-pal/implementation.diff) · [PAL 源码 diff](../../.tmp/fix3-native-pal/pal.diff) · [接手基线](../../.tmp/fix3-native-pal/before/)
- [开始环境](../../.tmp/fix3-native-pal/start-environment.log) · [结束环境](../../.tmp/fix3-native-pal/end-environment.log) · [范围核对](../../.tmp/fix3-native-pal/scope.log)

本轮由 Codex 实施。独立复核和 Git 写操作由 Claude 接手。
