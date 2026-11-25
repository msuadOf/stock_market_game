# LibOS Step 0a 机制验证报告

## 结论

**机制可行。19 个 Chromium 场景与 5 条 Native 契约各有一次受 deadline 监督的通过记录。** 同一工作树的整批运行仍受 Chromium 启动或进程清理超时影响，单次全绿未确认。G2、G3 和 G4 按逐项实测结论判定。

建议继续验证 **R + C**。R 已证明可稳定复用物理槽。后续继续使用 R 的前提是，把需要逻辑线程边界的状态放入 `LocalKey`，并审查依赖使用的 std 与 wasm-bindgen TLS。C 在两档主线程忙循环内都能处理扩池请求。保留 S 作为需要隔离物理 Worker TLS 时的选择。

| 用例 | 判定 | 验证结果与原始证据 |
| --- | --- | --- |
| A1 | 通过 | R/S 的串行与 16 路并发均完成并释放 1000 个 Tcb。R 峰值 16，S 峰值 17（16 个备用槽 + Root），Canary 损坏 0。 [A1-R-serial.json](../../.tmp/libos-step0-20261123/logs/A1-R-serial.json)、[A1-R-parallel.json](../../.tmp/libos-step0-20261123/logs/A1-R-parallel.json)、[A1-S-serial.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A1-S-serial.json)、[A1-S-parallel.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A1-S-parallel.json) |
| A2 | 通过 | Root 同步提交并立即进入屏障，102 个任务全部到齐并完成 join。R+M、S+M、R+C 均扩至 103 个池内 Worker。 [A2-R-M.json](../../.tmp/libos-step0-20261123/logs/A2-R-M.json)、[A2-S-M.json](../../.tmp/libos-step0-20261123/logs/A2-S-M.json)、[A2-R-C.json](../../.tmp/libos-step0-20261123/logs/A2-R-C.json) |
| A3 | 通过 | M/C 在 50ms 和 200ms 忙循环中均完成 102 个 join。两档中 M 都在忙循环结束后开始扩池，C 都在忙循环内开始扩池。 [A3-M-50.json](../../.tmp/libos-step0-20261123/logs/A3-M-50.json)、[A3-M-200.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A3-M-200.json)、[A3-C-50.json](../../.tmp/libos-step0-20261123/logs/A3-C-50.json)、[A3-C-200.json](../../.tmp/libos-step0-20261123/logs/A3-C-200.json) |
| A4 | 通过，panic count 与 Mutex poison 不可测 | R 检出三项残留，S 的对应三项均无残留。 [A4-R.json](../../.tmp/libos-step0-20261123/logs/A4-R.json)、[A4-S.json](../../.tmp/libos-step0-20261123/logs/A4-S.json) |
| A5 | 通过 | 1000 个逻辑线程各验证了一组逆序析构，其中 1 个通过 drop handle detach。 [A5.json](../../.tmp/libos-step0-20261123/logs/A5.json) |
| A6 | 通过 | 16 个实例的 `__stack_pointer`、`__tls_base` 各自互异。各 Worker 在实际影子栈完成 1MiB 图案写入和校验。 [A6.json](../../.tmp/libos-step0-20261123/logs/A6.json) |
| A7 | 通过 | R/S 均收齐 102 个 Aborted，Root join 协调者也得到 Aborted。各自只有 1 个 Poisoned 槽，退出后 active/pending 为 0、103 个 Tcb 全部释放。 [A7-R.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A7-R.json)、[A7-S.json](../../.tmp/libos-step0-20261123/logs/A7-S.json) |
| A8 | 通过 | 真实 TTL 300ms，池回到 16。1000 次到期 CAS，995 次分派先取得槽、5 次退休先取得槽。1000 个任务全部 join，损失 0。 [A8.json](../../.tmp/libos-step0-20261123/logs/targeted-a8-pass/A8.json) |
| A9 | 通过 | 主线程调用 join 和 futex wait 均返回 `BlockingForbiddenOnHostMainThread`，`Atomics.wait` 实际调用 0 次。 [A9.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A9.json) |
| N1、N2、N5、N7、N8 | 通过 | 分别验证 Native 串行/并发 join、102 个阻塞线程、逆序析构及 detach、panic 扇出、线程退出与提交交错。 [native.log](../../.tmp/libos-step0-20261123/logs/native.log) |
| N3、N4、N6、N9 | 不可测 | 本次 Native 对照只规定 N1、N2、N5、N7、N8。主线程限制、Worker 复用 TLS 与 WASM 多实例引导由浏览器场景验证。 |

## 复验与工具链

