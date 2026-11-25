# Codex 简报：独立复核 Step 0a 小样（2026-11-24）

全部输出中文，专业名词与代码名保持英文。**你是复核者，不是实施者**：不得修改源码、测试、文档；只允许新建指定的复核报告。不派生 subagent。git 写操作由 Claude 做。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。

## 0. 对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123`（分支 `spike/libos-step0-20261123`）。
- 代码：`spikes/libos-step0/`
- 实施者报告：`agents/libos-server-decouple-20261122/codex-report-step0a-20261123.md`
- 简报：同目录 `codex-brief-step0a-20261123.md`
- 原始证据：`.tmp/libos-step0-20261123/logs/`
- 设计与门禁：`/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/direction-carbon-greenfield-20261123.md`（G1–G6）

## 1. 必答问题（"是 / 否 / 不确定"加证据）

1. **结论是否被证据支持**：报告称"机制可行，19 个 Chromium 场景与 5 条 Native 契约各有一次通过记录"，但同一批次最近一次整批只有 13/19 通过，6 项靠定向重跑。这是否构成"逐项通过"的可信证据？定向重跑与整批失败（超时）是否掩盖真实的不稳定（例如 A1-S、A3-M-200、A7-R、A9、A8 偶发超时）？区分"I/O 压力导致的超时"与"机制本身偶发卡死"，给出你的判断依据，不得只复述实施者说法。
2. **测试是否测到了该测的东西**：逐个抽查 A1、A2、A4、A6、A7、A8、A9 的断言，有没有恒真断言、被放宽的阈值、靠 sleep 碰运气的同步、从不会失败的检查？特别看 A8 "5 次退休先取得槽、995 次分派先取得槽" 是否真的构造出竞态，还是人为同步门把竞态消除了。
3. **G2 / G3 / G4 的判定是否过度**：G2（R 复用有 TLS 残留，S 无）、G3（C 在忙循环内能扩池，M 不能）、G4（16 实例栈互不重叠）。结论是否超出证据？"panic count 不可测"是否被诚实标注。
4. **A9 与 Atomics.wait**：主线程返回 `BlockingForbiddenOnHostMainThread` 且 `Atomics.wait` 实际调用 0 次，这个"0 次"是怎么观测的，可信吗？
5. **工具链锚定**：是否确实使用 `nightly-2026-09-05`、`-Zbuild-std`、wasm-bindgen `=0.2.93`、产品 rustflags；独立 crate 用 2021 edition 的偏差是否影响结论迁移到产品？
6. **规模与 LoC 口径**：报告称共享运行时 1077 行，是否包含了测试探针而夸大或缩小？R/S 的专属代码量声明（1 行与 5 行）是否属实。
7. **越界与遗漏**：有没有改动 `spikes/libos-step0/` 之外的产品代码、有没有遗留进程或 `/tmp` 使用、有没有静默吞错、空 `catch`、`?? 默认值`。
8. **N 组 Native 对照**：N3、N4、N6、N9 标"不可测"，是简报本就未要求，还是确实该做而遗漏？对照简报核实。

## 2. 亲自运行并附原始日志

日志放 `.tmp/review-step0a/`，不用 `/tmp`、`/dev/shm`。
- 先 `uptime` 与 `cat /proc/pressure/io` 记录机器负载。
- 对报告中整批失败的 6 个场景（A8、A1-S-serial、A1-S-parallel、A3-M-200、A7-R、A9）**各重跑 3 次**，按实施者文档的入口加场景名，沿用锁定工具链与 `run-0a.mjs` 的 deadline 监督；统计通过次数与失败形态。禁止放宽 deadline。
- Native：`cargo test --test-threads=16` 的 5 条契约至少跑 20 次。
- 不要占用已被其他任务独占的资源；若负载过高导致失败，如实标注"受 I/O 压力影响"，不要强行判定机制问题。

## 3. 报告

写到 `agents/libos-server-decouple-20261122/codex-review-step0a-20261124.md`。**先写结论**，分"必须修 / 建议修 / 可接受"三档，每条给文件、行号、失败场景与建议修法；没有发现就写"未发现"。最后给出：是否足以关闭 G2、G3、G4（逐项"可以 / 部分 / 不可以"）与是否可进入 Step 0b。

## 4. 硬性规则

不静默吞错，不确定处标"未确认"，不编造行号或结果。不用 `nohup`、`setsid`、`&`。任一步 30 分钟无进展就停下，写清卡点并结束回合。
