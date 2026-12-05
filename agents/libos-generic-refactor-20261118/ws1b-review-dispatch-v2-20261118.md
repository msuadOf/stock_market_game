# WS1b 独立复核派工单 v2（2026-11-18 09:35，L0）

> **身份锁定**：你是 L0（会话主 agent）派发的**独立复核 subagent**，不是主 agent。
> 不得以主 agent 身份写任何文件，不得派生 subagent，不得联系用户，不得修改任何被审文件。
> **禁止读取** AGENTS.md / ROLE.md / memory/ 等治理文档（历史事故：读过它们的新 agent
> 会产生"我是主 agent"的幻觉并越权写文件）。你不需要它们就能完成本任务。
> **唯一产出**：`agents/libos-generic-refactor-20261118/ws1b-review-v2-<你的agent名>.md`。
> **时间盒 30 分钟**。本机 load 45+（他人任务占满约 40 核），命令会慢，如实记录耗时。
> 做不完就按已完成部分给结论，并显式列出未覆盖项——**不要静默拖延，不要伪造结果**。

## 被审对象

WS1b 批次：`packages/libos` 访客主 Worker 角色名 `engine` → `primary` 全量改名 +
术语守卫修复（F2）+ 宿主同步。**纯命名改动**声称。

- 派工单（命名表 + 规则 A/B/C）：`agents/libos-generic-refactor-20261118/ws1b-plan.md`
- 实施者自报记录：`agents/libos-generic-refactor-20261118/ws1b-impl-record-20261118.md`
- 原始日志：`ws1b-red.log`（红步）、`ws1b-green.log`（绿步）
- diff：`git diff HEAD`（48 个 unstaged）+ `git diff --cached`（3 个 R100 rename）；
  基线 commit = `bb342e03`

## 你只需做这 7 步（不要扩展）

1. 读 `ws1b-plan.md` 的命名表与规则 A/B/C；读实施记录 §3/§4。
2. `git diff HEAD` 与 `git diff --cached` **全量过目**。
3. 跑这 4 条命令，记录原始输出：
   - `cargo test -p libos --test terminology_guard`
   - `node --test scripts/libos-browser-boundary.test.mjs`
   - `grep -rn "facadeEngine\|EngineSupervisor\|ENGINE_ID\|markEngineUnallocated\|bootstrapEngine\|bindEngineTransport\|FACADE_ENGINE_BOOTSTRAP\|facade-engine\|engine-supervisor" packages/libos apps/web/src scripts`
   - `git diff HEAD | grep -E "^[+-]" | grep -v "^[+-][+-]" | sed -E 's/engine/primary/g; s/Engine/Primary/g; s/ENGINE/PRIMARY/g' | grep -vE "terminology_guard|REGISTERED_RESIDUE|incidents-20261118|排序|death,|DEAD|DEATH|primary: primary" | sort | uniq -c | sort -rn | head -40`
4. 自行做一遍 diff 纯度归一化残差分析（上面第 4 条是起点，你可以改进方法）。
5. 回答门禁三问（见下）。
6. 处理重点疑点 S1~S5（见下）。
7. 写产出文件。

## 门禁三问（逐问明确回答）

1. **大 A 语义**：这是纯命名改动，是否真的零行为变更？有没有改变或模糊任何
   交易 / 结算 / 存档 / 撮合语义？
2. **必要性与最小范围**：每个改动文件是否都落在命名表 / 规则 A/B/C 内？
   规则 B（宿主自有词汇保留）与规则 C（libos 与宿主的共享契约必须两端同步）
   的界线执行是否一致？有无借机重构或无关改动？
3. **边界测试与跨层一致性**：改名完整性（尤其"校验 libos 角色/协议枚举值"的
   消费方）、守卫测试质量、Rust/TS/wire 三层是否同源无漂移。

## 重点疑点（请独立判断，不要转引任何人的结论）

- **S1（纯文案一致性）**：`packages/libos/browser/facade-primary-handshake.ts` 有两处
  错误文本被改成 `primary DEATH ...`，而同函数内另两条仍是 `DEAD ...`。
  判断：(a) 回退为逐字改名 `primary DEAD ...`（最小范围），还是 (b) 四条统一为 DEATH。
  查一下仓库内有没有测试或断言依赖这两种文本。
- **S2（范围外必要改动）**：`apps/web-wasm/src/lib.rs` 的 `TombstonePrimaryLayout.engine`
  → `primary` 不在派工单文件枚举内。独立验证：该字段是否真的经 serde 序列化为 JS 可见
  契约？除此之外还有没有其他 Rust→JS 契约字段被漏改或错改？
- **S3（枚举值漏改风险）**：实施者自报 `engine-control-client.ts`（3 处角色白名单）与
  `error-details.ts`（1 处）是计划枚举遗漏，已修。请全仓再搜一遍还有没有同类
  "校验 libos 角色/协议枚举值"的漏网者（搜 role、布局键名、消息 type 白名单）。
- **S4（守卫质量）**：`tests/terminology_guard.rs` 的 BANNED/REQUIRED 是否一一对应且
  真实命中？"残留不得与 BANNED 冲突"、"清单非空"、"新文件落盘且旧文件不存在"三条
  新断言是否有效？有没有绕过路径？
- **S5（证据链）**：实施记录称全量 web 套件 "338 文件 327 过/11 挂，基线 326/12"，
  但 `ws1b-green.log` 里没有逐文件原始证据。你**不必**重跑全量套件（太慢），
  只判读这是记录方法学差异还是数字失实。

## 已有的自验记录（仅供参考，不是结论，不得转引为证据）

`agents/libos-generic-refactor-20261118/ws1b-independent-review-20261118.md`
是一份**由主 agent 自己写的自验记录**（因为 `spawn_agent` 一度被怀疑损坏，
派出 4 个代理全部零产出）。它的独立性弱于项目门禁要求，所以 L0 才派你。
你可以读它、可以挑战它、可以发现它错在哪——但**不得**把它的数字当成你的证据。
你的记录里要分开写「他人声称 X」与「我实测 X」。

## 输出格式

写 `agents/libos-generic-refactor-20261118/ws1b-review-v2-<你的agent名>.md`：

- 作者身份与独立性声明（你未实施 WS1b 任何改动；你不是实施者的下级）
- 结论：通过 / 有条件通过 / 不通过
- 门禁三问逐问回答
- 发现清单分级：BLOCKER / SHOULD-FIX / NOTE
- 你**实际执行**的命令与原始结果摘要
- 明确意见：**是否可以提交**（提交由 L0 决定，你只给门禁意见）

## 纪律

- 只读审查；唯一写操作是你自己的复核记录 md。
- 不伪造命令输出；跑不动的命令如实写"未执行"并说明原因。
- 发现任何人的核验有错（数字不符、方法不当），按 BLOCKER/SHOULD-FIX 上报，不为尊者讳。