运行 `node spikes/libos-step0/run-0a.mjs`。仓库的进程外 supervisor 用共享 300000ms 监督整批，保留最后 1000ms 清理。Chromium 每个场景单独受 10000ms 进程树 deadline 监督，Native 用 `cargo test --test-threads=16` 在同一 10000ms 上限内执行五条测试。Cargo 编译显式使用 `-j 16`。浏览器场景串行隔离，各自内部使用多个 Worker。

实际编译用了 stable Rust 1.96.1（`31fca3adb`）、`nightly-2026-09-05`（`0ed41eb41`）和 `-Zbuild-std=core,std`，crate 与 CLI 的 wasm-bindgen 均为 0.2.93。沿用产品的 wasm32 rustflags。独立 crate 采用 Rust 2021 edition，因为 0.2.93 生成的 extern 代码在 2024 edition 的初次编译被拒绝。Playwright 1.63.0 启动锁定的 Chromium 1243。 [versions.json](../../.tmp/libos-step0-20261123/logs/versions.json), [wasm-build.log](../../.tmp/libos-step0-20261123/logs/wasm-build.log), [wasm-bindgen.txt](../../.tmp/libos-step0-20261123/logs/wasm-bindgen.txt), [wasm-preflight-build.log](../../.tmp/libos-step0-20261123/logs/wasm-preflight-build.log)

每次按参考实验采样至少 10 秒的 `/proc/stat`，在可用掩码内按 idle+iowait 占比取 16 个逻辑 CPU。最后一批的 `taskset` 掩码为 `25,26,46,53,66,67,68,70,71,73,75,79,89,97,100,110`。每个场景记录实际 Chromium argv、COOP/COEP、Chromium / renderer 进程采样和 CPU affinity。使用 `--disable-dev-shm-usage`，用 `/proc/<pid>/fd/<fd>` 缩短临时目录的别名。真实目录在 worktree 的 btrfs 卷中。 [cpu-selection.json](../../.tmp/libos-step0-20261123/logs/cpu-selection.json), [preflight.txt](../../.tmp/libos-step0-20261123/logs/preflight.txt), [host-io.txt](../../.tmp/libos-step0-20261123/logs/host-io.txt)、[A6.json](../../.tmp/libos-step0-20261123/logs/A6.json)

最终判定采用完整批次及定向重跑的逐项通过记录。各 JSON 自带 CPU 掩码。最近整入口及早期预检失败均保留原始记录。 [batch-final-entry.log](../../.tmp/libos-step0-20261123/logs/batch-final-entry.log), [batch-final-entry.exit](../../.tmp/libos-step0-20261123/logs/batch-final-entry.exit), [batch-preflight-timeout.log](../../.tmp/libos-step0-20261123/logs/batch-preflight-timeout.log), [batch.json](../../.tmp/libos-step0-20261123/logs/batch.json), [batch.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/batch.json), [batch.json](../../.tmp/libos-step0-20261123/logs/targeted-a8-pass/batch.json)

早期运行保存了 Native 的未实现编译错误和 A6 的红断言。浏览器曾在启动或关闭路径触发 deadline。一次 A7 已完成故障扇出，但协调者的测点留在自己的 JS 实例，Root 结果缺少这些字段，随后改用共享的 Rust 原子计数记录。A8 的自由调度批次曾超限，最终保留真实 TTL 并用同步门限制同时换槽数量。浏览器用例通过进程管道回传结果，父 supervisor 负责确认进程树退出。 [native-red.log](../../.tmp/libos-step0-20261123/logs/native-red.log), [a6-red.log](../../.tmp/libos-step0-20261123/logs/a6-red.log), [first-browser-attempt.json](../../.tmp/libos-step0-20261123/logs/first-browser-attempt.json), [A7-R.json](../../.tmp/libos-step0-20261123/logs/diagnostic-second/A7-R.json), [A8.log](../../.tmp/libos-step0-20261123/logs/diagnostic-fourth/A8.log), [A8.log](../../.tmp/libos-step0-20261123/logs/diagnostic-sixth/A8.log), [batch.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/batch.json)

最近一次整批为 13/19 个 Chromium 场景通过，Native 5/5。该批超时场景为 A8、A1-S-serial、A1-S-parallel、A3-M-200、A7-R、A9，逐项通过证据见上表。启动或清理时段可见 btrfs 卷 I/O 压力，报告保留这些外部 deadline 失败。整批复验可在 I/O 压力回落后使用同一入口和锁定工具链。定向复验可在入口命令后附场景名。 [最近整批原始记录](../../.tmp/libos-step0-20261123/logs/batch.json)

## R/S 观测与实现规模

A1 每条记录 1000 个非正式的 spawn → 闭包入口延迟样本。补池跟随度由该任务使用的 Worker 是否在提交之后首次就绪来量化。

