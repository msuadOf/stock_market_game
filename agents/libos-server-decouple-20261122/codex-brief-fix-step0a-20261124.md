# Codex 简报：修复 Step 0a 复核的必须修项并补齐可写环境下的复跑（2026-11-24）

全部输出中文，专业名词与代码名保持英文。你是实施者，git 写操作由 Claude 做，不派生 subagent。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。

## 0. 背景

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123`，小样在 `spikes/libos-step0/`。先读独立复核 `agents/libos-server-decouple-20261122/codex-review-step0a-20261124.md`（复核者因只读沙箱无法落盘也无法复跑，正文由 L0 转存）和你上一轮报告 `codex-report-step0a-20261123.md`、原简报 `codex-brief-step0a-20261123.md`。

本轮目标：补强断言、让证据站得住、并**在可写环境中**完成复核要求的复跑。不改产品代码，改动限于 `spikes/libos-step0/` 与本目录文档。

## 1. 必须修（TDD：先让新断言对"错误实现"变红，再让它对正确实现变绿；红灯日志保存）

1. **A8 的 1000 次可竞争试验**（`src/scenarios.rs` 约 290、375–402，`src/wasm.rs` 约 411）。现状：每批只有 1 个候选槽与分派方争抢，`expiryCasAttempts` 按批次人数累加，胜负按新旧 slot ID 集合差推算。改为：
   - 保留一个**无门**的真实 TTL 缩容检查（池缩回 16、1000 任务无损失）。
   - 另设"竞争分片"：对同一 slot，分派方与退休方各自对该槽状态做 CAS，**直接记录每次 CAS 的结果与胜者**（原子计数器放在共享内存，不靠 ID 集合差推算）；用小批量、多分片累计到 **≥1000 次双方确实同时可争抢的试验**，断言 `分派胜 + 退休胜 == 试验数`、两种结果都出现至少一次、无任务丢失、无双重执行。
   - 保持每个场景 10000ms 的 deadline 和整批 300000ms 的共享 deadline，不放宽。
2. **A3-C 的关键断言**（`assertions.mjs` 约 40–46）。当前只对 M 断言 `grewDuringBusy === false`，且缺 `growEvents` 时也得到 `false`。改为：
   - M 与 C 都必须有 `growEvents`（缺失即失败，不得 `false` 默认）。
   - C：首个扩池事件的 Worker 时钟时间戳落在忙循环区间内；M：首个扩池事件在忙循环结束之后。时间戳来自对齐 `timeOrigin` 的 Worker 时钟。
   - 增加反向验证：构造一个"C 其实等忙循环结束才扩池"的错误夹具（或在断言层用合成数据），断言会变红。
3. **六项场景的各 3 轮复跑，且在可写环境完成**（A8、A1-S-serial、A1-S-parallel、A3-M-200、A7-R、A9）：
   - 先在 `.tmp/fix-step0a/` 下记录 `uptime`、`/proc/pressure/io`（`cpu`、`io`、`memory`）。
   - 为每次运行记录：该次的 I/O PSI、**最后一个机制阶段**（`new-context` / `scenario` / `cleanup` 之类）、页面内进度（任务进度、故障扇出、宿主等待）、进程树终态。若 `run-0a.mjs` 缺少这些测点，先补测点（不改被测机制）。
   - 日志保存到不会覆盖实施者原始记录的新目录（例如 `.tmp/libos-step0-20261123/rerun-20261124/`）；`run-0a.mjs` 约第 13 行固定产物目录、第 285 行清除同名凭据，需改为可由参数指定输出目录，且**不得清除旧凭据**。
   - 统计每个场景 3 轮的通过次数与失败形态。**如实区分**：①Chromium 启动阶段超时（`launch`、`new-context`）；②进入页面后未返回；③清理阶段超时。②类需附最后机制阶段。不得把②类笼统归为 I/O 压力，除非日志中有同时刻的 PSI 证据。
   - 若负载过高无法完成，写清卡点并停下，不要放宽 deadline、不要换内存盘、不要换目录。
4. **从 Cargo 入口重跑 Native 契约 20 轮**（`cargo test --test-threads=16`，`-j 16`），记录结果。

## 2. 建议修

- A9：在报告里分别列出"结构化拒绝""JS `Atomics.wait` 调用计数""WASM guard（`canBlock()` 为 `false` 时 `main_wait_probe` 跳过 `memory.atomic.wait32`）"三层证据，并加一条反向验证（把 `canBlock()` 改为 `true` 的受控构建，应观察到 guard 失效），该受控构建不得替换正式产物。
- 清理边界：把 `profiles/` 下残留（复核发现约 102 个场景目录、49 个残留 Chromium profile）单独入账，写明是否在本轮清理（清理限于小样自己创建的目录，先 `ls` 核对再删，不得删除他人目录）；证据落盘失败时保留原始运行错误，不得吞掉。
- LoC 表述：S 的五行只适用于 `execute` 局部代码段，模式分支还分布在 `worker_loop`、宿主基线与页面逻辑，报告中据实改写；N3、N4、N6、N9 写作"简报未要求"。

## 3. 报告

写到 `agents/libos-server-decouple-20261122/codex-report-fix-step0a-20261124.md`：先结论（逐项已修/部分/未修，以及六项场景复跑的 3 轮结果表），再给红绿日志、复跑原始目录、完整 diff。**不要自己宣称"复核通过"，也不要自行宣布可进入 Step 0b。**

## 4. 硬性规则

禁用 `/tmp`、`/dev/shm`、内存盘，不许换目录；不用 `nohup`、`setsid`、`&`；产物放 worktree 的 `.tmp/`；不静默吞错；任一步 30 分钟无进展停下写清卡点；同一处连续失败两次即停并写报告。复跑期间不要同时开启其他占满机器的任务。
