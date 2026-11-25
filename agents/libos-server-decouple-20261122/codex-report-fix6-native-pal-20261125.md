# Native PAL 第六轮实施报告（2026-11-25）

## 结论

**必须修 · 已修。** 完成通知单次唤醒失败、熔断唤醒成功时，目标写入完成槽并正常退出。原始 errno 写入进程内静态记录。 本轮由 Codex 按简报直接实施，独立复核及 Git 写操作交给 Claude。范围为私有 Native PAL 的线程退场，未涉及沪深 A 股交易制度或业务数据。

进场时宿主可用 128 核，系统负载 140.82 / 132.10 / 123.25，I/O pressure 的 `full avg10` 为 53.62。后续长任务限制并发，避免在共享宿主上叠加压力。 [开始环境](../../.tmp/fix6-native-pal/environment-start.log)

## 红灯

在旧生产实现上运行新增回归与原 PAL 套件。46 条既有用例通过，新增 2 条失败，退出 101，耗时 3.018 秒。两个场景都核对了实际 `futex_waitv` 向量和命中两个 joiner 的唤醒计数，两个 joiner 返回同一 `WorldAborted`，仍存活的目标通过 detach 路径交还。

- `/dev/full` 触发 std 的 `failed printing to stderr`，errno 为 `ENOSPC`。目标物理退出后观测到完成槽为空，POSIX key 标记已发布，额外 panic 次数为 1。
- 持锁管道先确认 `splice` 的 syscall 和两个 fd。两名 joiner 已返回时，目标仍在 `write(2, …)` 的 `anon_pipe_write` 内核等待点，TLS 析构尚未开始。父进程 3 秒内等不到子进程正常退出，以 `SIGKILL` 回收。失败后的夹具清理也留下了 panic 输出。

[红灯日志](../../.tmp/fix6-native-pal/red-pal.log) · [红灯源码](../../.tmp/fix6-native-pal/red-source/) · [构建日志](../../.tmp/fix6-native-pal/red-build.log)

## 绿灯

48 条 PAL 用例全部通过，含原八条致命退场、第五轮两条持锁致命退场及两条本轮回归。两个新增场景均核对了两个 joiner 的等待向量、唤醒计数 2、同一 `WorldAborted`、detach 路径、TLS 析构、POSIX key 退出标记、完成槽和 Linux TID 消失。两个目标均无额外 panic，可恢复诊断保留注入的 `EIO` 和目标 Linux TID。持锁场景在验证退出时仍保留 pipe mutex 夹具。 [带观测的绿灯](../../.tmp/fix6-native-pal/green-pal.log) · [指定命令](../../.tmp/fix6-native-pal/pal-targeted.log) · [构建日志](../../.tmp/fix6-native-pal/green-build.log)

## 接口与注释