| 模式与场景 | p50 / p95 / 最大 ms（非正式） | 提交后首次就绪 | 执行过任务的不同 Worker | 注册峰值 / 累计创建 | 证据 |
| --- | ---: | ---: | ---: | ---: | --- |
| A1-R-serial | 0.005 / 0.010 / 0.380 | 0/1000 | 1 | 16 / 16 | [A1-R-serial.json](../../.tmp/libos-step0-20261123/logs/A1-R-serial.json) |
| A1-R-parallel | 0.045 / 0.095 / 2.950 | 0/1000 | 16 | 16 / 16 | [A1-R-parallel.json](../../.tmp/libos-step0-20261123/logs/A1-R-parallel.json) |
| A1-S-serial | 4.065 / 7.900 / 36.990 | 973/1000 | 1000 | 17 / 1017 | [A1-S-serial.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A1-S-serial.json) |
| A1-S-parallel | 64.005 / 83.530 / 107.570 | 984/1000 | 1000 | 17 / 1017 | [A1-S-parallel.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A1-S-parallel.json) |

R 的 16 路 A1 让 Root 临时把自己的第 16 个物理槽借给普通 Tcb，使用屏障证明 16 个任务在同一批都已到达。S 单独保留 Root，备用池最终回补到 16 个，1000 个实际执行者各自运行一次并退出。峰值按宿主登记的 Worker 数计；原始 JSON 另有 Chromium 线程采样。

| 对照 | LoC | 状态数与行为 |
| --- | --- | --- |
| R | 共享运行时代码 1077 物理行。复用专属执行语句 1 行 | Tcb 4 状态、WorkerSlot 6 状态。任务结束后发布 Idle，溢出槽在 TTL 到期尝试 Retiring |
| S | 与 R 共用上述 1077 行。专属分支 5 物理行 | Tcb 4 状态、WorkerSlot 6 状态。每个执行槽成功运行一次后进入 Retiring，异步补位。复用路径与退出路径共用 Fault Port |
| M | 共享宿主文件的 128 行本体，Window 适配在页面里创建并启动宿主 | 3 个宿主登记阶段：Starting、已确认就绪、Removed。主线程同时负责 UI 事件和 Worker 生命周期消息 |
| C | 共用 128 行宿主本体，加 25 行 Control Worker 入口，另有页面消息适配 | 相同的 3 个登记阶段，外加 Control 的 3 个生命周期阶段：启动、运行、关闭。页面经 start/run/stats/close 消息访问 Control |

LoC 用文件物理行计，1077 行由 `lib.rs`、`wasm.rs`、`native.rs`、`worker.mjs`、`pool-host.mjs` 合计，含 R/S、M/C 两侧分支与最小探针入口。场景、断言和 runner 单独计。加入 R/S、M/C 和恢复探针后，运行时代码超过了原简报约 500–900 行的估计。WorkerSlot 六态含 Dormant、IdleSleeping、AssignedDirect、AssignedReady、Retiring、Poisoned。Tcb 四态为 Queued、Running、Completed、Aborted。

## 故障和缩容的边界

- A7-R 的 trap → Root join 返回为 2.750ms（非正式，门槛 100ms）。Poisoned 是槽 104。恢复栈帧地址 44498275 落在专用 4KiB 紧急栈 [44494192, 44498288)。 [A7-R.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A7-R.json)
- A7-S 的 trap → Root join 返回为 4.845ms（非正式，门槛 100ms）。Poisoned 是槽 104。恢复栈帧地址 44498259 落在专用 4KiB 紧急栈 [44494176, 44498272)。 [A7-S.json](../../.tmp/libos-step0-20261123/logs/A7-S.json)
- A8 先做一次无测试门的真实缩容，再用 5 批、每批 200 个溢出槽覆盖 1000 次 CAS。每个槽先以真实 300ms TTL 等到超时。每批先放开一个退休候选，其余槽在新 spawn 提交后放行。偶数轮先确认候选槽已退休，奇数轮允许候选槽与提交并跑。每个新任务按返回值验证，任务全收齐后池再次回到 16。 [A8.json](../../.tmp/libos-step0-20261123/logs/targeted-a8-pass/A8.json)
- 故障场景覆盖 `unreachable` 和 Native 的 `panic`。小样每个 World 仅登记一个活动屏障，PendingQueue 使用短临界区，槽表为 4096 个不复用的 ID。持有任意共享锁时的 trap、确实写坏共享内存后的恢复、以及连续长时运行的资源回收仍需单独验证。

`cargo fmt --check`、Node 和 shell 语法检查均通过。小样独立于业务 workspace，源代码位于 [spikes/libos-step0](../../spikes/libos-step0/)，复用已安装的 Playwright 及仓库 supervisor。无 A 股交易规则、单位或持久化契约变动。简报授权 Codex 直接实施，单独的独立复核留给本轮终审。

## G2　Worker 复用与 TLS

