<!-- 由 L0 从监督器日志转存：复核者因只读沙箱无法落盘，正文原样保留 -->
# Step 0a 独立复核

**暂不进入 Step 0b。** 19 个 Chromium 场景各有一份通过凭据，我用当前断言重新校验了全部 19 份结果。最近整批仍为 **13/19**。A8 证明了真实 TTL 到期、两种 CAS 结果和 1000 个任务全部完成，但同步门只让 **2 个候选槽**有机会与分派方争抢，未覆盖简报要求的 1000 次竞态。建议保留 **R + C** 作为后续验证方向。 [实施报告](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/agents/libos-server-decouple-20261122/codex-report-step0a-20261123.md:5) · [最新整批原始记录](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/batch.json)

**交付受只读挂载阻塞。** `/data1` 挂载为 `ro`，创建 `.tmp/review-step0a/` 返回 `Read-only file system`。指定报告 `agents/libos-server-decouple-20261122/codex-review-step0a-20261124.md` 和原始复核日志无法落盘。Chromium 的 18 次独立复跑均未启动，入口需要写入构建目录、日志和 Chromium profile。`cargo test` 同样在打开 `.cargo-build-lock` 时失败。我直接用仓库原有 supervisor 执行了已有的 Native 测试二进制，保持每轮 **10000ms** deadline 和 `--test-threads=16`。**20/20 轮均为 5/5 通过**，每轮退出码为 `0`，测试时间为 0.22–0.30 秒，原始 stdout 保留在本回合工具输出中。历史 `native.log` 记录了同一个二进制路径。 [复核简报](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/agents/libos-server-decouple-20261122/codex-brief-review-step0a-20261124.md:25) · [历史 Native 原始日志](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/native.log)

## 必须修

1. **A8 的 1000 次竞态覆盖不足。** `src/scenarios.rs:290` 将每批一个候选槽与其余槽分开。五批中三批等待候选槽先退休，两批允许候选槽与提交同时运行。每批其余 199 个槽等到 `submit_cohort` 返回才放行。`wasm.rs:411` 确实执行到期 CAS，但 `scenarios.rs:402` 按批次人数累加 `expiryCasAttempts`，胜负按新旧 slot ID 的集合差推算。995/5 能证明受控交错下任务全部返回，也能覆盖两种 CAS 结果，无法证明有 1000 次双方可争抢的交错。应保留无门的真实 TTL 缩容检查，另对同一 slot 的分派与退休直接记录 CAS 结果，用小批量和独立分片达到 1000 次可竞争试验，并保持原 deadline。 [同步门与计数](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/src/scenarios.rs:375) · [A8 通过记录](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/targeted-a8-pass/A8.json)
2. **A3-C 的关键行为没有断言。** `assertions.mjs:46` 只对 M 断言 `grewDuringBusy === false`。C 即使等到 Window 忙循环结束才创建 Worker，只要最终列齐 102 个任务就仍可通过。M 在缺少 `growEvents` 时也会得到 `false`。应断言两组都有扩池事件，核对 C 在忙循环内的实际登记时间，以及 M 的首个扩池事件在忙循环结束之后。现有 C 两档通过记录都确实在忙循环内将池登记到 103 个 Worker，齐员则发生于忙循环之后。 [A3 断言](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/assertions.mjs:40) · [C 50ms](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/A3-C-50.json) · [C 200ms](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/A3-C-200.json)
3. **补齐六项复跑，并区分页面执行与清理。** 其中五份通过凭据来自较早的整批，A8 来自定向批次。最新批次有三项超时发生在页面场景之前，另三项已经进入页面。`run-0a.mjs:194` 之后缺少可区分任务进度、故障扇出和宿主等待的测点。复跑应在可写的隔离目录中保留原始日志，为每次运行记录 I/O、最后一个机制阶段和进程树终态，避免覆盖实施者原始记录。当前入口在 `run-0a.mjs:13` 固定产物目录，并在第 285 行清除同名凭据。 [入口与监督](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/run-0a.mjs:251)

