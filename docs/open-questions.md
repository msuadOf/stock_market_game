# 开放问题 (Open Questions)

> 当前进度核对见 [work-status.md](work-status.md)；旧方案日期不代表当前尚未实现。

> 这里是**尚未敲定**的关键技术决策。每解决一个 → 写一条 ADR（[`decisions/`](decisions/)）→ 在此标记为已解决。
>
> AI 协作铁律：**未敲定前，AI 不得擅自为这些问题定方向。** 触及时须上报人类讨论。

Escrow 的阶段安排和九条分歧以 ADR-0017 为已决契约，不因验证工具重构重新开放。
**范围外历史要求：** Task 9 旧引擎密封语料比较为 **9/10 INCOMPLETE**；旧适配栈已批准
退役，该比较不是本轮 LIBOS 收尾门禁。缺失的
`equivalence:normal-multi-leg-terminal` 旧侧零现金且正常多段终态被接受的见证仍未找到，
不得补造旧见证或把其他场景改名为通过。历史结论见
[corpus-diff.md](../.omo/evidence/escrow-parallel-engine/task-9/corpus-diff.md)
与 [historical-witness-audit.md](../.omo/evidence/escrow-parallel-engine/task-9/historical-witness-audit.md)。
2026-12-10 收尾分支 `fix/libos-closure-20261208-final`（`b8cd5ff9`）已合并到本地
`main`，WS2 故障收尾顺序（`10f67b75`）与性能/语义边界测试（`667410e9`、`b8cd5ff9`）
已落库。

