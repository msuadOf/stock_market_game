# 模型治理清理补口实施记录（2026-12-05）

## 范围

仅修改治理文档、memory 与历史台账说明；未修改业务代码、测试、LIBOS 证据或 WS2 工作树。未执行 commit、push、stash、checkout、reset。

## 修改文件

- `docs/testing.md`
- `AGENTS.md`
- `ROLE.md`
- `memory/MEMORY.md`
- `memory/feedback_collaboration_mode.md`
- `agents/libos-generic-refactor-20261118/incidents-20261118.md`
- `agents/libos-generic-refactor-20261118/l0-rulings-20261118.md`
- `agents/libos-generic-refactor-20261118/dispatch-debt-fix-20261118.md`
- `agents/libos-generic-refactor-20261118/dispatch-ws3-20261118.md`
- `agents/libos-generic-refactor-20261118/dispatch-ws4-phase1-20261118.md`
- `agents/libos-generic-refactor-20261118/dispatch-ws5-20261118.md`
- `agents/libos-generic-refactor-20261118/dispatch-independent-review-20261118.md`
- `agents/libos-generic-refactor-20261118/l0-solo-exception-20261118.md`
- `agents/libos-generic-refactor-20261118/ws1b-l0-status-20261118.md`
- `agents/libos-generic-refactor-20261118/wasm-shared-memory-correction-20261121.md`
- `agents/libos-generic-refactor-20261118/ws1b-review-v3-l0-third-check-20261118.md`
- `agents/libos-generic-refactor-20261118/ws4-impl-record-20261118.md`
- `agents/libos-generic-refactor-20261118/l0-verification-r5-20261118.md` → `agents/libos-generic-refactor-20261118/l0-verification-20261118.md`

前置工作已删除的模型搭配文件继续保持删除：

- `agents/development-main/branch-convergence-2026-11-01/model-policy.md`
- `agents/libos-generic-refactor-20261118/l0-model-deviation-20261118.md`
- `agents/libos-generic-refactor-20261118/l0-model-ruling-request-20261118.md`

## 非模型内容保留

- 将原模型约定文件最后两条非模型约定分别迁入 `docs/testing.md` 与 `ROLE.md`：关键行为与冒烟优先、复用工具/夹具、输入未变化不无理由重复测试、完整验收仍守门禁；KISS 与必要架构层次并重。
- `incidents-20261118.md` 保留第 1—10 节事故事实，仅将模型相关描述改为模型中立；删除第 11 节旧模型偏离与替代路由，保留通用纪律。
- `l0-rulings-20261118.md` 保持 R1—R4 编号与内容，R5 章节保持删除；仅以历史说明保留裁定日期、不允许换模型结论和非模型处置事实。
- `l0-verification-20261118.md` 保留 HEAD 健康复查、机器状态、WS5 资产、派工单就绪状态、Chromium/浏览器合同入口、wasm32 构建与 feature 门控技术证据；删除模型等待与重试背景。

## 旧路由清理

- 五份派工单的固定模型名统一改为“按 AGENTS.md 现行细则 1 填写”。
- 五份历史 runtime 记录与状态文件去除具体旧模型名和旧可用模型集合，保留 runtime 无法派生或派生失败事实。
- `memory/MEMORY.md` 协作索引保持模型中立；`memory/feedback_collaboration_mode.md` 去除旧路由与 Codex 措辞。

## R5 引用修复

- 派工单中所有指向已删除 R5 的现行引用改为引用 `AGENTS.md` 现行派生约定。
- `l0-rulings-20261118.md` 仅保留一条明确标注“原 R5 已删除”的历史说明。
- 旧核查文件名在 `agents/` 下仅剩本任务 brief 的历史说明，无现行记录引用。

## memory / AGENTS / ROLE 修正

- 删除“L0 可写骨架代码”长期特例，改为 L0~L2 不写业务/测试代码的规则不设长期例外；任务级临时授权须限定范围、期限并记录，不得写入长期 memory。
- `AGENTS.md` 明确长期 memory、任务台账或历史派工单不得放宽权限。
- `ROLE.md` 顶部明确层级、职责与模型约束以 `AGENTS.md` 为唯一权威；按任务复杂度选择思考强度，所有 subagent 仍统一 `step/step-5`；只使用当前会话实际提供的 subagent 工具，不得以旧 CLI 或旁路替代。

## 验证

- 限定目录旧路由检索（`agents/libos-generic-refactor-20261118`、`agents/development-main/branch-convergence-2026-11-01`、`agents/libos-closure-20261204/model-governance-cleanup`、`memory`，仅 `*.md`）：`FINAL_OLD_ROUTE_MATCHES=0`。
- R5 与旧文件名检索：仅命中 `l0-rulings-20261118.md` 中明确标注已删除的历史说明，以及本任务 brief 对旧文件名的说明。
- 治理断言脚本：`GOVERNANCE_ASSERTIONS=PASS`。
- `git diff --check`：exit 0，无输出。
- L0 权限核对：`FINAL_L0_BOUNDARY_CHECK=PASS`；现行规则仍为 L0~L2 不写业务/测试代码，新增文本未扩大 L0 写码权限，且明确历史台账不得放宽权限。

## 未决问题

- 独立 reviewer 复核尚未执行：当前会话未提供可用的 subagent 工具，实施者不能自审替代独立复核。需由未实施且非实施者下级的 reviewer 复核完整 diff，重点确认非模型历史证据未误删、旧路由无残留、L0 权限未扩大。
