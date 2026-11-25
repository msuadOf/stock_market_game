# LibOS Step 0a 修复与复跑报告（2026-11-24）

## 结论

六项 Chromium 场景在可写 worktree 中各执行了 3 轮，**16/18 通过**。两次失败均发生在 A1-S-parallel 进入页面之后，其中第三轮在清理截止时仍未确认进程树终态。Native 从 Cargo 入口复跑 **20/20 轮通过**，每轮通过 5 条契约。本报告记录实施与实测结果，独立复核待办。 [Chromium 批次记录](../../.tmp/libos-step0-20261123/rerun-20261124/logs/batch.json) · [Native 20 轮记录](../../.tmp/fix-step0a/native-20/summary.json)

| 简报事项 | 状态 | 结果 |
| --- | --- | --- |
| A8 真实 TTL 与逐槽 CAS | 已修 | 无同步门的真实 TTL 路径每轮完成 1000 个任务，池从 33 缩回 16。另有 8 个分片，每片 125 次双方均到达同步点的试验。三轮均观测到两种胜势，丢失和重复执行均为 0。 |
| A3-C 与 A3-M 扩池断言 | 已修 | 两组均必须提供非空 `growEvents`，并核对首个 Worker 的登记时刻。C 的两个忙循环档位通过定向实测，M 的 200ms 档三轮均通过。迟扩池和缺失事件的错误夹具已验证。 |
| 六项各三轮复跑与测点 | 复跑已完成，场景部分通过 | 18 次均有独立的日志和诊断。A1-S-parallel 通过 1/3。 |
| Native 从 Cargo 入口复跑 | 已完成 | N1、N2、N5、N7、N8 共 100 个契约结果全部通过。N3、N4、N6、N9 简报未要求。 |
| A9 三层证据与反向验证 | 已补齐 | Chromium 三轮均返回两项结构化拒绝和 0 次 JS `Atomics.wait`。独立 Node 受控入口令 `canBlock()` 返回 `true`，WASM futex guard 如预期失效。 |
| Profile 清理边界与错误保留 | 已入账 | 历史及本轮 profile 目录作为现场证据保留。凭据写入与清理失败附带原始运行错误。 |
| LoC 口径 | 已更正 | S 的五行仅对应旧版 `execute` 局部，完整 S 模式涉及 Rust Worker 循环、JS 宿主与页面。 |

| 场景 | 第 1 轮 | 第 2 轮 | 第 3 轮 | 通过 |
| --- | --- | --- | --- | --- |
| A8 | 通过 | 通过 | 通过 | 3/3 |
| A1-S-serial | 通过 | 通过 | 通过 | 3/3 |
| A1-S-parallel | 页面未返回，最后 912/1000 次 join | 通过 | 页面未返回，最后 800/1000 次 join，清理截止时终态未确认 | 1/3 |
| A3-M-200 | 通过 | 通过 | 通过 | 3/3 |
| A7-R | 通过 | 通过 | 通过 | 3/3 |
| A9 | 通过 | 通过 | 通过 | 3/3 |

## 红绿日志与机制证据

先运行 5 条新的断言层回归用例。旧版全部为红，其中 A3-C 迟扩池、缺失扩池事件和 A8 旧计数均触发 `Missing expected exception`。更新断言后 5/5 通过，同一组测试覆盖了 M 与 C 的正向时间区间、M 在忙循环结束点登记的边界、CAS 分片计数失配和任务重复执行。Node case 与整条测试命令分别受 10000ms 上限约束。 [红灯日志](../../.tmp/fix-step0a/assertions-red.log) · [绿灯日志](../../.tmp/fix-step0a/assertions-green.log) · [回归用例](../../spikes/libos-step0/assertions.test.mjs)