| A4 观测项 | R 中 B 看到 A 的残留 | S 中 B 看到 A 的残留 | 观测值 |
| --- | --- | --- | --- |
| std `thread_local! Cell` | 是 | 否 | B 分别读到 73、0 |
| std `thread::current().id()` 缓存 | 是 | 否 | R 的 A/B 为同一物理槽、同一 std ThreadId。S 的 A/B 物理槽与 std ThreadId 均不同 |
| wasm-bindgen `intern` 的 TLS 缓存 | 是 | 否 | `externref_heap_live_count()` 顺序为 A 前 → A 后 → B。R 为 0 → 1 → 1，S 为 0 → 1 → 0 |
| panic count、`panicking()`、Mutex poison | 不可测 | 不可测 | 两组正常路径的 A/B `panicking()` 均为 false。WASM 使用 `panic=abort`，Rust 无法从被捕获的 panic 返回，因而无法测其后的计数及 poison |

R 把 A/B 定向到同一个 Worker，S 为 A/B 分别使用新逻辑任务各自的一次性 Worker。A5 的 `TlsTable` 随 Tcb 生命周期，组内两个析构器按后注册先执行。0.2.93 的 `__wbindgen_thread_destroy` 回收栈与 TLS 内存块，对 std 的 TLS 值析构未提供保证。 [A4-R.json](../../.tmp/libos-step0-20261123/logs/A4-R.json)、[A4-S.json](../../.tmp/libos-step0-20261123/logs/A4-S.json)、[A5.json](../../.tmp/libos-step0-20261123/logs/A5.json)、[threads-xform-0.2.93.rs](../../.tmp/libos-step0-20261123/logs/threads-xform-0.2.93.rs)

## G3　扩池宿主 M/C

以下耗时均为**非正式观测**。从第 17 次 spawn 的入口到第 102 个任务到达，由对齐到 Window `timeOrigin` 的 Worker 时钟采集。首次扩池按宿主开始处理并实际补充 Worker 的 `GrowTo` 计算。

| 用例 | 模式 | 第 17 次 spawn → 齐员 ms | 忙循环内开始扩池 | 忙结束 → 首次扩池 ms | 忙结束 → 齐员 ms | 原始证据 |
| --- | --- | ---: | --- | ---: | ---: | --- |
| A2 | A2-R-M | 345.350 | — | — | — | [A2-R-M.json](../../.tmp/libos-step0-20261123/logs/A2-R-M.json) |
| A2 | A2-S-M | 361.545 | — | — | — | [A2-S-M.json](../../.tmp/libos-step0-20261123/logs/A2-S-M.json) |
| A2 | A2-R-C | 340.330 | — | — | — | [A2-R-C.json](../../.tmp/libos-step0-20261123/logs/A2-R-C.json) |
| A3 | A3-M-50 | 434.580 | 否 | 0.095 | 384.955 | [A3-M-50.json](../../.tmp/libos-step0-20261123/logs/A3-M-50.json) |
| A3 | A3-C-50 | 378.025 | 是 | -49.085 | 328.915 | [A3-C-50.json](../../.tmp/libos-step0-20261123/logs/A3-C-50.json) |
| A3 | A3-M-200 | 583.820 | 否 | 0.135 | 384.445 | [A3-M-200.json](../../.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A3-M-200.json) |
| A3 | A3-C-200 | 328.355 | 是 | -199.790 | 128.570 | [A3-C-200.json](../../.tmp/libos-step0-20261123/logs/A3-C-200.json) |

C 在独立 Control Worker 里处理 `GrowTo`、创建嵌套 DedicatedWorker 和管理 MessagePort。C 的 103 个执行池 Worker 之外另有 1 个 Control Worker。两种宿主都通过同一 `WorkerPoolHost` 实现，Control 只通过共享内存原子读取需求并处理消息。

## G4　wasm-bindgen 多实例引导

Window 先创建共享 Memory 的首实例。16 个 Worker 使用同一 module 与 Memory，调用生成的 `initSync({ module, memory, thread_stack_size })`。A6 的动态栈使用 2MiB，给 1MiB Rust 栈图案和调用帧留空间。实例化完成后采到的初始栈顶范围为 18874592–50335104，TLS base 范围为 18874608–50335112。16 个栈分配区间互不重叠，TLS base 位于这些栈之外。各 Worker 写完图案后同时停在屏障，随后校验，Canary 与图案全部完好。

生成的 threads-xform 已满足小样的引导要求。A6 记录的是 `__wbindgen_start` 完成后的首次观测值。动态栈由生成产物分配，未使用自定义裸入口。 [A6.json](../../.tmp/libos-step0-20261123/logs/A6.json)、[threads-xform-0.2.93.rs](../../.tmp/libos-step0-20261123/logs/threads-xform-0.2.93.rs)
