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

截至 2026-11-18 13:02 CST，`spawn_agent(model="step-5-preview")` 已被拒
**14 次**（探针 `probe_retry_1` … `probe_retry_14`），
时间跨度 **08:45 → 13:02（约 4 小时 17 分）**，错误稳定为
`Unknown model step-5-preview`，可用集始终固定为
`gpt-6.2-sol / gpt-6.2-astra / gpt-6.1-terra / gpt-6.1-sol / claude-opus-4-7-1`。

重试节奏：本回合内以 2–4 分钟间隔持续重试，期间穿插只读核查
（不是空转等待）。期间机器 load 从 45+ 降到 9.01，**模型可用性与机器负载无关**，
可排除"机器忙导致模型不可用"的解释。

**结论：这是账号/框架侧的模型授权问题，不是本仓库可控的瞬时抖动。**
`spawn_agent` 的工具说明里列有 `step-5-preview`，但 runtime 的可指定集合
与之不一致——说明文档集合 ≠ 运行时集合。
按用户裁定 R5，L0 继续重试，不换模型、不派实施代理。

## 6. 环境与资产补充核查（12:5x，只读）

### 6.1 Chromium 实际可用（推翻了旧记录）
- `/snap/bin/chromium`、`/usr/bin/chromium-browser` 均在 PATH 中；
  `~/.cache/ms-playwright/` 有 `chromium-1243`、`chromium_headless_shell-1243`、`ffmpeg-1011`。
- 即 WS0 基线里「环境缺 chromium」的阻塞项**在当前机器上不成立**。
  WS4 的浏览器侧合同**具备可运行条件**，不应再以「缺 chromium」为由降级。
- 既有可用的真实浏览器 fixture：`scripts/fixtures/libos-wait-api-browser.mjs`
  （真实 Chromium Worker + 按 wasm import 采样点注入时钟，明确不使用墙钟猜测竞态）。
  **但该文件目前是孤儿**：全仓无任何调用方（`grep -rn "libos-wait-api-browser"` 零命中）。

### 6.2 WS4 浏览器合同运行入口确认不存在
- 全仓 grep `deferred-contract` / `deferredContract`：**零命中**。
- `run.mjs` 只存在于两个 agents 工作目录：
  `agents/wasm-tombstone-followup/browser-fixture/run.mjs`、
  `agents/libos-contract/browser-perf/run.mjs`（后者是 perf harness，
  参数为 `[name, output, browserBin, policyPath]`，不是合同入口）。
- 结论：`plan-v1.md` WS4 验收里写的「browser 严格合同 `run.mjs --deferred-contract`
  由红转绿」**入口需从零重建**。这与交接摘要的判断一致，现由 L0 实测确认。
- **对 WS4 派工的影响**：第一阶段侦察必须把「重建入口的成本」列为独立评估项；
  若成本高，按 D4 走显式豁免登记（Native 侧证据 + 豁免说明），不得静默跳过。

### 6.3 wasm32 构建
- `cargo +nightly-2026-09-05 build -p libos --target wasm32-unknown-unknown`
  通过，18 条 warning，与既有记录一致。

### 6.4 deferred_reclamation 合同是 feature 门控的（重要）
- 不带 feature：`tests/deferred_reclamation_contract.rs` 编译出 **0 个用例**
  （极易误判为"没有测试"或"已通过"）。
- 带 `--features verification-harness`：**3 个用例**。
- WS4 派工单与验收命令必须显式带 `--features verification-harness`。
