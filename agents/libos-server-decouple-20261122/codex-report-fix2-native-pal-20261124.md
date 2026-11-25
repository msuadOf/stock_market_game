# Native PAL 第二次复核修复报告（2026-11-24）

## 结论

Linux x86_64 GNU 的 PAL 定向测试 **26/26 通过**，WASM 编译通过。Node 平台边界命令连续两次耗尽 10 秒预算，按简报停止。`join` 的本地 panic 与已观测的宿主等待时序已修，严格按物理退出时刻裁定的边界仍有缺口。 [定向绿灯](../../.tmp/fix2-native-pal/green-pal.log) · [完整 diff](../../.tmp/fix2-native-pal/implementation.diff)

| 必须修 | 状态 | 红绿证据 |
| --- | --- | --- |
| 1. 排除 musl 与其它 Native 目标 | **已修** | `native`、Native `Platform` 与 `contract_tests` 同时要求 Linux、64 位、GNU。静态检查 9 个目标、各两种 `test` 配置。x86_64 GNU 实跑。未安装 musl Rust 目标，`cargo check` 未验证。 [红灯](../../.tmp/fix2-native-pal/red-target-guards.log) · [绿灯](../../.tmp/fix2-native-pal/green-target-guards.log) · [glibc 探针](../../.tmp/rereview-native-pal/tryjoin-glibc.log) · [musl 探针](../../.tmp/rereview-native-pal/tryjoin-musl.log) |
| 2. `join` 终态优先级 | **部分修复** | `tryjoin` 已确认宿主仍运行时，joiner 恢复后先检查熔断快照，命中即返回 `WorldAborted`。首次探测已退出时保留真实结果。目标提前发布的本地 panic 优先返回 `Panicked`，全局首因继续保留，`cascade` 照常累加。首次探测内部暂停的原始夹具未重跑，该位置仍可能错过物理退出顺序，详见下文。 [先熔断红灯](../../.tmp/fix2-native-pal/red-abort-before-exit.log) · [先退出对照](../../.tmp/fix2-native-pal/red-exit-before-abort-control.log) · [后到 panic 红灯](../../.tmp/fix2-native-pal/red-late-panic.log) · [绿灯](../../.tmp/fix2-native-pal/green-pal.log) |
| 3. 完成通知异常 | **已修** | 目标线程的 `FUTEX_WAKE_PRIVATE` 注入 `EIO` 后，全局发布平台故障。目标已物理退出时的 `join` 和已入队的 joiner 均返回同一 `WorldAborted`，`poll` 返回对应根因。注入钩子仅在 `cfg(test)` 编译。 [退出后红灯](../../.tmp/fix2-native-pal/red-completion-after-exit.log) · [已入队红灯](../../.tmp/fix2-native-pal/red-completion-waiting.log) · [绿灯](../../.tmp/fix2-native-pal/green-pal.log) |

## 接口与行为

