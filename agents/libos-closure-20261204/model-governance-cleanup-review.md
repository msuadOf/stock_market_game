# 模型治理清理独立复核（2026-12-04）

## 结论

**通过。** 本次审查未发现必须修问题。模型搭配文件保持删除，非模型约定已迁移，现行文档中的旧模型路由与 `step-5-preview` 已清理，R5 的非模型事实与技术证据已保留，memory 不再包含 L0 写码的长期特例，AGENTS/ROLE 未扩大 L0 写码权限。

提交时必须显式包含尚未跟踪的 `agents/libos-generic-refactor-20261118/l0-verification-20261118.md`，否则原 R5 核查文件中的技术证据不会进入提交。

## 必须修

无。

## 建议修

1. **将技术证据新文件纳入提交集合。** `agents/libos-generic-refactor-20261118/l0-verification-20261118.md` 当前为 `??`。它保留了被删除的 `l0-verification-r5-20261118.md` 中的测试结果、机器状态、WS5 资产、Chromium/浏览器合同入口、WASM 构建与 feature 门控证据。提交时应使用显式 pathspec 纳入，不要依赖 `git commit -a`。

## 可接受

1. **模型搭配文件保持删除。** `agents/development-main/branch-convergence-2026-11-01/model-policy.md` 在工作区为 `D`，未恢复。其他 worktree 中的同名文件属于独立工作树，不是当前分支的提交内容。
2. **非模型约定已迁移。** 原 `model-policy.md` 的测试优先级与复用约定已迁入 `docs/testing.md` §4；KISS 与必要架构层次约定已迁入 `ROLE.md`「纪律要点」。
3. **旧模型路由/preview 已清理。** 在 `AGENTS.md`、`ROLE.md`、`docs/testing.md`、`memory/**`、`agents/libos-generic-refactor-20261118/**` 中检索 `step-5-preview`、旧 `gpt-6.*` 路由、`codex-companion` 等活跃路由标识，无命中。`docs/testing.md` 的 `production preview` 与 Vite preview 是浏览器测试概念，不是模型 preview。
4. **R5 引用已修复。** 派工单不再引用已删除的模型偏离文件，也不再复制旧模型名；`l0-rulings-20261118.md` 仅保留 R5 的非模型事实，并明确原 R5 已删除、现行规则见 AGENTS.md。
5. **R5 技术证据保留。** 新文件 `l0-verification-20261118.md` 保留原核查记录中的 91/94/5 项测试结果、feature 门控说明、机器负载、WS5 资产清单、Chromium 与浏览器合同入口结论、WASM 构建和派工单就绪状态；仅删除模型重试与模型授权相关内容。
6. **memory 的 L0 骨架代码特例已删除。** `feedback_collaboration_mode.md` 明确 L0~L2 不写业务/测试代码的规则不设长期例外；任务级临时授权须限定范围与期限，且不得写入长期 memory。相关模型路由 memory 文件已删除，memory 内无这些删除文件的链接或 wiki 引用。
7. **AGENTS/ROLE 未扩大 L0 写码权限。** AGENTS 仍禁止 L0 编写或修改业务/测试代码；新增运营例外只允许 L0 在工具受限时直接派发实施/复核 agent，并明确 L0 仍不得写代码。ROLE 继续规定主 agent 只做对话与协调。
8. **更名与删除文件引用完整。** 当前 memory 与受审 LibOS 工作记录中没有指向已删除 memory 文件或已删除模型偏离/核查文件的活跃引用。仓库其他历史审计文档仍提到旧 memory 文件名，但属于历史证据记录，不是现行导航链接；保留它们符合“不误删历史证据”。
9. **未发现误删无关历史证据。** 删除集中在模型搭配、旧模型路由、旧 R5 模型裁定与技术核查中的模型重试部分。非模型工作流纪律、证据链、独立复核、性能实验闭环、每日节奏与历史实施事实均仍保留。
10. **大 A 语义无影响。** 本批仅修改治理、测试说明、memory 与历史工作记录，没有修改交易、结算、存档、撮合代码或契约。

## 验证

- `git diff --check -- AGENTS.md ROLE.md docs/testing.md 'memory/**' 'agents/libos-generic-refactor-20261118/**'`：通过，无空白错误。
- 完整读取受审范围的未提交 diff，并读取新文件 `l0-verification-20261118.md`。
- 限定检索旧模型路由标识：受审现行文档与工作记录无 `step-5-preview`、旧 `gpt-6.*` 路由或 `codex-companion` 命中。
- 检索已删除文件名：memory 与受审 LibOS 工作记录无活跃残留引用；其他命中均位于历史审计/状态证据目录。
- `git status --short` 确认 7 个受审文件保持删除，且 `l0-verification-20261118.md` 为未跟踪新文件。
- 未运行代码测试：本批没有业务代码、测试代码或运行时契约改动。

## 可否提交

**可以提交。** 前提是提交集合显式包含 `agents/libos-generic-refactor-20261118/l0-verification-20261118.md`，并继续保持模型搭配文件与旧模型路由文件删除。