- `native.rs` 先发布原有结构化熔断并完成唤醒，再用一次 Release CAS 记录首个发布成功的可恢复完成唤醒故障，随后写完成槽。单独的 64 位静态槽保留原始 errno 和 Linux TID，供调试器读取。并发记录竞争和全局首因各有独立顺序。该设计保留 `FaultRecord`、`RawJoinFailure` 和各 Port 签名。 [Native 实现](../../packages/libos/src/pal/native.rs)
- `FATAL_DIAGNOSTIC` 注释区分记录发布者、全局首因和发出 `SIGABRT` 的线程。说明缺席值、未知 TID、两个 errno、重试后保留的 errno，以及运行时 Acquire 整字读取或按目标字节序离线解码。 [诊断布局](../../packages/libos/src/pal/native.rs#L27)
- `mod.rs` 记录致命退场依赖 glibc 2.27 及更新版本的 `abort()` stdio 行为。版本要求由部署环境保证，现有 Linux GNU 64 位编译门控继续排除 musl。 [平台门控](../../packages/libos/src/pal/mod.rs#L38) · [abort(3) 历史](https://man7.org/linux/man-pages/man3/abort.3.html#HISTORY)
- `RawJoin::join` 用同一 Native 段落说明健康期物理回收、熔断后的 detach、POSIX key 析构和 libc 收尾。持锁夹具联合校验等待点符号、`SYS_splice` 与全部六个 syscall 参数，保留既有断言。 [RawJoin](../../packages/libos/src/pal/ports.rs#L178) · [持锁夹具](../../packages/libos/src/pal/fatal_tests.rs)

`rg` 对整个 `native.rs` 查找输出宏、stdio 入口、目标 fd 常量和显式 write 调用，退出 1，零匹配。逐个核查 `libc::syscall` 调用，均用于 futex 或 gettid。致命调用使用 `libc::abort()`，其 stdio 行为按平台说明约束。 [输出扫描与 libc 调用清单](../../.tmp/fix6-native-pal/native-descriptor-audit.log)

首个压力批次第 25 轮发现测试计数读取早于目标线程保存唤醒计数。两个 joiner 可先返回，测试一度读到初始值 0。计数断言移至收到目标发送的 TLS 通知之后，仍要求精确命中两个 joiner。首次批次所有轮次从最终统计中排除。 [首次批次](../../.tmp/fix6-native-pal/pre-refactor/stress-16-001-100.log) · [第 25 轮原始输出](../../.tmp/fix6-native-pal/pre-refactor/stress-16-001-100-rounds.log#L5305)

## 验收

| 项目 | 结果与证据 |
| --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16` | 48/48，退出 0，墙钟 0.316 秒。整命令另受 10 秒监督。预编译日志独立保存。 [用例日志](../../.tmp/fix6-native-pal/pal-targeted.log) · [预编译](../../.tmp/fix6-native-pal/green-build.log) |
| `cargo test -j 16 -p libos` | 145/145，退出 0，墙钟 0.617 秒。长验收用 16 个 Cargo jobs、16 个测试线程及共享 300000 ms deadline，预留最后 1000 ms 清理。 [日志](../../.tmp/fix6-native-pal/libos-full.log) · [进程采样](../../.tmp/fix6-native-pal/libos-full-process.log) |
| `cargo clippy -j 16 -p libos --all-targets` | 退出 0，墙钟 13.639 秒。`src/pal/` 零告警，另有 5 条与第五轮一致的范围外告警。 [日志](../../.tmp/fix6-native-pal/clippy.log) · [进程采样](../../.tmp/fix6-native-pal/clippy-process.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | 首轮在用例输出前超时，退出 124。外部监督器首次采样已逾 10 秒预算，实际 24.056 秒，采到 Node 主线程处于 `R`，I/O pressure `full avg10=21.41`。检查时该 PID 已消失。按原预算复验 3/3，退出 0，墙钟 0.874 秒。 [首轮](../../.tmp/fix6-native-pal/platform-boundary.log) · [首轮进程及 I/O](../../.tmp/fix6-native-pal/platform-boundary-process.log) · [复验](../../.tmp/fix6-native-pal/platform-boundary-retry.log) · [复验进程及 I/O](../../.tmp/fix6-native-pal/platform-boundary-retry-process.log) |
| WASM `cargo check -p libos --target wasm32-unknown-unknown` | 在 `apps/web-wasm` 使用固定 `nightly-2026-09-05`、`CARGO_TARGET_DIR=../../.tmp/fix6-wasm-target`、16 个 Cargo jobs，首次及最终复验均退出 0，分别用时 21.091 和 0.566 秒。有 19 条范围外 Rust 告警及 manifest 告警。 [首次日志](../../.tmp/fix6-native-pal/wasm-check.log) · [首次进程采样](../../.tmp/fix6-native-pal/wasm-check-process.log) · [最终复验](../../.tmp/fix6-native-pal/wasm-check-final.log) |
| PAL 压力测试，16 线程 | 300/300 轮，分为 1–100、101–200、201–300 三个完整批次，各退出 0，分别用时 2.067、2.005、1.976 秒。 [1–100 逐轮](../../.tmp/fix6-native-pal/stress-16-001-100-rounds.log) · [101–200 逐轮](../../.tmp/fix6-native-pal/stress-16-101-200-rounds.log) · [201–300 逐轮](../../.tmp/fix6-native-pal/stress-16-201-300-rounds.log) |
| PAL 压力测试，64 线程 | 1–60 为一个完整批次，60/60 轮，批次退出 0，墙钟 1.176 秒。 [1–60 逐轮](../../.tmp/fix6-native-pal/stress-64-001-060-rounds.log) · [批次概要](../../.tmp/fix6-native-pal/stress-64-001-060.log) |
| 改动文件格式 | 五个 PAL Rust 文件对 `rustfmt --edition 2024 --config skip_children=true --check` 检查通过。 [范围及格式](../../.tmp/fix6-native-pal/scope.log) |

压力测试预先划分四个批次，各用共享 300000 ms deadline，同批最多并行两轮，CPU affinity 限制在 CPU 0–23，每轮预算 9 秒。进程采样验证了并行轮次及测试线程。验收脚本逐轮核对连续编号、相同二进制 SHA-256，以及每轮 48 条通过和退出 0。 [逐轮核对](../../.tmp/fix6-native-pal/stress-verified.log) · [16 线程进程采样](../../.tmp/fix6-native-pal/stress-16-001-100-process.log) · [64 线程进程采样](../../.tmp/fix6-native-pal/stress-64-001-060-process.log)

## 遗留与交付

- Native 实跑环境为 x86_64 GNU Linux、glibc 2.43。glibc 2.27 下限依据 `abort(3)` 的 glibc 行为记录，本轮实跑以宿主版本为准。WASM 验收覆盖编译。持锁用例依赖 procfs 和真实 `futex_waitv`。 [平台门控](../../packages/libos/src/pal/mod.rs#L38) · [结束环境](../../.tmp/fix6-native-pal/environment-end.log)
- 诊断槽是进程内记录，独立于全局首因。宿主调试器可以读停稳进程的完整快照，测试以 Acquire 读取。Native PAL 的产品接线处于骨架阶段。 [平台接线说明](../../packages/libos/src/pal/mod.rs#L21)
- 本轮修改五个 PAL 文件和本报告。已有 tracked diff 与接手快照逐字节一致。平台守卫脚本、`clock.rs`、`generic_library_quality.rs` 和 `terminology_guard.rs` 保持接手时的状态。按简报交由 Claude 独立复核及处理 Git 写操作。 [完整 diff](../../.tmp/fix6-native-pal/implementation.diff) · [PAL diff](../../.tmp/fix6-native-pal/pal.diff) · [范围核对](../../.tmp/fix6-native-pal/scope.log) · [开始环境](../../.tmp/fix6-native-pal/environment-start.log) · [结束环境](../../.tmp/fix6-native-pal/environment-end.log)
