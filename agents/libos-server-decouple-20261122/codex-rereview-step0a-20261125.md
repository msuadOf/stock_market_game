# LibOS Step 0a 第二次独立复核（2026-11-25）

**暂不进入 Step 0b，暂不提交 Step 0a 修复。** 独立 Chromium 复跑 9/14 通过。A1-S-parallel 为 3/5，一轮启动超时，一轮再次出现页面内停滞，最后确认 112/1000 次 join。构建与测试保持锁定工具链和原 deadline。Native 20/20 轮通过。G2 仅部分满足，G3 和 G4 可在各自的小样范围内关闭。 [逐轮原始记录](../../.tmp/rereview-step0a-20261125/browser-summary.json) · [Native 证据](../../.tmp/rereview-step0a-20261125/native/summary.json)

## 必须修

- **定位 S 的 16 路换槽停滞。** `scenarios.rs:55` 到 `scenarios.rs:102` 的进度只能定位到批量 spawn/join。新第 2 轮在 112 次 join 后失去进度，历史两轮也在这一阶段失败。`wasm.rs:277` 的 pending 提交、`worker.mjs:76` 的退出和 `pool-host.mjs:88` 的补位是应优先加测点的边界。用同一入口和 deadline 保留每个失败批次的槽、队列、屏障和 Worker 生命周期状态，以便区分夹具与机制。复核通过前继续将 S 标为未稳定。 [A1 场景](../../spikes/libos-step0/src/scenarios.rs#L55) · [待执行队列](../../spikes/libos-step0/src/wasm.rs#L277) · [Worker 退出](../../spikes/libos-step0/worker.mjs#L76) · [宿主补位](../../spikes/libos-step0/pool-host.mjs#L88) · [失败原始日志](../../.tmp/rereview-step0a-20261125/browser-02/logs/round-01/A1-S-parallel.log)

## 建议修

- **分别记录 profile 清理和进程树终态。** `run-0a.mjs:274` 依赖 Playwright 退出钩子，强制终止时可能留下目录。当前诊断能标注进程树未确认，目录清理结果需要事后盘点。建议对每个场景记录实际保留的目录与原因，保留首错和次错，区分有意保存与清理未完成。 [入口清理](../../spikes/libos-step0/run-0a.mjs#L274) · [逐目录盘点](../../.tmp/rereview-step0a-20261125/profile-inventory.json)
- **使扩池时间字段与登记粒度一致。** `pool-host.mjs:78` 的 `atMs` 在整次 `reconcile` 返回后记录。已验证的 A3 观测中，首批只登记一个 Worker。若日后首批可登记多个 Worker，应明确字段表示批次完成，或单独记录第一个新增 Worker 的登记时刻供断言使用。 [计时实现](../../spikes/libos-step0/pool-host.mjs#L78) · [断言](../../spikes/libos-step0/assertions.mjs#L50)

## 可接受

- **A8 的槽级竞争与真实 TTL 各有可验收证据。** 两轮成功都核对 1000 个可竞争槽，两种 CAS 胜势均出现，载荷计数恰好一次。启动失败仍计入第三轮。 [同槽争抢与载荷校验](../../spikes/libos-step0/src/scenarios.rs#L340) · [真实 TTL 路径](../../spikes/libos-step0/src/scenarios.rs#L425)
- **A3 关键断言与 A9 分层证据成立。** A3 的持续时间、首个登记和非空事件由当前断言验证，改变实际凭据可触发错误。A9 的 0 次计数限定在 Window JS 方法，WASM guard 由分支与反向入口独立验证。 [A3/A9 断言](../../spikes/libos-step0/assertions.mjs#L46) · [A3 错误夹具日志](../../.tmp/rereview-step0a-20261125/fixture-verification-02.log) · [A9 反向日志](../../.tmp/rereview-step0a-20261125/a9-guard/control.log)

## 1. A8 同槽 CAS 竞争

**是。** Rust 构造 8 个分片，每片 125 个独立的 `WorkerSlot`，初始值均为 `IDLE_SLEEPING`。Root 与每个分片的退休 Worker 在同一试验的 `ready == 2` 后，各自对同一 `doorbell` 执行 `try_assign` 与 `try_retire`。两个 CAS 共享期望值，竞争结果分别为 `ASSIGNED_DIRECT` 与 `RETIRING`。同步点只确认双方到达，交替到达顺序后两侧均可立即操作。每个槽只用一次，胜负由 CAS 返回值累计。历史三轮的分派胜为 527、508、524，退休胜为 473、492、476，每轮均为 1000 次可竞争试验。 [分片、同步与计数](../../spikes/libos-step0/src/scenarios.rs#L289) · [同一字段上的 CAS](../../spikes/libos-step0/src/wasm.rs#L140) · [历史三轮](codex-report-fix-step0a-20261124.md#L32)

**是。** 竞争载荷按槽独立计数，分派获胜时发布并由竞争 Worker 取件校验，退休获胜时经正常 `spawn` 和 `join` 验证。所有竞争 Worker 已 join 才读取计数，每个载荷必须恰好执行一次。`joined` 汇总的是恰好一次的载荷，包含同槽直传。真实 TTL 阶段由常规 Worker 执行，先核对 1000 个 join 返回值及 Tcb 释放，再等池缩回 16。真实 Worker 的到期分支直接调用同一个 `try_retire`。两段分别覆盖槽级竞争和真实 TTL 缩容；1000 次同槽探针在 `IdleStack` 外。 [载荷执行与读取](../../spikes/libos-step0/src/scenarios.rs#L340) · [真实 TTL 阶段](../../spikes/libos-step0/src/scenarios.rs#L425) · [实际退休分支](../../spikes/libos-step0/src/wasm.rs#L420) · [A8 断言](../../spikes/libos-step0/assertions.mjs#L115)

## 2. A3-C / A3-M 扩池断言

**是。** 两组都要求非空 `growEvents`，第一条须有有限的接收与登记时间、接收不晚于登记、池规模实际增加。C 的首条登记时间须在 `[busyStarted, busyEnded)` 内。M 须严格晚于 `busyEnded`，且齐员不得早于该时刻。Window 先记录起点再唤醒 Root，C 的 Control Worker 把自己的时钟平移到 Window 时间轴。宿主先创建 Worker、更新登记表，再记扩池事件。在已核实的五份历史凭据中，首个事件均从 16 扩至 17，因此时间点对应一个新增 Worker 的登记完成。扩池登记与 Worker 就绪是两个阶段。 [断言](../../spikes/libos-step0/assertions.mjs#L46) · [Window 同步点](../../spikes/libos-step0/page.mjs#L100) · [Root 发请求](../../spikes/libos-step0/worker.mjs#L15) · [宿主登记](../../spikes/libos-step0/pool-host.mjs#L33) · [扩池时间](../../spikes/libos-step0/pool-host.mjs#L78)

**是。** 独立运行时，五份原始凭据均通过当前 `verify`。逐份删掉 `growEvents`、置为空数组、或改坏首个时间点，15 次都触发预期断言。C 改为忙循环结束后 1ms，M 改为结束边界。首次独立脚本运行耗尽 10000ms 进程树预算，第二次完成；两份日志均保留。 [错误夹具与原始时间戳](../../.tmp/rereview-step0a-20261125/fixture-verification-02.log) · [首次执行超时](../../.tmp/rereview-step0a-20261125/fixture-verification.log)

## 3. A1-S-parallel 与历史 16/18

**是，存在可复现的偶发页面内停滞。未确认根因。** 历史六项三轮确为 16/18，A1-S-parallel 为 1/3。两个历史页面失败最后分别报告 912/1000、800/1000。第一轮由外层执行预算终止，第三轮由页面 7500ms 超时报错，随后触发外层清理截止。新五轮为 3/5，含一次启动超时和一次进入页面后停在 112/1000。合看为 4/8，其中进入页面后的 7 轮由 4 轮完成、3 轮超时构成。`a1-spawn-join` 每跨约 100 次才发进度，因此计数是最后确认的下界。修复报告如实列出 1/3 和次级清理失败。旧实施报告第 5、11、35 行应一起读，逐项的历史成功凭据不能代表 S 的稳定性。 [历史批次](../../.tmp/libos-step0-20261123/rerun-20261124/logs/batch.json) · [修复报告](codex-report-fix-step0a-20261124.md#L17) · [进度采样间隔](../../spikes/libos-step0/src/scenarios.rs#L85) · [原实施报告](codex-report-step0a-20261123.md#L5)

| 独立轮次 | 结果及最后机制阶段 | I/O PSI `full avg10` | 进程树 |
| --- | --- | ---: | --- |
| [1](../../.tmp/rereview-step0a-20261125/browser-01/logs/round-01/A1-S-parallel.diagnostics.json) | 失败，`browser-launch` 5000ms，页面机制未启动 | 51.80–57.61 | supervisor 确认终止 |
| [2](../../.tmp/rereview-step0a-20261125/browser-02/logs/round-01/A1-S-parallel.diagnostics.json) | 失败，`a1-spawn-join` 112/1000，外层执行预算耗尽 | 39.89–46.90 | supervisor 确认终止 |
| [3](../../.tmp/rereview-step0a-20261125/browser-03/logs/round-01/A1-S-parallel.diagnostics.json) | 通过，1000 次 join、Tcb 释放与宿主排空完成，最后 `page-cleanup` | 49.53–51.89 | supervisor 确认终止 |
| [4](../../.tmp/rereview-step0a-20261125/browser-04/logs/round-01/A1-S-parallel.diagnostics.json) | 通过，同上 | 44.13–48.81 | supervisor 确认终止 |
| [5](../../.tmp/rereview-step0a-20261125/browser-05/logs/round-01/A1-S-parallel.diagnostics.json) | 通过，同上 | 48.82–54.08 | supervisor 确认终止 |

**停滞发生在 S 的实际换槽负载中。** 历史两次失败此前每约 0.5–0.65 秒增加约 100 个 join，临近总时限，Worker churn 与机器负载可能放大尾部延迟。新第 2 轮从进入场景约 0.63 秒就到达最后可见的 112，随后外部采样持续，多数 Worker 所在 renderer 的 CPU 时间从约 2.5 秒观测点直到 8.5 秒一直为 1.67 CPU 秒、22 个线程。同期其他新轮次在更高的整机 `full avg10` 下完成 1000 个 join。整机 PSI 有助于理解启动与耗时波动，单凭它无法解释这次提前停住。A1 的每批任务等待同一会合计数，S 每次执行后销毁实例并由 JS 宿主补位。现有测点无法定位到待执行队列、Worker 初始化、批内屏障或 `join` futex。夹具的整批会合可放大任一补位异常，JS 宿主调度、共享内存等待或其他阻塞尚未区分。建议让失败轮保留批号、逐任务发布与开始、槽状态、`DEMAND` / pending、宿主登记/就绪/退出的时间，并在相同 deadline 下和低负载条件对照。 [停滞原始日志](../../.tmp/rereview-step0a-20261125/browser-02/logs/round-01/A1-S-parallel.log#L18) · [批内屏障与 join](../../spikes/libos-step0/src/scenarios.rs#L55) · [WASM 槽退出](../../spikes/libos-step0/src/wasm.rs#L408) · [宿主补位](../../spikes/libos-step0/pool-host.mjs#L88)

**S 的 16 路换槽稳定性未达门禁，TLS 观测仍成立。** 我用当前断言重新核对 A4 的 R/S 凭据。R 同槽保留 `Cell=73`、相同 `ThreadId`、externref 数 `0→1→1`；S 跨实例对应为 `Cell=0`、不同 `ThreadId`、`0→1→0`。A4 只执行两个任务。A1 结果要求收窄 S 可用性的结论，`panic=abort` 下的 panic count 与 Mutex poison 污染仍未确认。 [A4 的同槽与跨槽实现](../../spikes/libos-step0/src/scenarios.rs#L202) · [独立重验结果](../../.tmp/rereview-step0a-20261125/fixture-verification-02.log#L25)

## 4. A9 三层证据

**是，三层证据与反向验证均可信。否，修复报告已把 0 次限于 Window 的 JS `Atomics.wait`。** 历史三轮 Chromium 都返回 join 与 futex 的结构化 `BlockingForbiddenOnHostMainThread`，并各有 0 次 JS 调用。独立反汇编本轮入口生成的同一份 WASM，`main_wait_probe` 在 `canBlock() == false` 时跳过 `memory.atomic.wait32`。Node 正向返回 `join=1, futex=1, jsWaitCalls=0`，退出 0。受控入口仅反转 `canBlock()`，只运行零超时 futex，得到 `futex=0, jsWaitCalls=0`，guard 断言按预期失败，退出 1。WASM 和 glue 与修复批次产物 SHA-256 一致。该证据覆盖指定入口及 guard，Node 反向入口仅验证 futex。原实施报告的简写见第 19 行，判读以修复报告第 49–53 行的分层说明为准。 [页面调用路径](../../spikes/libos-step0/page.mjs#L58) · [Rust 等待 guard](../../spikes/libos-step0/src/wasm.rs#L36) · [Rust join guard](../../spikes/libos-step0/src/wasm.rs#L83) · [修复报告](codex-report-fix-step0a-20261124.md#L49) · [反汇编](../../.tmp/rereview-step0a-20261125/a9-guard/main_wait_probe.wat) · [正向](../../.tmp/rereview-step0a-20261125/a9-guard/formal.log) · [反向](../../.tmp/rereview-step0a-20261125/a9-guard/control.log) · [SHA-256](../../.tmp/rereview-step0a-20261125/a9-guard/sha256.txt)

## 6. 遗留、范围与 LoC

**是，修复报告的残留盘点与清理失败账目可复算。** 我重新盘点历史根目录、历史正式复跑与定向复跑。三者的场景目录、Chromium profile、Playwright artifacts 分别为 102/49/48、18/2/1、4/0/0，与修复报告一致。本轮 14 个场景目录中，只有第二批 A1-S-parallel 留下 1 个 Chromium profile 和 1 个 Playwright artifacts 目录。入口会强制终止 Chromium 进程组，依赖 Playwright 退出钩子清理其临时子目录，场景外层目录用于保留凭据。目录残留与进程存活须分别看待。历史 A1-S-parallel 第 3 轮和本轮 A8 第 1 轮在各自截止时的进程树终态仍为未确认。事后检查覆盖两批共 32 个已登记 PID，均已离开 `/proc`。可读进程未见匹配活进程，有 15 个进程的状态检查受权限限制。此事后记录不能回填截止时终态。 [历史账目](codex-report-fix-step0a-20261124.md#L79) · [Chromium 清理](../../spikes/libos-step0/run-0a.mjs#L274) · [当前目录盘点](../../.tmp/rereview-step0a-20261125/evidence-summary.log) · [事后 PID 检查](../../.tmp/rereview-step0a-20261125/process-followup.json)

**否，未见越界产品改动、显式 `/tmp` 或 `/dev/shm` 使用及静默吞错。** 分支 `HEAD` 与 `dev` 同为 `c29ec088`，跟踪文件无差异。快照与实际未跟踪小样的差异均在 `spikes/libos-step0/`，其余未跟踪文件为任务材料。修复 diff 的反向适用检查成功。小样涉及 Worker 和验证夹具，未改变 A 股规则、数量或金额单位、产品接口或存档。入口将 `TMPDIR`、`TMP`、`TEMP` 指向 worktree，Chromium 另用 `/proc/<pid>/fd/<fd>` 短路径及 `--disable-dev-shm-usage`。实查 argv 的 profile 路径和残留 `SingletonSocket` 目标均符合此布局。未做系统调用级跟踪。源码中未见空 `catch` 或异常默认值降级。超时、进程终态未确认与错误写入走显式失败处理。`native.rs:32` 仍将 OS spawn 错误压缩为 `HostSpawn`，原始 OS 错误细节未保留。 [Git 状态](../../.tmp/rereview-step0a-20261125/host-after.log) · [快照差异](../../.tmp/rereview-step0a-20261125/spike-diff-inventory.log) · [临时目录与 Chromium 配置](../../spikes/libos-step0/run-0a.mjs#L154) · [目录证据](../../.tmp/rereview-step0a-20261125/profile-inventory.json) · [错误聚合](../../spikes/libos-step0/run-0a.mjs#L38) · [Native 错误](../../spikes/libos-step0/src/native.rs#L16)

**是，LoC 更正准确。** 旧版 1077 是 `lib.rs`、`wasm.rs`、`native.rs`、`worker.mjs`、`pool-host.mjs` 的物理行数之和，五个文件分别是 268、490、68、97、154。修复后同一口径为 1098 行，组成是 268、503、68、101、158。`scenarios.rs` 另计，447 行变为 492 行。共享代码含探针。旧报告的 R 一行和 S 五行只描述 `execute` 的局部写法；S 的完整行为还涉及 Rust 循环返回、JS 宿主补位及页面排空检查。 [旧报告 LoC 表](codex-report-step0a-20261123.md#L50) · [复算](../../.tmp/rereview-step0a-20261125/loc.log) · [Rust 分支](../../spikes/libos-step0/src/wasm.rs#L408) · [宿主分支](../../spikes/libos-step0/pool-host.mjs#L56) · [页面等待](../../spikes/libos-step0/page.mjs#L139)

## 独立运行总账

浏览器入口为 `node spikes/libos-step0/run-0a.mjs --out-dir .tmp/rereview-step0a-20261125/browser-NN <场景>`。我用五个各一轮的批次满足五次 A1，并把 A8 与 A3 分到前几个批次。入口的 `--rounds` 上限为 3，并可因连续失败提前停止多轮批次。C 的两个忙循环档位各跑两次，覆盖简报未指定 C 时长的情况。逐场景只启动一个 Chromium。入口在首次启动前采样 CPU，并限制每个 Chromium 为 16 个逻辑 CPU，五批分别覆盖 14、15、14、13、13 个物理核。Rust 构建用 `-j 16`。保留 300000ms 批次上限与 1000ms 清理预留，以及 10000ms 单场景上限与 700ms 清理预留。工具链为 `nightly-2026-09-05`、`-Zbuild-std=core,std`、`wasm-bindgen 0.2.93`、Playwright 1.63.0。机器共享，开工采样的 `full avg10=38.21`，首次读简报时采样为 51.76。 [开工记录](../../.tmp/rereview-step0a-20261125/host-before.log) · [构建入口](../../spikes/libos-step0/run-0a.mjs#L409) · [版本与并发](../../.tmp/rereview-step0a-20261125/browser-01/logs/versions.json) · [构建输出](../../.tmp/rereview-step0a-20261125/browser-01/logs/wasm-build.log) · [五批退出状态](../../.tmp/rereview-step0a-20261125/browser-status.log)

| 场景与批次 | 结果及最后机制阶段 | I/O PSI `full avg10` | 进程树 |
| --- | --- | ---: | --- |
| [A8 · 01](../../.tmp/rereview-step0a-20261125/browser-01/logs/round-01/A8.diagnostics.json) | 失败，Chromium 启动时连接关闭，页面机制未启动，随后清理超时 | 45.65–51.80 | 截止时未确认 |
| [A8 · 02](../../.tmp/rereview-step0a-20261125/browser-02/logs/round-01/A8.diagnostics.json) | 通过，1000 次同槽试验，分派胜 472／退休胜 528，最后 `page-cleanup` | 39.89–40.53 | 确认终止 |
| [A8 · 03](../../.tmp/rereview-step0a-20261125/browser-03/logs/round-01/A8.diagnostics.json) | 通过，1000 次同槽试验，分派胜 501／退休胜 499，最后 `page-cleanup` | 49.04–49.75 | 确认终止 |
| [A3-C-50 · 01](../../.tmp/rereview-step0a-20261125/browser-01/logs/round-01/A3-C-50.diagnostics.json) | 失败，`browser-launch` 超时，页面机制未启动 | 53.86–59.41 | 确认终止 |
| [A3-C-50 · 02](../../.tmp/rereview-step0a-20261125/browser-02/logs/round-01/A3-C-50.diagnostics.json) | 通过，首次登记 173.765ms，忙循环 170.560–220.640ms，最后 `page-cleanup` | 45.35–45.43 | 确认终止 |
| [A3-C-200 · 01](../../.tmp/rereview-step0a-20261125/browser-01/logs/round-01/A3-C-200.diagnostics.json) | 通过，首次登记 756.255ms，忙循环 755.470–955.495ms，最后 `page-cleanup` | 52.44–53.86 | 确认终止 |
| [A3-C-200 · 02](../../.tmp/rereview-step0a-20261125/browser-02/logs/round-01/A3-C-200.diagnostics.json) | 通过，首次登记 191.630ms，忙循环 190.170–390.260ms，最后 `page-cleanup` | 42.45–45.35 | 确认终止 |
| [A3-M-200 · 01](../../.tmp/rereview-step0a-20261125/browser-01/logs/round-01/A3-M-200.diagnostics.json) | 失败，`browser-launch` 超时，页面机制未启动 | 57.61–59.41 | 确认终止 |
| [A3-M-200 · 02](../../.tmp/rereview-step0a-20261125/browser-02/logs/round-01/A3-M-200.diagnostics.json) | 通过，首次登记 384.340ms，忙循环 183.120–383.205ms，最后 `page-cleanup` | 45.43–46.90 | 确认终止 |

两轮通过的 A8 各有 8 × 125 次试验，`lost=0`、`duplicateExecutions=0`，真实 TTL 路径均为 1000 次 join、峰值 33、缩回 16。本轮全部 Chromium 为 **9/14**。其中 4 次失败未进入页面，1 次 A1-S-parallel 发生在页面内。A8 的启动失败另有一次清理截止。A3 四个成功轮的首个扩池均为 16 → 17。 [A8 第 2 批凭据](../../.tmp/rereview-step0a-20261125/browser-02/logs/round-01/A8.json) · [A8 第 3 批凭据](../../.tmp/rereview-step0a-20261125/browser-03/logs/round-01/A8.json) · [逐轮汇总](../../.tmp/rereview-step0a-20261125/browser-summary.json)

Native 通过 **20/20** 轮，N1、N2、N5、N7、N8 共 **100/100** 个契约结果通过。`cargo +1.96.1 test --locked --offline -j 16 -- --test-threads=16 --nocapture` 从 Cargo 入口执行，复用独立目标目录中的构建缓存，每轮外层上限 10000ms、共享批次上限 300000ms。每轮 385–866ms，进程树均确认终止。逐轮日志保存契约名称、退出前最后输出、I/O PSI 和监督状态。N7 的 panic 来自夹具注入。 [契约源文件](../../spikes/libos-step0/tests/contract.rs) · [Native 逐轮汇总](../../.tmp/rereview-step0a-20261125/native/summary.json) · [第 20 轮](../../.tmp/rereview-step0a-20261125/native/round-20.log)

## 5. 门禁与提交判定

| 门禁 | 判定 | 依据与范围 |
| --- | --- | --- |
| G2 | **部分** | A4 的三项 Worker TLS 观测均可复算，确认 R 复用同一 Worker 时有残留，S 在三个探针上无残留。S 的 16 路换槽仍不稳定，panic count、Mutex poison 和产品依赖的 TLS 使用边界仍待核对。R + C 可保留为后续验证方向，R 进入产品前须明确每个依赖允许留在物理 Worker 的状态。 |
| G3 | **可以** | 门禁询问 Window 忙时扩池依赖，历史及独立成功轮证明 C 可在忙时完成首个登记、M 在忙后登记。锁定小样里已覆盖两档 C 与 M-200，错误夹具均触发断言。结论限于扩池宿主选择与观测到的延迟，四轮 A3 成功凭据和两轮启动失败均计入本轮账目。 |
| G4 | **可以** | 历史 A6 凭据按当前断言重验，16 个动态栈互不重叠，TLS base 位于动态栈区间之外，16 份 1MiB 图案与 canary 均通过。当前小样的锁定构建产物与修复批次的 WASM 和 glue 字节一致。结论限于小样和该工具链。产品采用的 ADR-0044 受控 sysroot 仍须在迁移入口验证。 |
| 进入 Step 0b | **不可以** | A1-S-parallel 进入页面后的停滞已再次出现，根因与对照有效性还未确定。G1 留给 Step 0b，G5 未触发，G6 需用户终审。 |
| 提交 Step 0a 修复 | **不可以** | 当前验收存在已复现的阻塞项。建议先定位 S 换槽停滞、保留故障证据并独立复核，再提交作 Step 0a 通过。 |

[方向与 G1–G6](../../../../agents/libos-server-decouple-20261122/direction-carbon-greenfield-20261123.md#L20) · [A4 实现](../../spikes/libos-step0/src/scenarios.rs#L214) · [A6 断言](../../spikes/libos-step0/assertions.mjs#L80) · [历史 A6 工具链凭据](../../.tmp/libos-step0-20261123/logs/A6.json) · [ADR-0044](../../docs/decisions/0044-wasm-panic-tombstone.md#L13)
