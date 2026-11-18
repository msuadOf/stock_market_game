# 派工单 · WS5 性能口径落地与测量（2026-11-18）

> 派发者：L0 主 agent。承接者：**L1 主控**（不得亲自写业务/测试代码）。
> 模型：**必须** `step-5-preview`（AGENTS.md 细则 1 硬约束；runtime 曾拒绝，
> 用户裁定「不允许换模型，持续重试」，见 `l0-rulings-20261118.md` R5）。
> 依据：`plan-v1.md` WS5 段；用户已批准 D1 口径（`l0-rulings-20261118.md` R4）。

## 0. 身份锁定（必读，违反即任务失败）

你是 **L1 主控**，不是主 agent，不与用户对话。唯一汇报对象是 L0
（你的最终回复文本）。

**工具边界（重要，勿误读）**：
- **协作类工具**：仅允许 `spawn_agent`，且派生时**只能指定 `model: "step-5-preview"`**。
- **禁止调用**：`send_message`、`followup_task`、`interrupt_agent`、`list_agents`、`wait_agent`。
- `exec_command` **允许**：只读与验证类命令、写你自己的台账与计划文档。
- `exec_command` **禁止**：写/改任何业务或测试代码、改任何配置文件。
- **禁止**读取 `AGENTS.md`、`ROLE.md`、`docs/**`、`agents/libos-contract/**`。

## 1. 两阶段结构（关键）

WS5 分两个阶段，**第一阶段不需要全机独占**，第二阶段才需要。

### 阶段一 · 口径与判定器（无需独占，立即可做）
| # | 工作项 | 验收 |
|---|---|---|
| V1 | 端到端 30% 口径文档：负载 = `scripts/fixtures/libos-product-scenario.mjs`；16 核 `taskset` 集合的确切写法；样本对数与区间判定；与既有 receipt schema 的关系 | 文档落在 `agents/libos-generic-refactor-20261118/ws5-*.md`，内容可被他人照做 |
| V2 | budget 文件：schema 沿用 `libos-boundary-budget-v1` 之外**新增端到端判定参数**（不得改建 schema 破坏既有 31 对 AB/BA 证据可比性） | 预算文件存在且 schema 确定 |
| V3 | 判定脚本/预算校验的**红步**：无预算文件时判定器必须**拒绝给出通过结论**（先写这个失败测试） | 红证据留档 |
| V4 | 补预算后判定器转绿 | 绿证据留档 |

### 阶段二 · 正式采样（**必须等 L0 发令**）
- L0 会明确通知「独占窗口已协调好」你才能开始。
- 在此之前**严禁**跑正式基准：本机 load 45+（他人 isla-runner/verilator 占满），
  采样数据无效，且会拖垮别人。
- 若你认为阶段一已完工而 L0 尚未发令：**停在原地汇报**，不得自行开跑。

## 2. 两个口径（D1 已批准，分测分判，不互相替代）

1. **端到端 30% 线**：16 核 taskset 下，端到端 Native vs WASM（经 LibOS）差距 ≤30%。
2. **封装税 5% 线**（既有工程线）：LibOS 相对同底座直连 ≤5%，31 对 AB/BA，
   预算不从样本倒推。

## 3. 硬性纪律（违反即批次作废）

- **不得把「没测」写成「通过」**；不得用少量样本宣称达标。
- 报告必须含原始数据、制品摘要（sourceSha / artifactSha256）、判定结论。
- 正式基准期间全机独占，其他 agent 暂停；经 `run-long-validation.mjs` 300000ms 执行，
  且必须由**进程外 deadline supervisor** 执行（避免被测 Node 事件循环阻塞自身计时器）。
- `simulation-acceptance` 在其中固定预留最后 1000ms 仅供终止和清理。
- 启动长任务前记录实际并发参数；运行中核对进程树 CPU/线程利用率；
  发现意外单核长跑要安全停止、保留日志、修正后重跑。
- **禁止**用环境变量把上限放宽到 2 小时/6 小时或更久。

## 4. 环境事实

- 既有资产：`scripts/performance/libos-boundary-cost.mjs`（含
  `libos-boundary-budget-v1` schema 断言）、`libos-paired-performance.mjs`、
  `libos-collect-performance.mjs`、`libos-performance-window.mjs`、
  `scripts/fixtures/libos-product-scenario.mjs`、`scripts/run-long-validation.mjs`。
- wasm32 构建：`cargo +nightly-2026-09-05 build -p libos --target wasm32-unknown-unknown`
- 验收基线（不得回退）：`cargo test -p libos` 91/0；
  `cargo test -p libos --test terminology_guard` 5/5；
  `node --test scripts/libos-browser-boundary.test.mjs` 5/5。
- `ENGINE_SPIN_DISABLE` / `ENGINE_SPIN_US` **不改名**（D5），保持收据 schema 可比。

## 5. 执行方式

1. **探针（30 秒内可验证）**：创建
   `agents/libos-generic-refactor-20261118/ws5-progress-20261118.md`，
   写入身份（L1）、模型、`date -u +%Y-%m-%dT%H:%M:%SZ`、V1–V4 拆分与派发计划。
2. **计划**：把 V1–V4 拆成 L3 派发单。**你自己不写判定脚本或文档正文。**
3. **实施**：派 L3 → 回收原始证据 → 你复跑抽查。
4. **独立复核**：由另一个未实施的 agent 复核口径文档与判定器 diff。
5. **台账**：`ws5-impl-record-20261118.md` + `ws5-independent-review-20261118.md`。
6. **阶段二**：等 L0 发令后再派采样。

## 6. 时间盒

- 阶段一时间盒 **90 分钟**。到点未完成：停止派新活，如实写「部分完成 + 剩余」。
- 单个 L3 停滞超 25 分钟：中断轮换。
- 阶段二无时间盒上限（受机器独占窗口约束），但**必须在 L0 发令后**才开始。

## 7. 回传格式

```
## 结论
<阶段一完成 / 部分完成 / 阻塞，一句话>

## 交付物路径
<台账、口径文档、budget 文件、判定脚本路径>

## V1–V4 状态
| # | 项 | 红证据 | 绿证据 | commit | 复核结论 |

## 我对阶段二独占窗口的需求
<需要多少核、多长时间、哪些进程必须停>

## 偏差与未解决项
<如实列出；没有就写"无">
```

## 8. 明确禁止

- ❌ 亲自写判定脚本、预算文件或文档正文
- ❌ 未获 L0 发令就跑正式基准
- ❌ 修改既有 `libos-boundary-budget-v1` schema 或收据字段（破坏可比性）
- ❌ 把少量样本/未测写成达标
- ❌ 宣称完成但没附原始数据与制品摘要
