# 复核记录：2026-11-18 层级文档更新 —— S1/S2 修复及 S3~S7 处理的再复核（review-fix）

- 复核人：`/root/hierarchy_fix_review`（L0 派生的 fresh agent，**未实施**本批任何改动；非实施者下级，满足独立复核）
- 复核对象：工作区未提交 diff 中 S1~S7 对应文件的**当前状态**（`git diff` + 文件全文 + mtime）
- 复核性质：只读审查；未修改任何被审文件，未运行被测代码（本批纯文档，无代码/测试/存档/API 契约）
- **范围说明（如实上报）**：本次未收到显式任务书文本。我按 agent 名（hierarchy_fix_review）、`review3` 记录中
  “S1/S2 修复后需再由一名未实施修复的 agent 复核”的要求、以及修复确已落地的事实，推断任务范围＝对
  S1/S2 修复（及其附带处理的 S3~S7）做独立再复核，并照此执行。若实际派发范围不同，请 L0 指正，我按正确范围补做。

## 一、修复范围与越权检查（mtime 取证）

修复者最近一次写入（mtime `2026-11-18 03:19:20 +0800`）触及 6 个文件：

| 文件 | mtime | 对应 finding | 是否属 review3 列项 |
|------|-------|--------------|---------------------|
| memory/feedback_verify_before_reject.md | 03:19:20 | S1 | 是（SHOULD-FIX） |
| memory/MEMORY.md | 03:19:20 | S1(:19)+S2(:18) | 是（SHOULD-FIX） |
| memory/feedback_native_subagent_models.md | 03:19:20 | S3 | 是（NOTE） |
| memory/feedback_haiku_for_mechanical.md | 03:19:20 | S3 | 是（NOTE） |
| ROLE.md | 03:19:20 | S4+S5 | 是（NOTE） |
| AGENTS.md | 03:19:20 | S6+S7 | 是（NOTE） |

- 其余 5 个改动文件（feedback_collaboration_mode.md / project_team_operating_model.md /
  reference_subagent_model_routing.md 等）mtime 停在 `2026-11-18 02:40:37`（原始 8 文件更新），
  未被修复者二次改动；未跟踪文件仅本目录复核记录。→ **无越权 / 无顺手改无关内容**。
- 修复者一并处理了 NOTE 级 S3~S7（review3 明示“是否连同 NOTE 一并处理，由 L0 决定”），属授权范围内扩项，非越权。

## 二、逐项核验结论

### S1 SHOULD-FIX：Astra 强制指令残留 —— **已解决**
- `feedback_verify_before_reject.md` 的 frontmatter description、Why、How to apply、教训段全部由
  “Codex astra / Astra”改为“fresh `step-5-preview` agent”，Why 段补“（模型以 AGENTS.md 细则 1 为准）”，
  教训段补“（2026-11-18 更新：验证者由 Codex astra 改为 fresh step-5-preview agent，按 AGENTS.md 层级由主控层派发；本条纪律本身不变。）”
- `MEMORY.md:19` 同步改为“先用 fresh step-5-preview agent 交叉验证”。
- 纪律内核（“否定前先验证”“方案性 vs 实现性”判断）**完整保留**，仅更换验证者身份。
- 全 memory/ grep `astra`（大小写不敏感）复核：无“现行指令”级 Astra 强制；剩余 4 处均属
  review3 判定“应保留的历史”（collaboration_mode 的“历史注记/不作为当前路由”、no_hardcoded_parallelism
  的“否决 Astra 的 p* 模型”史实、engine_perf_1000x 的“Astra 归因”史实、以及本条 2026-11-18 变更注记本身）。

### S2 SHOULD-FIX：MEMORY.md 索引行未同步 —— **已解决**
- `MEMORY.md:18` 改为“历史规则：Haiku实习生约定自2026-11-18起被层级规则取代，机械任务派 L3/L4”，与同文件 1~2 行一致。

### S3 NOTE：frontmatter 描述/时间戳不一致 —— **已解决**
- `feedback_native_subagent_models.md` description 由“唯一来源为ROLE.md”改为“现行层级与模型规则以AGENTS.md为权威”。
- `feedback_haiku_for_mechanical.md` description 标注“(2026-11-18起为历史规则)”；`modified` bump 为
  `2026-11-17T19:19:20.000Z`，与其写入 mtime `2026-11-18 03:19:20 +0800` 换算一致，符合仓库 UTC 约定（对照 collaboration_mode 的 18:40:37Z）。

### S4 NOTE：ROLE.md 性能实验闭环归属失实 —— **已解决**
- 标题由“性能实验闭环（强制，摘自 AGENTS.md）”改为“性能实验闭环（强制）”；节内改为
  “本节内容**早期**摘自 AGENTS.md，**现由本文件维护**”，并标注 Sol/Luna 为历史称呼、现行由 `step-5-preview` 相应层级承担。

### S5 NOTE：仍生效章节旧角色名无映射 —— **已解决**
- ROLE.md 顶部更新注记显式给出映射：“Leader=本会话主 agent（L0）、上司=用户、员工=L3/L4 实施层 agent”。

### S6 NOTE：AGENTS.md 细则 4 跳级示例不完整 —— **已解决**
- 细则 4 现明确：“**L0 不得直接派生实施层**——L0 派生的 agent 一律是 L1 主控，写码需求必须经 L1/L2 下达”。

### S7 NOTE：细则 7 对 L0 自身产物的独立性上限 —— **已解决**
- 细则 7 现明确：“L0 自身的文档产物在本树内找不到非下级审查者（其 subagent 皆为下级），由用户直接终审；本条约束针对 L1 及以下各批改动”。

## 三、一致性与语义影响

- 跨文件一致：MEMORY.md:2 “层级与模型唯一权威=AGENTS.md…，工作流纪律=ROLE.md” 与 ROLE.md:5、feedback_native_subagent_models 的权威划分一致；feedback_verify_before_reject 与 MEMORY.md:19 措辞一致；未发现互相矛盾。
- **大 A 语义影响：无**。本批纯文档（memory 指针 + AGENTS.md + ROLE.md），无 engine/web/server/desktop 代码、无测试、无存档/API 契约改动。
- 必要性/最小范围：S1/S2 为门禁要求；S3~S7 为授权扩项，均限定在 review3 已点名文件内，未扩散。

## 四、结论

**通过。** S1/S2 两项 SHOULD-FIX 已正确修复（含保留纪律内核 + 加注 2026-11-18 变更说明）；S3~S7 五项 NOTE 亦已妥善处理；无越权、无顺手改无关内容、无新增矛盾、无大 A 语义影响。按门禁，本批改动可进入提交环节；是否提交/推送由 L0 决定。

## 五、复核命令留痕

```
git status --porcelain
git diff memory/feedback_verify_before_reject.md memory/MEMORY.md AGENTS.md ROLE.md memory/feedback_native_subagent_models.md memory/feedback_haiku_for_mechanical.md
ls -la --time-style=full-iso memory/*.md AGENTS.md ROLE.md   # mtime 定修复范围
grep -rni "astra" memory/                                    # S1 完整性
cat memory/feedback_native_subagent_models.md memory/feedback_haiku_for_mechanical.md
grep -n "性能实验|负结果|Leader|上司|实习生|历史" ROLE.md
sed -n 细则4/细则7 AGENTS.md
```
