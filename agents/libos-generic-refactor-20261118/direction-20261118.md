# LibOS 通用化重构 · 方向书（L0 定，2026-11-18）

## 目标

把 `packages/libos` 重构为**离开本项目也能使用的通用封装库**：对上层暴露统一 API，
屏蔽 Native（OS 线程 / std / 文件）与 Browser/WASM（共享内存 + Worker + Atomics）的
底座差异。验收双条件，缺一不可：

1. **语义一致**：同一份合同测试在 Native 与 WASM 两端通过；时序契约、错误类、
   完成边界行为一致。不允许用"两端都跑通"冒充"行为一致"。
2. **性能相近**：16 核机器上，端到端 Native 与 WASM（经 LibOS）性能差距 ≤30%；
   同时维持既有工程线：LibOS 封装税相对同底座直连 ≤5%（中位数，31 对 AB/BA，
   预算不得从待验收样本倒推）。

## 非目标

- 不改任何交易、结算、存档语义（大 A 语义零漂移是铁律，纯底座重构）。
- 不重写 engine 业务逻辑；不为通用化引入第二套实现。
- 不设绝对延迟 SLO（用户未给；沿用既有 5% 封装税工程线）。

## 现状（L0 侦察结论，2026-11-18）

- `packages/libos` 已存在：allocator / clock / deferred_drop / facade_slot /
  thread_facade / wait / wake_epoch / wasm_tombstone / native_async /
  observer_mailbox / lifecycle，外加 `browser/` TS 机制层、`tests/` 合同测试、
  `examples/` 边界成本探针。
- 前期契约与验证文档在 `agents/libos-contract/`（tests-first-contract、
  v6-api-coverage、v7-validation、wait-and-clock、wait-api-tdd、
  deferred-reclamation、native-product-replay-gap、performance-tdd）。
- `docs/architecture.md` 已声明 libos 不依赖 engine 与产品宿主，但"通用可复用"
  从未被系统审计证明；`browser/` TS 层与产品 Worker 入口、内存预算、业务协议的
  边界需重新划清。引擎侧近期已有"统一 LibOS 执行边界"的提交，说明边界工作已开头。

## 适用约束（AGENTS.md + memory，全部适用）

- TDD：先写失败测试再实现；每一步先出书面计划。
- 防御式编程：不静默吞错，失败显式上报。
- 大 A 语义零影响；每批改动由未实施的 subagent 独立复核。
- worktree 独占：主工作区同一时间只有一个实现 writer；并行实施 agent 必须
  各自在独立 worktree 内工作并只在自己 worktree 跑 git。
- 正式性能基准期间全机独占，其他 agent 暂停。
- 禁 `git add -A`，提交用显式 pathspec。
- 普通测试单 case ≤10s；长验收 ≤300s，多核并行。
- 不过度测试、不钻牛角尖：同一点阻塞超过约定轮次即上报，换方案或降级，
  不无限深挖。

## 流程（每一步）

1. L1/L2 出书面计划（含测试清单与验收命令）→ L0 抽查批准；
2. L3/L4 按 TDD 实施（红 → 绿 → 重构）；
3. 未实施者独立复核；
4. 结果回传 L0：结论 / 证据 / 改动清单 / 未决问题。

## 汇报协议（所有 agent 结束任务时）

- 结论：通过 / 失败 / 部分完成（跳过就说跳过）。
- 证据：实际运行的命令与关键原始输出，不编造。
- 改动：文件清单 + 一句话说明。
- 未决：阻塞点、需要 L0 或用户决策的问题。
- 时间盒：单任务超时未完成时，上报当前进度与剩余项，不静默继续。

## 工作文件位置

本主题全部工作文件放 `agents/libos-generic-refactor-20261118/`。
