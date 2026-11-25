# Codex 简报：Step 0a 小样修复的独立复核（第二次）（2026-11-25）

全部输出中文，专业名词与代码名保持英文。你是复核者，不是实施者：只允许新建最终报告 `agents/libos-server-decouple-20261122/codex-rereview-step0a-20261125.md` 和 `.tmp/rereview-step0a-20261125/` 下的文件，不改源码、测试、文档。不派生 subagent。git 写操作由 Claude 做。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。本任务不是只读沙箱，必须真的写出报告；写入失败立即停下写明。**尽早落盘**：每答完一个问题就把结论追加进报告；被平台中断时已落盘内容即进度。

## 对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123`（分支 `spike/libos-step0-20261123`，未提交）。代码在 `spikes/libos-step0/`。先读：第一次复核 `agents/libos-server-decouple-20261122/codex-review-step0a-20261124.md`（3 项必须修、3 项建议修）、修复报告 `codex-report-fix-step0a-20261124.md`、原实施报告 `codex-report-step0a-20261123.md`；设计与门禁在 `/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/direction-carbon-greenfield-20261123.md`（G1–G6）。证据：`.tmp/libos-step0-20261123/rerun-20261124/logs/`、`.tmp/fix-step0a/`。

## 请回答（是 / 否 / 不确定 + 证据与行号）

1. A8 竞态覆盖：修复后是否真的构造了"同一 slot 的分派与退休直接争抢"的 CAS 竞态？"8 个分片 × 125 次双方均到达同步点"是否达到 1000 次可竞争试验，同步点是否人为消除竞态；无门的真实 TTL 路径是否有独立检查；丢失/重复执行计数是否可信。
2. A3-C/A3-M 断言：两组是否都断言了非空 `growEvents`，C 的首个 Worker 登记是否确在忙循环内，M 是否在忙循环之后；错误夹具（迟扩池、缺事件）是否真能让断言变红（自己验证）。
3. 六项复跑 16/18：A1-S-parallel 通过 1/3，两次失败进入页面后未返回（912/1000、800/1000 次 join），第三轮清理截止时进程树终态未确认。判断这是 I/O 压力、测试夹具问题还是机制偶发停滞；是否掩盖了真实不稳定；这对 G2（R 复用有 TLS 残留，S 无）的结论意味着什么——S 是不是本来就不稳。给出你的依据，自己重跑 A1-S-parallel 至少 5 次并保留逐次日志与进程树终态。
4. A9：三层证据（结构化拒绝、JS `Atomics.wait` 计数 0、WASM futex guard）与反向验证（`canBlock()` 改为 true 后 guard 失效）是否可信；报告是否仍把"0 次"当作整体结论。
5. G2 / G3 / G4 的关闭建议是否超出证据：逐项给"可以 / 部分 / 不可以"，并给"是否可进入 Step 0b"。注意：只有 A1-S-parallel 之类仍不稳的项，不得被报告包装成通过。
6. 遗留与越界：`profiles/` 残留目录与清理失败的账目是否诚实；有无改动 `spikes/libos-step0/` 之外的产品代码、`/tmp` 使用、静默吞错；LoC 口径更正是否准确。

## 亲自运行（日志放 `.tmp/rereview-step0a-20261125/`，不用 `/tmp`、`/dev/shm`）

先记录 `uptime` 与 `/proc/pressure/io`；机器不独占，勿占满（Chromium 并发不超过入口默认）。
- 按实施者文档入口（锁定 `nightly-2026-09-05`、`-Zbuild-std`、wasm-bindgen `=0.2.93`，`run-0a.mjs` 的 deadline 监督，不放宽）：A1-S-parallel ×5；A8 ×3；A3-C 与 A3-M-200 各 ×2。
- Native：`cargo test` 的 5 条契约 ≥20 轮（`--test-threads=16`）。
- 每次运行记录通过/失败形态、最后一个机制阶段、I/O pressure；失败不要重试掩盖，如实计数。

## 报告

先结论，分"必须修 / 建议修 / 可接受"，每条给文件、行号、场景、建议；没有就写"未发现"。最后给"G2/G3/G4 能否关闭"与"可否进入 Step 0b / 可否提交"。不确定处标"未确认"，不编造。不用 `nohup`、`setsid`、`&`；任一步 30 分钟无进展停下写清卡点。