**A8。** 真实 TTL 路径使用常规 Worker 池，共有 1000 个任务完成并逐一核对 join 返回值，空闲溢出槽按 300ms TTL 退出。独立竞态分片由 Root 和 8 个池内 Worker 执行，候选使用同一 `WorkerSlot` 类型和与池共用的 `try_assign`、`try_retire` CAS。每次试验使用独立候选槽，双方均登记已到达后即可各自执行 CAS，到达顺序交替。WASM 共享内存中的原子计数直接累计双方 CAS 的胜败。分派胜时由同一槽直传测试载荷，退休胜时由正常 `spawn` 重新提交该载荷。每份载荷有独立执行计数和返回值校验。探针候选槽在 `IdleStack` 外，覆盖槽级原子竞争。真实 Worker 的 TTL 与完整任务路径由同一场景的无门阶段覆盖。 [实现](../../spikes/libos-step0/src/scenarios.rs#L340) · [三轮 A8 凭据](../../.tmp/libos-step0-20261123/rerun-20261124/logs/batch.json)

| 正式轮次 | 双方均到达的试验数 | 分派胜 | 退休胜 | 丢失 | 重复执行 | TTL 路径 join | 池峰值 → 缩容后 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| [1](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-01/A8.json) | 1000 | 527 | 473 | 0 | 0 | 1000 | 33 → 16 |
| [2](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-02/A8.json) | 1000 | 508 | 492 | 0 | 0 | 1000 | 33 → 16 |
| [3](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-03/A8.json) | 1000 | 524 | 476 | 0 | 0 | 1000 | 33 → 16 |

**A3。** 核对第一个实际登记新增 Worker 的事件 `atMs`。C 的登记方在 Control Worker，以 `performance.timeOrigin - Window timeOrigin + performance.now()` 对齐 Window 忙循环区间。M 的登记发生在 Window，直接使用同一时间轴上的 Window 时钟。两组还保存了发起 `GrowTo` 的 Worker 对齐时间 `requestedMs`，用于区分 Worker 发出请求与宿主实际扩池。表中数据为非正式机制观测。

| 场景 | 忙循环区间（ms） | 首次登记（ms） |
| --- | --- | ---: |
| [A3-C-50](../../.tmp/fix-step0a/browser-check/logs/round-01/A3-C-50.json) | 165.125–215.190 | 165.840 |
| [A3-C-200](../../.tmp/fix-step0a/browser-check/logs/round-01/A3-C-200.json) | 132.010–332.050 | 133.110 |
| [A3-M-50](../../.tmp/fix-step0a/browser-check/logs/round-01/A3-M-50.json) | 129.140–179.150 | 179.535 |
| [A3-M-200 第 1 轮](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-01/A3-M-200.json) | 167.590–367.610 | 368.345 |
| [A3-M-200 第 2 轮](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-02/A3-M-200.json) | 150.100–350.155 | 351.115 |
| [A3-M-200 第 3 轮](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-03/A3-M-200.json) | 155.645–355.665 | 356.220 |

**A9。**

- Chromium 的 Window 上，join 与 futex wait 分别返回 `BlockingForbiddenOnHostMainThread`。 [第 1 轮](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-01/A9.json) · [第 2 轮](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-02/A9.json) · [第 3 轮](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-03/A9.json)
- Chromium 替换了 Window 上的 JS `Atomics.wait`，三轮调用计数均为 0。该计数的观察范围是 JS 方法。 [Window 探针](../../spikes/libos-step0/page.mjs#L68)
- 正式产物反汇编中，`main_wait_probe` 的 `canBlock()` 为 `false` 时，分支跳过 `memory.atomic.wait32`。在两份独立 artifact 副本中，Node 正向入口返回 `join=1, futex=1, jsWaitCalls=0`。受控入口仅改变 JS 的 `canBlock()` 为 `true`，运行零超时 futex，得到 `futex=0, jsWaitCalls=0`，原 guard 断言按预期失败，退出码 1。受控入口和正式入口使用相同 WASM 与 glue 的字节副本，正式路径的 SHA-256 一并留存。 [反汇编](../../.tmp/fix-step0a/a9-guard/main_wait_probe.wat) · [入口差异](../../.tmp/fix-step0a/a9-guard/control.diff) · [正向记录](../../.tmp/fix-step0a/a9-guard/formal.log) · [反向记录](../../.tmp/fix-step0a/a9-guard/control.log) · [SHA-256](../../.tmp/fix-step0a/a9-guard/sha256.txt)

## 复跑环境与失败形态

开工时 I/O PSI 的 `full avg10=9.00`、`some avg10=9.06`。正式批次每个场景执行前、执行中按 250ms 采样，并在结束证据收集时再采样。每条诊断保存宿主时间、页面进度、原始 PSI 的 `avg10/60/300` 和累计停顿时间、Chromium PID 身份、机制阶段与 supervisor 的终态。A7 的诊断还记录屏障、trap、恢复与 Aborted join，A1-S 和 A7 记录宿主排空等待。原始浏览器日志保存 Chromium argv 与执行中进程采样，成功凭据另含完整 CPU affinity 和线程采样。 [开工记录](../../.tmp/fix-step0a/host-before.txt) · [复跑原始目录](../../.tmp/libos-step0-20261123/rerun-20261124/logs/) · [批次 stdout](../../.tmp/fix-step0a/rerun-20261124.stdout.log)

| 失败类别 | 次数 | 证据 |
| --- | ---: | --- |
| Chromium 启动或新建上下文超时 | 0 | 18 次均进入 `scenario`。 |
| 进入页面后未返回 | 2 | A1-S-parallel 第 1 轮最后观测 `a1-spawn-join` 912/1000，触发外层场景 deadline，supervisor 确认终止。第 3 轮同阶段最后观测 800/1000，页面的 7500ms 等待报错。 [第 1 轮诊断](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-01/A1-S-parallel.diagnostics.json) · [第 3 轮诊断](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-03/A1-S-parallel.diagnostics.json) |
| 清理超时 | 0 个首要失败，1 个次级失败 | 第 3 轮页面超时后执行清理并输出失败凭据，随后触及 supervisor 的 700ms 清理预留截止，进程树终态在该时刻未确认。批次退出后的查验未发现已登记的 Chromium PID 或在可读进程中匹配的活进程；11 个同用户进程的 `environ` 不可读。 [第 3 轮原始日志](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-03/A1-S-parallel.log) · [事后进程检查](../../.tmp/fix-step0a/process-terminal-followup.json) |

两次页面未返回时，最后进度附近相邻 PSI 样本的 `full avg10` 分别为 29.81 和 28.99，采样间隔内 `full total` 分别增加 100.769ms 和 90.092ms。该数据确认同一时间段存在整机 I/O 压力。第 2 轮 A1-S-parallel 在 `full avg10` 33.22–35.50 的采样范围内通过。页面停在 `spawn/join` 内的具体原因仍未确定，现有数据不足以区分机制偶发停滞、Worker churn、调度和 I/O 的贡献。 [第 1 轮日志](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-01/A1-S-parallel.log) · [第 2 轮诊断](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-02/A1-S-parallel.diagnostics.json) · [第 3 轮诊断](../../.tmp/libos-step0-20261123/rerun-20261124/logs/round-03/A1-S-parallel.diagnostics.json)

正式 Chromium 命令如下。批次设置 300000ms 共享 deadline，最后 1000ms 用于清理。单场景设置 10000ms 进程树 deadline，其中 700ms 为清理预留。指定的输出路径须为 worktree `.tmp/` 下的新目录，程序从历史 Cargo cache 复制到独立 target。以历史日志目录作输出的验证收到 `EEXIST`，历史 `batch.json` 前后 SHA-256 相同。 [目录保护日志](../../.tmp/fix-step0a/existing-dir-refused.log) · [历史凭据 SHA-256](../../.tmp/fix-step0a/existing-dir.sha256.txt)

```sh
node spikes/libos-step0/run-0a.mjs \
  --out-dir .tmp/libos-step0-20261123/rerun-20261124 --rounds 3 \
  A8 A1-S-serial A1-S-parallel A3-M-200 A7-R A9
```

正式批次一次运行一个 Chromium 场景，Chromium 绑至 `23,51,54,57,65,66,69,71,72,73,81,91,100,105,111,115`，选中 16 个逻辑 CPU、15 个物理核。A1-S-parallel 第一轮的 renderer 进程在约 7 秒时累计使用 12.46s CPU，采样标有 36 个线程。Rust 构建使用 `-j 16`，工具链保持锁定。Chromium profile 和临时目录均在 worktree 的 btrfs 卷，Chromium 带 `--disable-dev-shm-usage`，继续使用 `/proc/<pid>/fd/<fd>` 短路径。 [选核原始记录](../../.tmp/libos-step0-20261123/rerun-20261124/logs/cpu-selection.json) · [工具版本](../../.tmp/libos-step0-20261123/rerun-20261124/logs/versions.json) · [WASM 构建](../../.tmp/libos-step0-20261123/rerun-20261124/logs/wasm-build.log)

Native 在 Chromium 批次之后单独执行。每轮使用 `cargo +1.96.1 test --locked --offline -j 16 -- --test-threads=16 --nocapture`，由进程外 supervisor 约束在 10000ms 内，20 轮共享 300000ms。契约测试框架每轮报告 0.19–0.24 秒，监督器每轮约 0.41–0.68 秒，20 轮退出码均为 0。N7 的 `注入 panic` 是测试输入，五项结果均为 `ok`。 [Native 命令脚本](../../.tmp/fix-step0a/native-20.mjs) · [Native 原始目录](../../.tmp/fix-step0a/native-20/) · [第 20 轮日志](../../.tmp/fix-step0a/native-20/round-20.log)

## Profile 与改动范围

历史 `profiles/` 的 102 个场景目录、49 个 Chromium profile 和 48 个 Playwright artifacts 目录已核对并保留，便于比对旧证据。正式复跑另有 18 个场景目录，盘点时留有 2 个 Chromium profile 与 1 个 Playwright artifacts 目录。定向批次的 4 个场景目录下没有这两类残留。保留现场目录可让后续复核检查 Chromium 的退出和目录清理。 [盘点结果](../../.tmp/fix-step0a/profile-inventory.txt) · [历史路径清单](../../.tmp/fix-step0a/profiles-before.txt)

旧报告中的 1077 行是当时 `lib.rs`、`wasm.rs`、`native.rs`、`worker.mjs` 和 `pool-host.mjs` 的物理行合计，场景与 runner 单独计。R 的 `publish(id)` 是 `execute` 局部的一行，S 的五行同样仅描述旧版 `execute` 局部。S 模式还涉及 `worker_loop` 的一次性退出、宿主预热基线调整，以及页面等待补位。 [历史 LoC 表](codex-report-step0a-20261123.md)

差异基于本轮读取简报后的原始小样快照。改动范围是小样与本报告，A 股语义、单位和产品契约核对无需引入交易规则变更。验证包括 `cargo fmt --check`、Node 与 shell 语法检查、差异空白检查和上表所列实跑。 [完整 diff](../../.tmp/fix-step0a/step0a-fix.diff) · [变更前小样快照](../../.tmp/fix-step0a/before/)
