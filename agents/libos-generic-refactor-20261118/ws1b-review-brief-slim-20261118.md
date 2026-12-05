# WS1b 独立复核派工单（精简版，2026-11-18 09:00）

> **身份锁定**：你是 L0 派发的独立复核 subagent，**不是**会话主 agent。
> 不得以主 agent 身份写任何文件、不得派生 subagent、不得联系用户。
> **禁止读取** AGENTS.md / ROLE.md / memory/ 等治理文档（读了会产生身份幻觉）。
> 只读审查；**唯一产出**是本目录下 `ws1b-independent-review-20261118.md`。
> **时间盒 25 分钟**；本机 load 45+（他人 isla-runner/verilator 占满），命令慢，如实记录。
> 若时间盒内做不完，就按已完成的部分给结论，并显式写明未覆盖项——不要静默拖延。

## 被审对象

WS1b 批次：libos 访客主 Worker 角色名 `engine` → `primary` 全量改名 + 术语守卫 F2 修复。
- 派工单：`ws1b-plan.md`（命名表与规则 A/B/C）
- 实施记录：`ws1b-impl-record-20261118.md`（实施者自报，含 4 项偏差）
- 原始日志：`ws1b-red.log`、`ws1b-green.log`
- diff：`git diff HEAD` + `git diff --cached`（基线 bb342e03；3 个 R100 rename 在索引中）

## 只做这 5 步（不要扩展）

1. 读 `ws1b-plan.md` 的命名表与规则 A/B/C，读实施记录 §3/§4/§5。
2. `git diff HEAD` 与 `git diff --cached` **全量过目**（约 47 个文件）。
3. 跑这 3 条快命令（不要跑全量 web 套件、不要跑 wasm 构建、不要跑 tsc）：
   - `cargo test -p libos --test terminology_guard`
   - `node --test scripts/libos-browser-boundary.test.mjs`
   - `grep -rn "facadeEngine\|EngineSupervisor\|ENGINE_ID\|markEngineUnallocated\|bootstrapEngine\|bindEngineTransport" packages/libos apps/web/src scripts`
4. 回答门禁三问（见下）。
5. 写 `agents/libos-generic-refactor-20261118/ws1b-independent-review-20261118.md`。

## 门禁三问（逐问回答）

1. **大 A 语义**：纯命名改动是否真的零行为变更？有无改变/模糊交易、结算、存档、撮合语义？
2. **必要性与最小范围**：每个文件是否都在命名表/规则 A/B/C 内？规则 B（宿主词汇保留）与
   规则 C（共享契约两端同步）的界线执行是否一致？
3. **边界测试与跨层一致性**：改名完整性（尤其"角色枚举值校验类"消费方）、守卫测试质量、
   Rust/TS/wire 三层一致。

## 已知疑点（供参考，不是结论；你必须独立判断）

- **P2**：`apps/web-wasm/src/lib.rs` 的 `TombstonePrimaryLayout.engine`→`primary` 是派工单
  文件枚举外的改动。该 struct `#[derive(serde::Serialize)]`，经
  `serde_wasm_bindgen::to_value` 由 `wasm_tombstone_init_primary()` 序列化给 JS，
  TS 侧读 `{primary, ingress, publisher, death}`。请验证：① 该字段确为 JS 可见契约；
  ② 无其他 Rust→JS 契约字段被漏改或错改。
- **P6**：实施者自报 `engine-control-client.ts`（3 处角色白名单）与 `error-details.ts`
  （1 处）是计划枚举遗漏。请再全仓搜一遍还有没有同类"校验 libos 角色/协议枚举值"的漏网者。
- **P3**：`facade-primary-handshake.ts` 两处错误文本 `engine DEAD`→`primary DEATH` 是否可接受。
- **P1**：实施记录的全量 web 数字（327过/11挂 vs 基线326/12）在 `ws1b-green.log` 里
  没有逐文件原始证据。判断这是记录方法学差异还是数字失实。
  （L0 已用独立方法证实"零新增失败"；你不必重跑全量套件，只判读证据链。）
- **P7**：实施者进度文件时间戳比系统时间快约 9 分钟。用文件 mtime 与日志内 `date` 头
  交叉验证几个点，判断是无害习惯还是时间线造假风险。

## 输出格式

`ws1b-independent-review-20261118.md`：
- 结论（通过 / 有条件通过 / 不通过）
- 门禁三问逐问回答
- 发现清单分级 BLOCKER / SHOULD-FIX / NOTE
- 你**实际执行**的命令与原始结果摘要（分开写「L0 声称 X」与「我实测 X」）
- 明确意见：**是否可以提交**（提交由 L0 决定，你只给门禁意见）

## 纪律

- 不得修改任何被审文件；只写你自己的复核记录 md。
- 不得转引 L0 的数字当自己的证据；发现 L0 核验有错就按 BLOCKER/SHOULD-FIX 上报。
- 工作目录里的 `ws1b-l0-status-20261118.md`、`ws1b-commit-plan-20261118.md`、
  `ws1b-l0-commit-plan-20261118.md` 是台账/方案文件，不是你的复核依据；如要引用其中
  事实陈述，自行验证后引用。
