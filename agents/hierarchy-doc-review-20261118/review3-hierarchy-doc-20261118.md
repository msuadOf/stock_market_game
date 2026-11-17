# 独立复核记录：2026-11-18 Agent 层级文档更新（review3）

- 复核人：`/root/hierarchy_doc_review3`（L0 派生的 fresh subagent，未实施本批改动）
- 复核对象：工作区未提交 diff 全量 8 个文件（`git status --porcelain` 实测，无未跟踪文件）
  - `AGENTS.md`、`ROLE.md`、`memory/MEMORY.md`、`memory/feedback_collaboration_mode.md`、
    `memory/feedback_haiku_for_mechanical.md`、`memory/feedback_native_subagent_models.md`、
    `memory/project_team_operating_model.md`、`memory/reference_subagent_model_routing.md`
- 复核性质：只读审查；未修改任何被审文件，未运行被测代码（本批无代码改动）
- 结论：**通过，附 1 项 SHOULD-FIX 与 5 项 NOTE**（详见下文）

## 一、正向核验（有证据）

1. 层级表 L0–L4 自洽：派生关系、允许产出、明确禁止三列无互相矛盾；细则 1–7 与表格一致。
2. 模型硬约束可执行：AGENTS.md 细则 1 要求的 `step-5-preview` 在本环境模型列表中真实存在
   （已对照当前会话可用模型清单）。
3. 权威移交正确：ROLE.md 顶部与「角色配置的权威来源」均改为指向 AGENTS.md「Agent 层级与职责分工」，
   旧内容标记为历史而非删除，符合「旧日志与密封证据不改写」。
4. 独立复核门禁未被弱化：大 A 门禁原文保留；细则 7 只增加「不是实施者下级」的约束，是收紧不是放宽。
5. 大 A 语义无影响：本批仅文档，无 engine/web/server/desktop 代码、无测试、无存档/API 契约改动
   （`git status` 证明范围仅 8 个 md）。
6. 必要性/最小范围：改动是落实用户 2026-11-18 决定所需的最小集合；未发现顺手改无关逻辑。

## 二、发现

### S1 SHOULD-FIX：旧模型强制指令残留，与新硬约束直接冲突

- 证据：`memory/feedback_verify_before_reject.md` 全文（尤其 How to apply 与末段）
  「必须先用 Codex astra (gpt-6-astra high) 独立审查」「没有 Astra 的'方案性 vs 实现性'判断，一律不关闭」；
  `memory/MEMORY.md:19` 索引行同样写「先用Codex astra交叉验证」。
- 问题：AGENTS.md 细则 1 规定 subagent 一律 `step-5-preview`（硬约束）。该 memory 是现行指令而非历史记录，
  照其执行会派生非 `step-5-preview` 模型，违反硬约束。本批指针更新覆盖了 6 个 memory 文件，漏掉这一个。
- 建议：在该文件与 MEMORY.md:19 增加 2026-11-18 注记——验证者改为 fresh `step-5-preview` agent
  （按层级由主控层派发），「否定前先验证」的纪律本身保留有效。

### S2 SHOULD-FIX：MEMORY.md 索引行未随本次指针更新

- 证据：`memory/MEMORY.md:18`「机械任务用 Haiku … 唯一来源=仓库根ROLE.md，此为指针」。
- 问题：同行 1–2 已更新为四级层级与 step-5-preview；第 18 行仍把 Haiku 实习生规则呈现为现行规则，
  且未标历史。被引文件 `memory/feedback_haiku_for_mechanical.md` 顶部已写明该约定自 2026-11-18 起被取代。
- 建议：同步加历史标记或改写为「Haiku 实习生规则已废，机械任务派 L3/L4」。

### S3 NOTE：memory frontmatter 描述/时间戳不一致

- `memory/feedback_native_subagent_models.md` 的 `description` 仍写「当前规则唯一来源为ROLE.md」，
  正文已改为 AGENTS.md。
- `memory/feedback_haiku_for_mechanical.md` 的 `description` 仍把 Haiku 规则呈现为现行，
  且 `modified: 2026-10-16` 未随 2026-11-18 正文更新而 bump
  （对照：`feedback_collaboration_mode.md` 已 bump 到 2026-11-17T18:40:37Z）。

### S4 NOTE：ROLE.md 归属错误

- `ROLE.md`「性能实验闭环（强制，摘自 AGENTS.md）」一节：现行 AGENTS.md 中不存在该节
  （`grep -n "性能实验\|负结果" AGENTS.md` 无命中），归属表述失实；该节内的 Sol/Luna 也未标历史
  （「标准工作流」节有对应注记，本节没有）。

### S5 NOTE：仍生效章节中的旧角色名无映射

- ROLE.md「每日节奏」「纪律要点（全员）」仍使用 Leader/上司/主 agent。新层级表已标历史，
  但这些词与 L0/用户的对应关系未写明。按 AGENTS.md「冲突时以层级节为准」不构成矛盾，仅清晰度问题。

### S6 NOTE：AGENTS.md 细则 4 的跳级示例不完整

- 细则 4 只举例「小任务允许 L1 直接派生 L3」，未明确 L0 是否可直接派生 L3/L4。
  按表格，L0 派生的 agent 即 L1，而 L1 明确禁止写业务/测试代码；若主 agent 想为小任务直接派实施者，
  层级归属不清。总则「控制层派生实施层」可覆盖，但建议显式一句。

### S7 NOTE：细则 7 对 L0 自身产物的独立性上限

- 细则 7 要求审查者为「兄弟分支或上级另派」；L0 无兄弟亦无上级。L0/用户层级的文档改动只能
  由「未实施的 fresh agent」近似满足独立复核（本批即如此）。建议显式承认该结构性上限，
  避免门禁被读成「可由自己人随手审」或「永远无法满足」。

## 三、已核查但判定为「应保留的历史」，不建议改

- `docs/implementation-gaps.md:61`「以最多 20 个同时在途的 `gpt-6-luna medium` 分批全文阅读」——
  过去审计操作的如实记录，按「历史证据不改写」保留。
- ROLE.md 旧模型约定、旧角色层级表、实习生（Haiku）规则——已标历史。
- `memory/feedback_no_hardcoded_parallelism.md`「否决 Astra 提出的 p* 模型」、
  `memory/project_engine_perf_1000x.md` 的 Astra 归因——历史事实陈述。

## 四、复核命令留痕

```
git status --porcelain                      # 仅 8 个 M，无未跟踪文件
git diff AGENTS.md ROLE.md memory/          # 全量 diff 审阅
grep -rn -E "gpt-6-luna|gpt-6\.1-sol|codex-companion" docs .github scripts apps packages *.md
grep -rn -E "唯一权威|唯一来源" --include="*.md" .   # 权威指向核查
grep -n "性能实验\|负结果" AGENTS.md        # S4 归属核查（无命中）
```

修复与再复核安排由 L0 决定；S1/S2 属文档修订，修复后仍需一名未实施修复的 agent 复核。
