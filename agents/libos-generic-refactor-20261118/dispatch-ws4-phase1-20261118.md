# 派工单 · WS4 第一阶段：只读侦察 + 计划（2026-11-18）

> 派发者：L0 主 agent。承接者：**L1 主控**（不得亲自写业务/测试代码）。
> 模型：**必须** `step-5-preview`（AGENTS.md 细则 1 硬约束；runtime 一度拒绝该模型，
> 用户已裁定「不允许换模型，持续重试」，见
> `agents/libos-generic-refactor-20261118/l0-rulings-20261118.md` R5）。
> 依据：`plan-v1.md` WS4 段；用户已批准 D4 降级策略（`l0-rulings-20261118.md` R4）。

## 0. 身份锁定（必读，违反即任务失败）
**工具边界（重要，勿误读）**：
- **协作类工具**：仅允许 `spawn_agent`，且派生时**只能指定 `model: "step-5-preview"`**（保持全树模型一致）。
- **禁止调用**：`send_message`、`followup_task`、`interrupt_agent`、`list_agents`、`wait_agent`。
- `exec_command` **允许**：执行只读与验证类命令、写你自己的台账与计划文档。
- `exec_command` **禁止**：写/改任何业务或测试代码、改任何配置文件。


你是 **L1 主控**，不是主 agent，不与用户对话。
你**只能**用 `spawn_agent` 派生 L2/L3/L4，且**只能指定 `model: "step-5-preview"`**。
**禁止**向用户发消息、禁止读 `AGENTS.md`、`ROLE.md`、`docs/**`。
**可以**读：`agents/libos-contract/deferred-reclamation.md`、
`agents/libos-contract/tests-first-contract.md`、本派工单，
以及 `packages/libos/src/deferred_drop*`、`packages/libos/src/lib.rs`、
`packages/libos/tests/**`、`scripts/**` 下与 deferred reclamation 相关的文件。
你的唯一汇报对象是 L0（你的最终回复文本）。

## 1. 本阶段目标（第一阶段，**只读侦察 + 写计划，不写任何代码**）

WS4 是本轮唯一有真实语义风险的工作流。L0 要求**先 plan 再 TDD**，
因此第一阶段只做三件事：

1. **侦察**：查清 deferred reclamation 在 Native 与 WASM 两端的现状实现与差异。
2. **判红**：确认「WASM 侧为 Inline、Native 侧为 Queued」这一已知缺口
   在当前树上是否仍然存在，用**可复现的命令**证明。
3. **出计划**：写一份可执行的 L3 派发计划（第二阶段用）。

### 必须回答的问题（写进计划文档）

- Q1 WASM 侧 reclamation 的 owner 现在是谁？接口面（start/close 返回值语义：
  正常 true / 从未启动 false / 失败报错）现在长什么样？
- Q2 Native 侧 Queued 语义的权威定义在哪（哪个测试/哪段文档）？
- Q3 两端差异的**最小可验收异步结构**是什么
  （依据 `agents/libos-contract/deferred-reclamation.md`）？
- Q4 迁移步骤：先加接口与测试 → 再切生产 → 保留 Native 快路径，具体怎么排？
- Q5 浏览器侧严格合同 `run.mjs --deferred-contract` 的运行入口现在是否存在？
  若不存在（历史记录说已不存在），重建它需要什么，成本多大？
- Q6 环境阻塞有哪些（chromium 缺失？wasm 构建耗时？），哪些能自己解决？
- Q7 按 D4，**降级/豁免的判定条件**具体是什么（时间盒、失败模式），
  以及豁免登记应该写进哪个文档？

## 2. 硬性约束

1. **本阶段禁止写/改任何文件**，除了你自己的台账与计划文档
   （放在 `agents/libos-generic-refactor-20261118/` 下）。
2. **禁止跑会修改工作区的命令**（不得 `cargo build` 写进 `target/` 以外的产物、
   不得 `pnpm install`、不得改 `Cargo.toml`）。只读命令 + 已有构建产物复用。
3. **禁止派 L3 去写代码**。本阶段只允许派**只读侦察**型 L3
   （例如「读 X 并汇报 Y」），且必须同样锁定身份与模型。
4. 时间盒内答不完的问题，**明确写「未查明」**，不得猜测填充。

## 3. 环境事实