**✅ 已解决（2026-12-10）：LIBOS CPU v2 与 5% boundary 正式验收。** 最终正式性能
Action [`48607394677`](https://github.com/msuadOf/stock_market_game/actions/runs/48607394677)
状态为 `success`，源码 `c62a6350`，`pass=true`、`failures=[]`。CPU v2 正式文件
`scripts/performance/libos-end-to-end-budget-v2.json`（SHA256
`c667f117d22b6805ea3a97b28d6e6ab95a5b4b9ba2b69168c70968cd4927b66e`）分宿主绝对预算通过：
Native CPU/tick `3.04166667ms ≤ 5ms`，Browser CPU/tick `10.29166667ms ≤ 20ms`。吞吐、`p50`、`p95`
分别观测到 `-199.57609476985675%`、`-38.68125633782721%`、`-66.38858134461967%`，均低于 `30%` 上限。
`5% boundary` 的 Native/Browser 全部用例正式通过；Native `shutdown-wake`、`spawn-join`
与 Browser `clock-now`、`buffered-recv` 均为 512 对，Browser contracts 全部通过；authority
facts 与 ready receipt 一致。配对区间跨阈值仍按 `inconclusive` 保留为证据不足，不得静默改判。

CPU v2 已由人类批准并替代跨宿主 CPU 百分比门禁，本轮收口不再等待 Browser CPU 统计口径
ADR。Native CPU 是 server 进程 CPU，Browser CPU 是 Chromium 进程组 CPU，均不是 WASM
engine-only CPU；`cpuRiseDiagnostic.asserted=false`，跨宿主百分比只作诊断。历史
`48533716466` 的 v1 失败与其他历史失败或 `inconclusive` 记录原样保留，不作为 v2 通过证据，
也不由最终成功追溯改写。详见
[work-status.md](work-status.md#2026-12-10-libos-收尾合并与最终门禁状态cpu-v2-与-5-boundary-正式通过)。
缺失历史见证应列为证据缺口，不得补写旧输出、重命名为通过或伪造零现金接受经历。

---

## 🔴 阻塞型（影响骨架搭建，需优先定）

### Q1. 游戏核心引擎 (engine) 的实现语言？—— **最关键**

**✅ 已解决（2026-06-28）：Rust 编译为 WASM。** 详见 [ADR-0002](decisions/0002-engine-rust-wasm.md)。

---

### Q2. 后端语言：Rust 还是 Go？

**✅ 已解决（2026-06-28）：Rust。** 详见 [ADR-0003](decisions/0003-backend-rust.md)。

---

### Q3. 开源许可证？

当前 `LICENSE` 暂用 **MIT**（宽松、生态友好、适合游戏）。
备选：Apache-2.0（含专利条款）、GPL（强 copyleft，限制闭源衍生）。

**✅ 已解决（2026-06-29）：维持 MIT。** 详见 [ADR-0007](decisions/0007-three-deployment-frontend-framework.md) §7。

---

### Q4. 包管理器与 monorepo 工具？

**选项：**
- **A. npm workspace** — 零额外工具，本机已具备；功能够用。
- **B. pnpm workspace** — 更快、磁盘省（硬链接）、monorepo 体验更好；需先 `npm i -g pnpm`。

**✅ 已解决（2026-06-29）：pnpm workspace。** 仓库通过 `packageManager` 固定 pnpm 11.19.0；`pnpm-workspace.yaml` 已就位。详见 [ADR-0007](decisions/0007-three-deployment-frontend-framework.md) §7。

---

### Q5. 前端状态管理方案？

**✅ 已解决（2026-06-28）：Redux Toolkit。** 详见 [ADR-0004](decisions/0004-frontend-state-redux-toolkit.md)。

---

## 🟡 非阻塞型（Stage 1 可延后，但值得早想）

### Q6. UI 语言 / i18n 策略？

**✅ 首发范围已解决（2026-06-29）：全中文界面，不引入 i18n 框架。** 详见
[ADR-0007](decisions/0007-three-deployment-frontend-framework.md) §2。未来何时增加第二语言仍是产品层开放项，
届时必须先补 ADR，不能把当前硬编码中文误称为“已具备国际化”。

### Q7. 存档与持久化的范围？

**✅ Stage 1 范围已落地：** 一个浏览器快速存档槽 + JSON 文件导入/导出，内容为可确定性恢复的
权威 `SaveSlot`。存档先经过边界校验，再由 Rust engine 深度验证并原子恢复。

多存档槽、成就/完整交易历史、数据库持久化和云同步仍属于 Stage 2 产品决策，当前没有占位式承诺。

### Q8. 市场模拟的确定性？
- 市场行情是否需要"可回放/可复现"（便于测试 + 公平）？
- 若需要，随机数必须可注入种子（呼应 TDD：测试要能断言确定性结果）。

**✅ 已解决（2026-06-29）：种子化 PRNG（SplitMix64）存入 Session，可注入、可序列化、可重放。** 详见 [ADR-0005](decisions/0005-unified-engine-three-deployments.md) §4。
> 注意：随 ADR-0005 定调为「撮合驱动价格」，RNG 的用途从原「行情随机」迁移到「**NPC 下单决策的随机**」。

2026-09-30 现行边界核对：seed 不包含并发请求实际到达轨迹，不能单凭同 seed 要求不同
worker/自由调度产生相同成交账户与整局字节。固定输入的纯计算、已发生受理事实的重放和
存档恢复分别验证，详见 [testing.md](testing.md) 的“并发受理与重放的覆盖边界”。

### Q9. 游戏的"核心玩法循环"边界？
- 第一版（Stage 1）最小可玩 = 哪些功能？（买卖、行情、持仓、盈亏？是否含事件/新闻、止盈止损、多市场？）
- 这决定了 engine 第一批要 TDD 的模块清单。

**✅ 已解决（2026-06-29，2026-09-08 按 A 股基线修订）：tick 步进 + 宿主驱动；全订单簿撮合；对外固定 T+1；统一账户（NPC=玩家同构）+ 共享盘口撮合驱动价格。** 详见 [ADR-0005](decisions/0005-unified-engine-three-deployments.md)。

### Q10. 视觉风格与设计系统？

**✅ 已解决（2026-06-29）：** 亮色券商数据终端风格、Blueprint.js + AG Grid +
Lightweight Charts、桌面/移动响应式布局。详见 [ADR-0007](decisions/0007-three-deployment-frontend-framework.md)
与根目录 [`DESIGN.md`](../DESIGN.md)。

---

### Q11. NPC（散户 / 机构 / 游资）的 AI 行为模型？ ⭐ 新增（阻塞 market/account 的 NPC 部分）

ADR-0005 定调「统一账户 + 撮合驱动价格」后，NPC 是**主动挂单的 AI 参与者**（与玩家平权进同一 orderbook）。但三类 NPC 各自的**策略算法尚未敲定**：

- 散户（retail）：追涨杀跌？噪音交易？受市场情绪驱动？
- 机构（inst）：大单、方向性、可能护盘/砸盘？拆单？
- 游资（hot）：短线投机、拉抬/打压、快进快出？

**✅ 已解决（2026-06-29）：策略为独立模块 + Strategy trait + 每实例独立参数 + 可插拔扩展。** 首批三策略：散户=ZI噪音、机构=基本面价值(隐藏公允价V轨道+机构各异目标价)、游资=动量。玩家不走 Strategy。详见 [ADR-0006](decisions/0006-npc-strategy-module.md)。
> 研究基础：市场微观结构 + agent-based 模拟文献（ZI 泊松模型、基本面/趋势双因子、噪声交易者）。
> 后续每加新策略 = 新增 trait 实现 + 单测 + 工厂注册，不改现有代码。

**2026-09-10 方案更新；2026-09-30 实现状态核对：** 公司经营事实与披露分离、个人认识与持续计划已接入，共同隐藏 V 已在任务 26 删除。需要估值的 NPC 依据个人获知信息形成判断，非基本面 NPC 不必估值。方向见 [ADR-0016](decisions/0016-fundamental-factor-model.md)；上面的首批策略描述仅为历史记录，不再描述当前 V 机制。完整三宿主、发布与统计验收仍有缺口，见 [work-status.md](work-status.md)，不把逐任务实现等同于整项验收完成。

**2026-09-10 已敲定（任务 2 登记）：** 上述"具体模型与迁移待细化"已由用户批准的
`company-information-npc-intentions` 实施计划完成细化（已确认的完整领域契约：四行业完整
会计与报表、披露与个人获知分离、混合基本面/技术分析、持续交易计划、经历衰减、
母单并入计划执行、2030 默认开局、新存档格式不兼容旧档）。ADR-0016 状态更新为
accepted（方向）+ 计划契约对接；会计/日历/股东结算边界的官方依据与游戏假设登记在
[`docs/company-accounting.md`](company-accounting.md)、
[`docs/simulation-calendar.md`](simulation-calendar.md)、
[`docs/company-actions-design.md`](company-actions-design.md)。

Q11 的机构个人成本、风险压力与不利选择补充方向已于 2026-10-01 经用户讨论明确：
同风格也可因个人参数持有/加仓或暂停，逐机构触发与恢复门槛，仅依据本人真实买入
及观察，暂停买入而不自动强制卖出。具体公式及可替换参数假设见
[ADR-0026](decisions/0026-individual-institution-experience.md)，不再列为等待真实市场数据的问题。

### Q12. 封闭经济长期运行时，资金从哪里进入和退出？

**✅ 已解决（用户于 2026-09-30 确认，2026-10-01 登记）。** 资金不需要循环；允许佣金、
过户费和印花税退出参与者账户，使投资者现金总量逐渐减少。当前不新增投资者外部现金流，
不以资金池减少为理由补钱、返费、重置资金或制造对手盘。见
[ADR-0024](decisions/0024-shrinking-investor-cash-pool.md)。

市场按实际现金、股份、费用和交易规则继续处理请求；正常运转不等于保证持续成交，
缩量、缺少对手盘或零成交均须如实表达。策略层不得承担货币发行职责。

此前 2026-09-10 任务 2 为**公司经营侧**
补充了显式边界——公司经营收付款、商业借款/还款/利息/税费按公司经营账务规则执行并记账，
资金跨模拟边界的来源去向必须可追溯，不给 NPC 隐藏补钱；**股东侧**（分红/增发/
回购/清算）本发布完全不执行，仅设计边界见
[`docs/company-actions-design.md`](company-actions-design.md)。佣金/过户费/印花税
退出参与者账户的现状不变。公司经营与投资者资金隔离仍有效；旧 Q12 中基金申赎、
居民收入等候选不再作为当前待办，未来扩展需另有用户决定与 ADR。

---

## ✅ 已解决（参考）

| 问题 | 决策 | ADR |
|------|------|-----|
| Q1 engine 语言 | Rust → WASM | [ADR-0002](decisions/0002-engine-rust-wasm.md) |
| Q2 后端语言 | Rust | [ADR-0003](decisions/0003-backend-rust.md) |
| Q5 前端状态管理 | Redux Toolkit | [ADR-0004](decisions/0004-frontend-state-redux-toolkit.md) |
| Q3 许可证 | MIT | [ADR-0007](decisions/0007-three-deployment-frontend-framework.md) |
| Q4 包管理器 | pnpm workspace | [ADR-0007](decisions/0007-three-deployment-frontend-framework.md) |
| Q8 市场确定性 | 种子化 PRNG 存 Session，可重放 | [ADR-0005](decisions/0005-unified-engine-three-deployments.md) |
| Q9 核心玩法循环 | tick步进 + 全订单簿撮合 + 对外固定 T+1 + 统一账户 | [ADR-0005](decisions/0005-unified-engine-three-deployments.md) |
| Q11 NPC AI 行为 | 独立策略模块 + Strategy trait + 每实例参数 + 可插拔 | [ADR-0006](decisions/0006-npc-strategy-module.md) |
| Q12 长期投资者资金 | 不要求循环，允许资金池减少，不新增补钱或外部现金流 | [ADR-0024](decisions/0024-shrinking-investor-cash-pool.md) |
| 三宿主通信抽象 | 统一 HostUpdate 语义，保留 Worker/WS/Tauri 传输差异 | [ADR-0010](decisions/0010-unified-host-protocol-and-local-refresh.md) |
| LIBOS CPU v2 分宿主绝对预算 | Native 5ms、Browser 20ms CPU/tick 上限；正式 Action `48607394677` 通过 | 2026-12-10 人类批准；见 [work-status.md](work-status.md#2026-12-10-libos-收尾合并与最终门禁状态cpu-v2-与-5-boundary-正式通过) |
| LIBOS 5% boundary | Native/Browser 全部用例正式通过；配对区间跨阈值仍为 `inconclusive` | 2026-12-10 人类批准；见 [work-status.md](work-status.md#2026-12-10-libos-收尾合并与最终门禁状态cpu-v2-与-5-boundary-正式通过) |

（其余问题解决时，继续在此登记。）