- `join` 以当前 Native 裁定轮次的 Acquire 熔断字读数为快照。已有 `EBUSY` 观测时，一旦快照命中熔断即完成判定，句柄交由 detach。首次进入宿主阶段时仍允许一次非阻塞探测，保留已退出目标的结果。原始复核将 joiner 暂停在**首次**进入 `pthread_tryjoin_np`、尚未有 `EBUSY` 观测的位置。本轮红绿用例暂停在已观测 `EBUSY` 的宿主等待阶段。若故障和物理退出都发生在首次探测恢复前，按实现仍可能返回成功。反向地，已有 `EBUSY` 时若物理退出和后续故障同时落入两个观测点之间，快照也无法还原物理先后。这是当前宿主接口缺口，`ports.rs` 的 `join` 承诺与 Carbon §3.4 沿用原文。 [实现](../../packages/libos/src/pal/native.rs#L333) · [原始夹具](../../.tmp/rereview-native-pal/repro.rs#L181)
- Native 在报告入口 panic 和析构 payload 前以 Release 发布本地标志。处理全局取消时用 Acquire 读取该标志，由目标的 `thread_id` 构造本地 `Panicked`。独立故障进程验证后到 panic 在 payload 仍被 gate 阻塞时返回。 [实现](../../packages/libos/src/pal/native.rs#L284) · [绿灯](../../.tmp/fix2-native-pal/green-pal.log)
- 正常结果在完成通知处理结束后写入完成槽。完成字唤醒失败时上报 Native 平台码 `COMPLETION_WAKE_FAILED`，通过熔断字唤醒使用 `futex_waitv` 的等待者。旧内核的单字分支沿用 5 ms 复查期限。两种唤醒都失败时记录两个错误并终止进程，因为无超时等待者已无法保证退场。双故障分支未注入验证。 [实现](../../packages/libos/src/pal/native.rs#L485)
- `is_finished` 文档明确区分入口完成、TLS 析构和宿主退出。`size + page_size` 中间值溢出由 PAL 返回 `InvalidStackSize`，保留原请求值，新增最高可页对齐值的覆盖。 [端口文档](../../packages/libos/src/pal/ports.rs#L181) · [栈校验](../../packages/libos/src/pal/native.rs#L410)
- procfs 夹具在建 gate 前探测 `/proc/thread-self/syscall`。探测线程时保留 I/O 错误和 errno，主要等待夹具先放行或发出通知并完成可行的回收，再断言探测结果。隔离 runner 并行读取 stdout 和 stderr，保留 5 秒子进程上限和准确执行一条用例的断言。普通环境随定向测试验证，屏蔽 procfs 或拒绝线程间读取的环境未重跑。 [夹具](../../packages/libos/src/pal/contract_tests.rs#L21)
- 保留 512 KiB 根因槽。它支持完整 `u16` 码域和 `u64` 线程 ID，同时保持单次发布。当前码域尚未收敛，缺少需要缩小的容量或内存预算证据，暂不建议缩小。接线前可在明确码表范围后再评估。 [根因槽](../../packages/libos/src/pal/native.rs#L16)

范围限于私有 PAL 与本报告。现有沪深 A 股交易、撮合、结算、行情和存档路径未接入本批实现。接手前的 tracked diff 与收尾时逐字节一致。 [接手状态](../../.tmp/fix2-native-pal/status-before.log) · [收尾状态](../../.tmp/fix2-native-pal/status-after.log)

## 验收与阻塞

| 命令 | 结果 |
| --- | --- |
| `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`，预编译后加 10 秒进程树 deadline | **26/26**，测试体 0.02 s。 [绿灯](../../.tmp/fix2-native-pal/green-pal.log) |
| `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs` | **连续两次超时**。监督器均确认直接子进程关闭。两次输出仅有测试文件级失败，无单条用例结果。首轮与 WASM 编译并行，第二轮在编译结束后单独运行。 [首轮](../../.tmp/fix2-native-pal/platform-boundary-first.log) · [第二轮](../../.tmp/fix2-native-pal/platform-boundary.log) |
| WASM 固定 `nightly-2026-09-05`，`CARGO_TARGET_DIR=../../.tmp/fix2-wasm-target`，`cargo check -p libos --target wasm32-unknown-unknown` | **退出 0**，编译用 16 个 Cargo jobs，28.62 s。共有 19 条现有库告警，日志无 `src/pal/` 告警。 [WASM 日志](../../.tmp/fix2-native-pal/wasm-check.log) |
| `cargo test -j 16 -p libos`，共享 300000 ms deadline | **未运行**。 |
| `cargo clippy -j 16 -p libos --all-targets` | **未运行**，`src/pal/` 零 Clippy 告警未验证。 |
| PAL 压测 300 轮（16 线程）与 60 轮（64 线程） | **未运行**，没有失败数统计。 |

开始时 128 个逻辑核，负载 15.97 / 29.00 / 33.97，I/O pressure `some avg10=0.95`、`full avg10=0.94`。停止时负载 21.34 / 29.85 / 28.46，`some avg10=15.61`、`full avg10=14.94`。已有日志不能确定 Node 超时的根因。后续可在主机 I/O 较低时按同一预算复验，或先定位平台脚本实际耗时的文件遍历，再补全未运行验收。严格物理时序可先用原始夹具复核剩余竞态，再评估能在宿主侧将退出与故障排序的机制。 [开始环境](../../.tmp/fix2-native-pal/initial.log) · [停止环境](../../.tmp/fix2-native-pal/stop-environment.log)

静态目标检查首次读取多行 `cfg` 时解析失败，修正临时检查器后得到绿灯。aarch64 仅核对目标选择，Native 原生行为未验证。Browser 此次仅编译。 [解析失败](../../.tmp/fix2-native-pal/green-target-guards-parser.log)

## 交付

- [本轮完整 diff，含报告](../../.tmp/fix2-native-pal/implementation.diff)
- [本轮 PAL 源码 diff](../../.tmp/fix2-native-pal/pal.diff)
- [PAL 接手基线](../../.tmp/fix2-native-pal/before/) · [红灯源码快照](../../.tmp/fix2-native-pal/red-source/)

按简报由 Codex 实施，独立复核和 Git 写操作留给 Claude。