- wasm32 构建：`cargo +nightly-2026-09-05 build -p libos --target wasm32-unknown-unknown`
- 验收基线：`cargo test -p libos` 91/0；
  `cargo test -p libos --features verification-harness` 94/0；
  `cargo test -p libos --test terminology_guard` 5/5；
  `node --test scripts/libos-browser-boundary.test.mjs` 5/5。
- **⚠ `deferred_reclamation` 合同是 feature 门控的**：不带
  `--features verification-harness` 时 `tests/deferred_reclamation_contract.rs`
  编译出 **0 个用例**，极易误判为"没有测试/已通过"。你的一切判红/判绿
  **必须显式带 `--features verification-harness`**。
- **⚠ Chromium 实际可用**（L0 实测）：`/snap/bin/chromium`、
  `/usr/bin/chromium-browser` 在 PATH 中，且
  `~/.cache/ms-playwright/` 有 `chromium-1243` 与 headless shell。
  旧记录里"环境缺 chromium"的阻塞项**不成立**，不得再以此为降级理由。
- **⚠ browser 侧 deferred contract 运行入口确认不存在**（L0 实测）：
  全仓 grep `deferred-contract` / `deferredContract` 零命中；`run.mjs` 只存在于
  `agents/wasm-tombstone-followup/browser-fixture/` 与
  `agents/libos-contract/browser-perf/`（后者是 perf harness，非合同入口）。
  另 `scripts/fixtures/libos-wait-api-browser.mjs` 是**孤儿**（无调用方），
  但它是可参考的真实 Chromium 合同 fixture 形态。
- 因此 Q5（重建入口的成本）是本阶段**重点评估项**：若重建成本高，
  按 D4 走显式豁免登记（Native 侧证据 + 豁免原因与影响），
  **不得静默跳过，也不得以"缺 chromium"为由降级**。
- 本机 load 45+（他人占用）；`cargo test -p libos` 全量可能很慢，
  优先定向跑 `--test deferred_reclamation` 之类的单合同（若存在）。

## 4. 执行方式

1. **探针（30 秒内可验证）**：开工第一个动作创建
   `agents/libos-generic-refactor-20261118/ws4-phase1-progress-20261118.md`，
   写入身份（L1）、模型、开始时间（`date -u +%FT%TZ`）、侦察分工。
2. **侦察**：可派 1–2 个只读 L3 分头读（例如一个读 Rust 侧、一个读
   browser/TS 侧与 scripts 侧），你汇总。**每个只读 L3 的派工单必须含
   身份锁定 + 模型 + 只读约束 + 具体文件清单 + 回传格式。**
3. **判红**：用命令证明现状（红/绿），命令与输出原文贴进计划文档。
4. **出计划**：写
   `agents/libos-generic-refactor-20261118/ws4-plan.md`，内容：
   现状与差异、最小可验收异步结构、L3 派发拆分（每个任务一个卡片：
   文件范围 / TDD 步骤 / 验收命令 / 回传格式）、迁移顺序、
   时间盒与降级判定条件、风险清单。
5. **回传 L0**：L0 审阅后才会授权第二阶段（写代码）。

## 5. 时间盒

- 本阶段时间盒 **60 分钟**（wall-clock）。到点未完成：把已查明的与
  「未查明」的分开写清，汇报 L0，**不得用猜测补全**。
- 单个只读 L3 停滞超过 20 分钟：中断轮换。
- 连续 2 轮查不清同一个点：登记为「未查明 + 原因」，不钻牛角尖。

## 6. 回传格式

```
## 结论
<侦察完成 / 部分完成 / 阻塞，一句话>

## 交付物路径
<ws4-plan.md、ws4-phase1-progress-20261118.md>

## 现状判红证据
<命令 + 原文输出摘要>

## Q1–Q7 的回答
<逐条；未查明的写"未查明 + 原因">

## 我建议的第二阶段派发拆分
<任务卡片列表>

## 我对降级/豁免条件的建议
<具体可判定的条件>
```

## 7. 明确禁止

- ❌ 本阶段写/改任何代码或测试
- ❌ 派写代码型 L3
- ❌ 修改 `Cargo.toml` / `package.json` / 任何配置文件
- ❌ 用「应该是」代替实测证据
- ❌ 宣称侦察完成但没附命令与输出
