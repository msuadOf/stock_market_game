# ADR-0047：端到端 CPU 口径与分宿主绝对预算

- 状态：accepted
- 日期：2026-12-10
- 决策者：用户；AI 记录
- 关联：ADR-0010、0027、0043、0046

## 问题

端到端性能报告沿用同平台配对的 `cpuPerTickRisePct`，把 Browser 相对 Native 的
CPU 增长当作合格线。该指标把宿主成本与 engine 成本混在一起，又默认 Native 应作为
Browser 的 CPU 基线；不同的进程模型、运行时启动和测量窗会放大差异。它不能回答
本次产品运行在各宿主上实际消耗了多少 CPU，也不能直接约束 CPU 预算。

## 决策

### CPU 口径

- **Native**：单个 Server 进程在测量窗内**全部线程**的 CPU 时间；探针进程不计入。
- **Browser**：本次会话使用的**独立 Chromium 实例整组进程**在测量窗内的 CPU 时间；
  当前样本主要是 renderer，不排除同组 browser 或后续新增进程。
- 两者都是**宿主总成本**，都不是 engine-only；不得用这些数值推断 Rust engine 独占成本。
- 原始 `cpuNs` 与 `cpuByProcess`（`id`、`type`、`deltaNs`）必须随收据和报告保留。
  `cpuByProcess` 是诊断证据，不重算或覆盖 `cpuNs`。旧收据未提供 `cpuByProcess` 时不
  伪造明细；提供时必须校验并原样透传。

### 预算

使用 `libos-end-to-end-budget-v2`，比较报告为 `libos-end-to-end-comparison-v2`。
`gates` 必须且只能包含：

| 门槛 | 值 | 判定 |
| --- | ---: | --- |
| `throughputLossPct` | 30 | Browser 相对 Native 的最近秩中位退化 |
| `p50RisePct` | 30 | 同上，tick 延迟中位数 |
| `p95RisePct` | 30 | 同上，tick 延迟 p95 |
| `nativeCpuPerTickMaxNs` | 5,000,000 | Native CPU/tick 最近秩中位数 |
| `browserCpuPerTickMaxNs` | 20,000,000 | Browser CPU/tick 最近秩中位数 |

绝对 CPU 门槛取正整数纳秒/tick。三个百分数门的方向与既有合同一致，逐对比较后取
最近秩中位数；两个 CPU 门分别约束各宿主，不互相比较。

原 `cpuPerTickRisePct` 移出预算，只保留为诊断值，并显式标记 `asserted: false`；
即使 rise 超过 30% 也不触发失败。没有预算或 schema 不匹配仍拒绝给出通过结论。

### 预算依据

这是 GitHub-hosted `ubuntu-24.04` **4 vCPU runner** 的预算。初始 3 ms 与 12 ms 门槛
之后，三次正式 Action 运行的 CPU/tick 中位数为：

| Action | Native | Browser | CPU 门结果 |
| --- | ---: | ---: | --- |
| 48533716466 | 2.208 ms | 8.708 ms | 通过（3/12） |
| 48577920010 | 2.917 ms | 11.875 ms | 通过（3/12） |
| 48584916014 | 3.708 ms | 14.583 ms | 超过（3/12） |

观测范围为 Native 2.208–3.708 ms/tick、Browser 8.708–14.583 ms/tick。前两次通过而
第三次越线，说明 4 vCPU 共享 runner 的噪声足以让初始预算产生不确定性；这不是引擎
退化或单次异常样本的充分证据。因此将 CPU 门调整为 Native 5 ms、Browser 20 ms，相对
已观测最高值分别预留约 34.8% 与 37.2% 的余量，按三次运行范围保守制定，**不按单次
样本精确拟合**。其他三个百分数门仍为 30%，不在本次调整范围内。

原始 `cpuNs` 与 `cpuByProcess` 仍须随收据和报告保留；`cpuPerTickRisePct` 仍仅为诊断，
不参与通过判定。runner 并非专用物理机，结论必须绑定实际 CPU 集、运行环境和原始收据，
不能外推为其他机器或拓扑的性能保证。

### 不变合同

authority 深等、跨侧 `pairId` 配对、同 `batchId`、不复用 `measurementId`、features、
源码与制品身份、测量窗以及既有采集合同均不变。本 ADR 不改变 A 股交易语义。
