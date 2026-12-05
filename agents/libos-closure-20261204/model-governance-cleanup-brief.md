# 模型治理清理补口 brief

- 工作树：主仓 `/data1/baiyifan/workplace/stock_market_game`
- 只修改治理文档、memory 与历史台账说明；不得修改业务代码、测试、LIBOS 证据或 WS2 工作树。
- 不得 commit/push/stash/checkout/reset。

## 必须修复
1. `agents/development-main/branch-convergence-2026-11-01/model-policy.md`
   - 保持删除模型搭配文件。
   - 将原文件最后两条非模型约定迁移到 `docs/testing.md` 与 `ROLE.md`：
     - 测试优先覆盖关键行为与冒烟，复用现有工具/夹具；输入未变化不无理由重复测试；完整验收仍遵守门禁。
     - KISS 与必要架构层次并重，不得以简化削弱架构边界、测试或独立复核。
2. `agents/libos-generic-refactor-20261118/incidents-20261118.md`
   - 保留第 1—10 节非模型事故事实。
   - 删除第 11 节旧模型偏离/替代路由；保留通用纪律“工具或派生异常不豁免大 A 语义与独立复核，不得静默换模型或伪造复核”。
   - 清理 `step-5-preview`、旧模型名、旧可用模型集合与过期待裁定状态；历史事实改为模型中立描述。
3. `agents/libos-generic-refactor-20261118/l0-rulings-20261118.md`
   - R5 保持删除，R1—R4 不重编号。
   - 修复所有指向 R5 的失效引用：保留裁定日期、不允许换模型结论与非模型处置证据，改为引用 AGENTS.md 现行派生约定。
   - 清理“模型轮换”等旧路由描述。
4. 同目录历史派工/核查记录
   - `dispatch-debt-fix`、`dispatch-ws3`、`dispatch-ws4-phase1`、`dispatch-ws5`、`dispatch-independent-review`：固定模型名改为“按 AGENTS.md 现行细则 1 填写”。
   - `l0-solo-exception`、`ws1b-l0-status`、`wasm-shared-memory-correction`、`ws1b-review-v3-l0-third-check`、`ws4-impl-record`：去具体旧模型名，保留 runtime 无法派生的事实。
   - `l0-verification-r5-20261118.md`：保留技术证据，删除模型等待/重试背景；建议更名为 `l0-verification-20261118.md` 并检查引用。
5. `memory/feedback_collaboration_mode.md`
   - 删除“L0 可写骨架代码”长期特例；改为“L0~L2 不写业务/测试代码的规则不设长期例外，任务级临时授权须限定范围与期限并记录，不得写入长期 memory”。
   - “交给 Codex”改为“交给实施 subagent”。
6. `AGENTS.md`
   - 保留唯一现行 `step/step-5` 规则。
   - 在细则 2 补充：长期 memory、任务台账或历史派工单不得放宽权限；任务级临时授权须限定范围/期限并记录。
7. `ROLE.md`
   - 顶部明确层级/职责/模型约束以 AGENTS.md 为唯一权威。
   - “可信终审交经验更丰富的 subagent”改为按任务复杂度选择思考强度，所有 subagent 仍统一 step/step-5。
   - 增加只使用当前会话实际提供的 subagent 工具，不得以旧 CLI/旁路替代。
8. `memory/MEMORY.md`
   - 确认协作索引模型中立，无 preview/旧模型路由。

## 验收
- 在治理目录检索不得再有现行指令性的 `step-5-preview`、`gpt-6.1-*`、`gpt-6-luna`、`gpt-6.1-sol` 等旧路由；历史事实如必须保留须明确标为历史且非现行依据。
- R5 引用全部修复或明确标为已删除历史。
- `git diff --check` 通过。
- 独立 reviewer 复核没有误删非模型历史证据，没有扩大 L0 写码权限。