| 场景 | 最新整批的最后可见阶段 | 判断 |
| --- | --- | --- |
| A8 | `new-context`，约 4.29 秒 | 实验逻辑尚未进入。另有旧配置在页面内只完成 750/1000 或 400/1000 后超时，也有一批已完成 1000/1000 后卡在清理。应分别统计。 |
| A1-S-serial | `scenario`，约 1.34 秒 | 进入页面后未返回。Worker churn、调度延迟或机制停滞均未排除。 |
| A1-S-parallel | `scenario`，随后约 8.93 秒到 `cleanup` | 约 7.5 秒的页面执行窗口耗尽，随后出现 Chromium 清理记录。单凭清理日志无法解释页面为何未返回。 |
| A3-M-200 | `browserType.launch` 的 5000ms timeout | 尚未执行扩池。 |
| A7-R | `scenario`，约 1.93 秒 | 未返回，现有日志不足以确定停在齐员、trap、join 或宿主等待。 |
| A9 | `new-context`，约 1.29 秒 | 尚未执行 join 或 futex 探针。 |

I/O 压力确实存在。实施者 01:17 的 PSI 为 `full avg10=67.25`，复核开工时为 `31.64`，Native 复跑结束时为 `26.72`。这些记录与 Chromium 启动和清理延迟相符，缺少逐场景 I/O 采样，无法将进入页面后的超时全部归因于 I/O。**机制偶发卡死未确认，稳定复现也未确认。** [历史 I/O 记录](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/host-io.txt) · [A8 页面超时样本](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/diagnostic-fourth/A8.log:8) · [A8 清理超时样本](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/diagnostic-sixth/A8.log:33)

## 建议修

- **A9 的 `0` 需注明测量层。** `page.mjs:53` 替换 Window 的 JS `Atomics.wait`，调用会先计数再抛错，所以 `0` 对这个 JS 方法可信。Rust futex 走 WASM `memory.atomic.wait32`，不会经过该计数器。我反汇编了现有产物，确认 `main_wait_probe` 在 `canBlock()` 为 `false` 时跳过该指令。独立 Node 探针也返回 `join=1, futex=1, atomicsWaitCalls=0`。把 `canBlock()` 改为 `true` 后，零时长 futex 探针返回 `0`，JS 计数仍为 `0`。建议报告分别列出结构化拒绝、JS 调用计数和 WASM guard，并增加 guard 的反向验证。 [JS 观察点](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/page.mjs:49) · [Rust futex](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/src/wasm.rs:36) · [Chromium 通过记录](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/full-attempt-before-targeted/A9.json)
- **明确清理和失败证据的边界。** 可见进程列表未发现该小样的活跃进程，历史 cutoff 当时的进程树终态仍未确认。`profiles/` 下有 **102 个场景目录**，包含 49 个残留 Chromium profile 和 48 个 Playwright artifacts 目录。已检查的 argv、`TMPDIR` 和 `SingletonSocket` 指向 worktree 或它的 `/proc/<pid>/fd/<fd>` 别名，未发现小样使用 `/tmp` 或 `/dev/shm` 的证据。建议将 profile 删除及其失败单独入账，在证据落盘失败时保留原始运行错误。 [profile 创建](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/run-0a.mjs:283) · [日志写入](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/run-0a.mjs:29)
- **收窄 LoC 和 Native 表述。** 1077 行可复算，分别为 268 + 490 + 68 + 97 + 154。包含栈图案、A9 探针、计数和场景适配，`scenarios.rs` 的 447 行另计。R 的 `publish(id)` 确实是一行，S 的五行只适用于 `execute` 中局部代码段的计数，模式分支还分布在 `worker_loop`、宿主基线和页面逻辑中。N3、N4、N6、N9 按实施简报属于 **未要求**，建议用这个表述。N8 验证 Native 退出与提交交错，覆盖范围为 OS 线程契约。 [R/S 结束分支](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/src/wasm.rs:382) · [Native 要求](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/agents/libos-server-decouple-20261122/codex-brief-step0a-20261123.md:53)

