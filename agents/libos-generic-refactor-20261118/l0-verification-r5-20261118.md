# L0 只读核查记录（2026-11-18，模型等待窗口内）

> 背景：用户裁定 R5「不允许换模型，持续重试 step-5-preview」。
> 本窗口内 L0 不派任何 subagent，只做文档与只读核查。本文件记录核查结果。

## 1. HEAD 健康复查（`3af25c55` 之后，`1519e99e` 时点）

| 命令 | 实测 | 对照记录基线 |
|---|---|---|
| `cargo test -p libos` | **91 passed / 0 failed**（73 + 5 + 0 + 5 + 4 + 4 + 0） | 91/0 ✅ |
| `cargo test -p libos --features verification-harness` | **94 passed / 0 failed**（73 + 5 + **3** + 5 + 4 + 4 + 0） | 94/0 ✅ |
| `cargo test -p libos --test terminology_guard` | **5 passed / 0 failed** | 5/5 ✅ |

要点：`tests/deferred_reclamation_contract.rs` 在**不带** feature 时编译出
**0 个用例**，带 `verification-harness` 时有 **3 个用例**。
即 WS4 的目标合同测试是 feature 门控的——WS4 派工单必须显式要求
`--features verification-harness`，否则会误判为"没有测试/已通过"。

## 2. 机器状态

- `date` 2026-11-18 12:50 CST；`nproc` = 128；load average 18.71 / 18.81 / 24.01
  （早前记录为 45+，已下降；他人 isla-runner/verilator 任务部分结束）。
- 对 WS5 的影响：正式基准仍需**全机独占**窗口，load 18 时采样仍无效。
  L0 需在派 WS5 阶段二前与用户协调停机窗口。

## 3. WS5 既有资产清点（只读）

- `scripts/performance/`：`libos-boundary-cost.mjs`（内含
  `libos-boundary-budget-v1` schema 断言）、`libos-paired-performance.mjs`、
  `libos-collect-performance.mjs`、`libos-performance-window.mjs` 及其单测。
- `scripts/fixtures/libos-product-scenario.mjs`（+ 单测）。
- `scripts/run-long-validation.mjs`（+ 单测）。
- 结论：WS5 阶段一（口径文档 + budget + 判定器红绿）所需资产齐备，
  不需要新造基础设施；`libos-boundary-budget-v1` schema 必须保持兼容。

## 4. 派工单就绪状态（模型一恢复即可派）

| 批次 | 派工单 | 状态 |
|---|---|---|
| 既有缺陷修复（T1–T4） | `dispatch-debt-fix-20261118.md` | 就绪 |
| WS3 通用库品质 | `dispatch-ws3-20261118.md` | 就绪 |
| WS4 第一阶段（只读侦察） | `dispatch-ws4-phase1-20261118.md` | 就绪 |
| WS5 阶段一（口径 + 判定器） | `dispatch-ws5-20261118.md` | 就绪（阶段二需 L0 发令） |
| 独立复核（模板） | `dispatch-independent-review-20261118.md` | 就绪 |

## 5. 模型重试记录

截至本文件写入，`spawn_agent(model="step-5-preview")` 已被拒 **8 次**
（探针 `probe_retry_1` … `probe_retry_8`），错误稳定为
`Unknown model step-5-preview`，可用集固定为
`gpt-6.2-sol / gpt-6.2-astra / gpt-6.1-terra / gpt-6.1-sol / claude-opus-4-7-1`。
