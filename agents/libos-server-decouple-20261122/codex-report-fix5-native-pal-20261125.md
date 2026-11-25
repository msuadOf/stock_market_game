# Native PAL 第五轮修复报告（2026-11-25）

## 结论

**必修项已修。** 两条路径发布熔断、唤醒等待者后调用 `libc::abort()`，已删除继承 fd 的诊断写入。真实的 pipe mutex 竞争下，双通知失败与 POSIX key 登记失败分别在 5.195 和 4.622 毫秒收到 `SIGABRT`，最后一次熔断唤醒均返回 1。简报指定 Codex 实施，由 Claude 接手独立复核与 Git 写操作。 [定向绿灯](../../.tmp/fix5-native-pal/green-pal.log) · [第四次复核](codex-rereview4-native-pal-20261125.md) · [第四轮实施报告](codex-report-fix4-native-pal-20261125.md)

开工时全机负载为 43.17 / 49.87 / 50.29，I/O pressure `full avg10=9.19`，宿主为 x86_64 GNU Linux，glibc 2.43。 [环境](../../.tmp/fix5-native-pal/environment-start.log) · [PAL 接手快照](../../.tmp/fix5-native-pal/before/pal/)

## 红灯

在旧生产实现上运行新增的两条持锁用例及原八条退场用例，结果为 8 通过、2 失败，退出码 101。两条失败都先确认 `splice` 在 `sock_alloc_send_pskb` 中持有仅放入一个字节的 stderr 管道的 pipe mutex，随后核对 joiner 已在 `futex_waitv` 等待完成字和熔断字。3 秒内旧实现未触发 `SIGABRT`，父进程以 `SIGKILL` 回收。普通管道、`/dev/full`、关闭 fd 2 和满阻塞管道的八条对照均通过。 [红灯构建](../../.tmp/fix5-native-pal/red-build.log) · [红灯结果](../../.tmp/fix5-native-pal/red-fatal.log) · [红灯源码](../../.tmp/fix5-native-pal/red-source/)

## 绿灯

46 条 PAL 用例全部通过。两条新增用例要求真实 `futex_waitv`，核对等待向量中的完成字和熔断字，并在测试观察点断言内核唤醒了唯一的已入队 joiner。原八条退场用例全部通过，继续允许旧内核使用 `FUTEX_WAIT_PRIVATE`。原普通管道用例的故障位置断言迁至进程内诊断，十条用例均验证诊断类型、Linux TID、两个 errno 和结构化根因，父进程捕获的 stderr 为零字节。登记失败的入口运行仍由退出码 97 单独区分。测试子进程完成 `/proc` 取样后禁用 core dump，隔离宿主收集器的退出延迟。 [带观测的绿灯](../../.tmp/fix5-native-pal/green-pal.log) · [指定命令](../../.tmp/fix5-native-pal/pal-targeted.log)

## 实现与可观测性