## 可接受

- **A1、A2、A7 有可证伪的断言。** A1 核对任务返回值、Tcb 释放数、canary，以及每批物理槽互异。R 的 16 路包含借用 Root 槽，S 的 17 个登记槽包含专用 Root。A2 的 Root 在提交后立即进入屏障，逐一核对 102 个 join。A7 核对同一结构化 `Aborted`、102 个任务、协调者、Poisoned 槽、103 个 Tcb 释放和紧急栈帧地址。两份成功记录的扇出耗时分别为 2.750ms 和 4.845ms，断言仍为 ≤100ms。页面中的 1ms/4ms sleep 用于轮询状态，实际放行由状态条件决定。 [场景实现](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/src/scenarios.rs:45) · [A7 断言](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/assertions.mjs:92)
- **A4 和 A6 支持各自的观测结论。** A4 的 R/S 实测值分别为 `Cell=73/0`、`ThreadId` 相同/不同、externref `0→1→1 / 0→1→0`。panic count 和 Mutex poison 在 `panic=abort` 下无法在同一 Worker 捕获后继续观测，报告已明确标注。A6 使用同一 module/Memory，检查 16 个动态栈区间不重叠、TLS base 在栈区间之外，并通过原子屏障让 16 份实际写入的 1MiB 图案同时存活后再逐字节校验。`verifiedBytes` 是成功后写出的常量，实际证据来自 Rust 的 volatile 读写和比较。 [A4 探针](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/src/scenarios.rs:187) · [A6 栈校验](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/src/wasm.rs:327)
- **工具链锚定成立。** 构建日志、锁文件和当前工具版本均支持 `nightly-2026-09-05`、`-Zbuild-std=core,std`、crate 与 CLI `wasm-bindgen 0.2.93`，以及 Native Rust 1.96.1。小样和产品的 wasm32 rustflags 配置逐行一致。产品通过 workspace 同样使用 edition 2021，早期 2024 `extern` 编译失败因此不构成现行产品的 edition 偏差。产品还经过 ADR-0044 的受控 sysroot，故障机制向产品迁移时仍需验证该构建链。 [版本记录](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/versions.json) · [产品 edition](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/Cargo.toml:16) · [产品构建入口](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/scripts/frontend-build.mjs:77)
- **范围符合小样目标。** `HEAD` 与 `dev` 同为 `c29ec088`，工作区变动仅见小样和任务材料，未发现产品代码、A 股交易语义、单位或存档契约变更。源码未发现空 `catch` 或用 `??` 掩盖异常。`process.exitCode ?? 0` 用于正常退出状态。Native 将 OS spawn 错误映射成显式 `HostSpawn`，但丢失原始 OS 错误细节。 [退出状态](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/run-0a.mjs:319) · [Native spawn 错误](/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/spikes/libos-step0/src/native.rs:16)

## 门禁判定

| 门禁 | 判定 | 依据 |
| --- | --- | --- |
| G2 | **部分** | 三项 TLS 观测成立。R 的 std 与 wasm-bindgen 残留已复核，S 在三个观测项上无残留。产品依赖的 TLS 范围和异常路径仍需核对。 |
| G3 | **部分** | 两档历史数据均支持 C 在 Window 忙时登记新增 Worker。C 缺少关键回归断言，M-200 的独立重跑受阻。 |
| G4 | **可以** | 对锁定工具链和这组 16 Worker 小样，自动栈引导通过。结论限定在本次产物、配置及观测范围。 |
| 进入 Step 0b | **不可以** | A8 竞态口径、A3-C 断言和规定的独立 Chromium 复跑仍待完成。G1 留给 Step 0b，G5 未触发，G6 仍需用户终审。 |

恢复条件是提供可写的隔离工作区和证据目录，以原 deadline 完成 Chromium 六项各三轮复跑、从 Cargo 入口重跑 Native，并写入指定报告与原始日志。当前可用交付为本对话中的复核报告、已有原始证据链接和工具输出。