- 双通知错误沿用 `COMPLETION_WAKE_FAILED`。登记失败释放尚未移交给 POSIX TSD 的那份 `Arc`，用户入口尚未执行，再以 `EXIT_REGISTRATION_FAILED` 发布根因候选。两条路径均先发布 `FAULT_WORD`，再唤醒等待者。初次熔断唤醒失败时仅重试一次。若内核持续拒绝唤醒，立即进入 `SIGABRT`，无法保证等待者在进程终止前获得调度。原有首因选择及 `cascade` 规则继续适用。 [Native 实现](../../packages/libos/src/pal/native.rs)
- 选择保留一个 8 字节的静态 `FATAL_DIAGNOSTIC`，供宿主调试器和启用的 core dump 查阅，也用于保留原用例的故障位置断言。Release CAS 一次发布完整快照，仅首个成功发布者占用该槽，其他致命线程无需等待。测试观察者用 Acquire 读取。位 0–15 为触发操作的 errno，位 16–31 为最近一次熔断唤醒错误，位 32–62 为 Linux TID，位 63 区分双通知与登记。熔断初次唤醒成功时 errno 槽为 0，缺少原始 errno 时记为 `0xffff`，`gettid` 失败时 TID 为 0。进程私有记录的持久性取决于宿主配置。观察点和注入均受 `cfg(test)` 门控。 [静态记录](../../packages/libos/src/pal/native.rs#L27) · [测试观察者](../../packages/libos/src/pal/fatal_tests.rs)

## 接口与契约注释

1. `RawJoin::join` 注释明确观察到熔断后才按退出标记和首因的顺序裁定。健康 Native 路径等待物理回收，`WorldAborted` 仅用于熔断路径。 [RawJoin](../../packages/libos/src/pal/ports.rs#L178)
2. `stamp_exit` 注释登记，若宿主暂停完成槽持锁者，joiner 等到释放锁才可继续，等待无墙钟上界。 [完成槽](../../packages/libos/src/pal/native.rs#L382)
3. Native 私有故障码新增 `EXIT_REGISTRATION_FAILED`，登记失败时供结构化熔断使用。共享 Port 的类型、签名和退出标记定序均承接第四轮。 [故障码](../../packages/libos/src/pal/native.rs#L321)

## 验收

| 项目 | 结果与证据 |
| --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16` | 46/46，退出 0，墙钟 0.918 秒。额外整命令监督预算为 10 秒。 [日志](../../.tmp/fix5-native-pal/pal-targeted.log) |
| `cargo test -j 16 -p libos` | 143/143，退出 0，墙钟 9.911 秒。长验收配置为 16 个 Cargo jobs、16 个测试线程、共享 300000 ms deadline，保留 1000 ms 清理。采样到多个 `rustc` 并行。 [日志](../../.tmp/fix5-native-pal/libos-full.log) · [进程](../../.tmp/fix5-native-pal/libos-full-process.log) |
| `cargo clippy -j 16 -p libos --all-targets` | 退出 0，墙钟 147.181 秒，`src/pal/` 零告警。另有 5 条既有范围外告警。 [日志](../../.tmp/fix5-native-pal/clippy.log) · [进程](../../.tmp/fix5-native-pal/clippy-process.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 3/3，退出 0，墙钟 1.076 秒。 [日志](../../.tmp/fix5-native-pal/platform-boundary.log) · [线程与 I/O](../../.tmp/fix5-native-pal/platform-boundary-process.log) |
| 在 `apps/web-wasm` 用固定 `nightly-2026-09-05` 和 `CARGO_TARGET_DIR=../../.tmp/fix5-wasm-target` 执行 `cargo check -p libos --target wasm32-unknown-unknown` | 编译通过，退出 0，墙钟 214.629 秒，16 个 Cargo jobs。Rust 编译有 19 条既有范围外告警，另有 manifest 告警。 [日志](../../.tmp/fix5-native-pal/wasm-check.log) · [进程](../../.tmp/fix5-native-pal/wasm-check-process.log) |
| PAL 16 线程 300 轮 | 累计 300/300。首批触发 300 秒共享 deadline，前 232 轮有完整通过日志。保留第 233、234 轮的空文件，单独重跑这两轮。第 235–300 轮在补跑批次全部通过。 [首批日志](../../.tmp/fix5-native-pal/stress-batch.log) · [首批进程](../../.tmp/fix5-native-pal/stress-batch-process.log) · [逐轮原始目录](../../.tmp/fix5-native-pal/stress-16/) · [第 233 轮重跑](../../.tmp/fix5-native-pal/stress-gap-233.log) · [第 234 轮重跑](../../.tmp/fix5-native-pal/stress-gap-234.log) · [补跑日志](../../.tmp/fix5-native-pal/stress-resume.log) |
| PAL 64 线程 60 轮 | 60/60，最慢一轮 0.050 秒。与 16 线程补跑同批，退出 0，墙钟 47.802 秒。 [批次日志](../../.tmp/fix5-native-pal/stress-resume.log) · [进程](../../.tmp/fix5-native-pal/stress-resume-process.log) |

压力复用同一测试二进制。两档都并行 2 轮，限制到 CPU 0–23，每轮最多 8 秒执行和 1 秒清理。补跑期间将通过轮次的编号、状态与时间汇总到一个日志，失败轮次单独记录，减少共享盘上的小文件写入。首批已落盘和补跑的轮次均有通过证据，未落盘的轮次未计数。 [轮次与二进制指纹](../../.tmp/fix5-native-pal/stress-verified.log)

## 遗留与范围

- 平台守卫有独立的 I/O 尾延迟缺陷。第四次复核首轮耗尽 10000 ms 门禁，随后按原命令复验八次通过。慢轮采样发现一个 libuv worker 处于 `D` 状态，等在 `folio_wait_bit_common`。三个 case 内部仍使用 20 秒超时。后续方向是分阶段采样启动、扫描和清理，减少重复遍历，评估有界并发，并把 case 超时对齐 10 秒。本轮按简报保留脚本原样。 [第四次复核首轮](../../.tmp/rereview4-native-pal/platform-01.log) · [慢轮线程采样](../../.tmp/rereview4-native-pal/platform-02-process.log#L76) · [守卫源码](../../scripts/libos-platform-boundary.test.mjs#L13)
- Native 实跑为 x86_64 GNU Linux。musl 继续由平台守卫排除。WASM 验收覆盖编译。测试使用默认 `SIGABRT` 行为，生产回收仍取决于宿主信号和 core dump 配置。
- 额外的生产版链接探针构建成功，`nm` 确认调试符号中可定位 `FATAL_DIAGNOSTIC`。两次 `strace` 尝试在本机高负载下均未取得 syscall 结果，依简报停止该探针。复验中监督器首次取得执行时已超出 10 秒预算，采样时 I/O pressure `full avg10=45.34`。发布、唤醒、退场结论由仓库回归日志支持。 [链接与符号](../../.tmp/fix5-native-pal/probe-build.log) · [探针首轮输出（空）](../../.tmp/fix5-native-pal/probe-trace.log) · [复验](../../.tmp/fix5-native-pal/probe-trace-repeat.log) · [复验进程与 I/O](../../.tmp/fix5-native-pal/probe-trace-repeat-process.log)
- 作用范围是私有 PAL 的线程退场，沪深 A 股的交易、撮合、结算、行情与存档语义沿用当前仓库契约。按简报由 Claude 接手独立复核和 Git 写操作。

## 交付

开始和结束均记录 `uptime` 与 `/proc/pressure/io`。完整 diff 以本轮接手快照为基线，包含三个 PAL 文件和本报告。已有 tracked diff 逐字节一致。 [开始环境](../../.tmp/fix5-native-pal/environment-start.log) · [结束环境](../../.tmp/fix5-native-pal/environment-end.log) · [完整 diff](../../.tmp/fix5-native-pal/implementation.diff) · [PAL diff](../../.tmp/fix5-native-pal/pal.diff) · [范围核对](../../.tmp/fix5-native-pal/scope.log)
