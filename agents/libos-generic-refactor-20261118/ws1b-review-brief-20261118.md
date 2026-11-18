# WS1b 独立复核派工单（2026-11-18）

> 你是**独立复核代理**：fresh agent，未参与 WS1b 实施，也不是实施者的下级。
> 只读审查，不修改任何被审文件；唯一产出是本目录下的复核记录 md。
> 禁止读取 AGENTS.md / ROLE.md / memory/ 等治理文档；禁止派生 subagent；
> 禁止与用户沟通。本机 load 45+，命令慢，如实记录，不伪造结果。

## 被审对象

WS1b 批次：libos 访客主 Worker 角色名 engine→primary 全量改名 + 术语守卫修复。
- 实施记录：`ws1b-impl-record-20261118.md`（实施者自报，含 4 项偏差）
- 派工单：`ws1b-plan.md`（命名表与规则 A/B/C）
- 原始证据：`ws1b-red.log`（红步）、`ws1b-green.log`（绿步+全量验收）
- 代码 diff：`git diff HEAD`（含 `git diff --cached` 的 3 个 R100 rename）；
  基线为 `bb342e03`，可用 `git worktree add /tmp/<name> bb342e03 --detach`
  （符号链接 node_modules）做纯净对照，用完 `git worktree remove --force`。

## 门禁三问（必须逐问回答）

1. **是否符合大 A 语义**：本批为纯命名改动，是否真的零行为变更？有无改变或模糊
   任何交易/结算/存档/撮合语义？依据是否可靠？
2. **是否需求所必需、是否最小范围**：每个改动文件是否都在命名表/规则 A/B/C 内？
   有无借机重构或无关改动？规则 B（宿主词汇保留）与规则 C（共享契约同步）的
   界线执行是否一致？
3. **有无遗漏的边界测试、跨层语义漂移或不必要复杂度**：改名完整性（尤其
   "角色枚举值校验类"消费方）、守卫测试质量、跨 Rust/TS/wire 三层的一致性。

## L0 已完成的自主核验（你不必重复全部，但可抽样挑战）

1. `cargo test -p libos` 91/0（基线 90，+1 新守卫用例）；`--test terminology_guard` 5/5；
   `--features verification-harness` 94/0（基线 93）。
2. wasm32 构建通过，libos lib 18 条警告与基线相同。
3. `cargo check ... --all-targets` 9 条警告（基线 11；差值正是 F2 的
   REGISTERED_RESIDUE 死代码警告及其汇总行）。
4. browser-boundary 5/5、check-web-release-wasm 20/20、build-targets 24/24、
   package-static-web 2/2、engine-clock-env 2/2。
5. tsc 恰好 2 个 error，与基线逐条相同（remote-restore.ts TS1294、tauri-host.ts TS2349）。
6. 全量 web 测试（run-web-tests.mjs + transform-types）：当前树真实失败仅
   `remote-lifecycle.test.ts` 3 个用例；L0 已在 pristine HEAD 复跑同一文件，
   同样 3 个用例失败（10过/3挂两边一致）→ 既有失败，零新增。
7. 旧名 grep：libos 内零残留（守卫自身与 ENGINE_SPIN_* 除外）；
   apps/web/scripts 内 wire 旧名零残留。
8. diff 纯度：全 diff 做 engine→primary（大小写变体）归一化后，残差仅
   ① 守卫文件重构（预期）② 排序键字面量 "death,engine,ingress,publisher"→
   "death,ingress,primary,publisher"（engine→primary 后字母序变化，正确）
   ③ 两处错误文本 "engine DEAD"→"primary DEATH"（文案与消息类型
   facadePrimaryDeath 对齐，无语义影响）④ L0 自己的 incidents 记录。

## 需要你重点审查的疑点（L0 列出，请给独立判断）

- **P1**：实施记录称"全量 web 338 文件 327 过/11 挂，基线 326/12，失败集⊆基线"，
  但 ws1b-green.log 的分片运行只显示 1 个真实失败文件（其余为连带中止），
  该 11/12 数字在日志里没有逐文件原始证据。请判断：这是记录方法学差异
  （如逐文件跑法）还是数字失实？结论不影响"零新增失败"（L0 已独立证实），
  但影响证据链可信度。
- **P2**：`apps/web-wasm/src/lib.rs` 的 `TombstonePrimaryLayout.engine`→`primary`
  是派工单文件枚举外的改动（实施者按规则 C 自行扩大范围并上报）。
  请验证：① 该字段确实经 serde 序列化为 JS 可见契约（grep
  `wasm_tombstone_init_primary` 的 TS 消费端与 primary 布局解析端）；
  ② 除此之外没有其他 Rust→JS 契约字段被漏改或错改。
- **P3**：`facade-primary-handshake.ts` 两处错误文本 DEAD→DEATH 是否可接受
  （纯文案）还是应回退为逐字改名。
- **P4**：规则 B 保留清单（实施记录 §4.5，28 个文件仍含宿主 engine 词汇）抽样
  5 个文件核对：保留是否都符合"宿主自有概念"（如 `createEngineSupervisor`
  宿主适配器、`InitializationPhase="engine"`、`engine-control-worker.*` where 标签、
  `VITE_ENGINE_DIAGNOSTICS`、`where: "engine::commit_tick"` 业务错误码）。
- **P5**：守卫质量：BANNED/REQUIRED 是否一一对应且都真实命中；
  "残留与 BANNED 不冲突"与"清单非空"断言是否有效；
  `访客角色模块已按新名落盘` 是否可能被"两文件同时存在/同时不存在"之外的方式绕过。
- **P6**：计划枚举缺陷（实施者自报 §4.2/§5）：只 grep 符号名会漏掉
  "角色枚举值校验类"消费方（engine-control-client.ts、error-details.ts 漏改后被
  全量测试抓到）。请全仓再搜一遍还有没有同类漏网者：搜索 libos 产出、
  宿主消费的角色/类型枚举值（如 `role`、`phase`、`type` 白名单、布局键名），
  确认除已修两处外无其他残留旧值。
- **P7**：实施者进度文件的时间戳标签比系统时间快约 9 分钟（如标注 08:05 的
  段落实际写入于 07:56 前后；日志头部 date 输出为真实系统时间）。
  请判断这是无害的记录习惯问题，还是存在其他时间线造假风险
  （用文件 mtime 与日志内 date 头交叉验证几个点）。

## 复核动作建议（可自行增减）

1. 读派工单与实施记录，逐条对命名表。
2. `git diff HEAD` + `git diff --cached` 全量过目（48 个受控改动）。
3. 跑关键命令抽样：守卫（两种 selector）、browser-boundary、tsc、
   以及 2~3 个被改最多的宿主测试文件（如 facade-engine-initialize.test.ts、
   engine-supervisor.test.ts、wasm-worker-ownership.test.ts）。
4. P1~P7 逐点给结论。
5. 写 `agents/libos-generic-refactor-20261118/ws1b-independent-review-20261118.md`：
   结论（通过/有条件通过/不通过）+ 逐问回答 + 发现清单（分 BLOCKER/SHOULD-FIX/NOTE）
   + 你实际跑过的命令与原始结果摘要。

## 回传格式

最终回复给出：结论、发现分级清单、你实际执行的验证命令及结果、
以及"是否可以提交"的明确意见（提交由 L0 决定，你只给门禁意见）。

## 独立性追加要求（2026-11-18 08:45 补，L0）

- 本复核单中「L0 已完成的自主核验」与「疑点 P1~P7」**只是定位线索，不是结论**。
  你必须独立跑命令、独立读 diff、独立形成判断；不得转引 L0 的数字当成
  自己的证据，也不得因为"L0 已验证过"而跳过。你的记录里要分开写：
  「L0 声称 X」与「我实测 X」。
- 若你发现 L0 的核验本身有错（例如数字不符、方法不当），那是有效发现，
  按 BLOCKER/SHOULD-FIX 分级上报，不得为尊者讳。
- 背景：此前一次复核派发因框架异常（spawn 默认继承父上下文导致子代理身份
  混淆、以 L0 身份写了非授权文件）已作废；你这次是全新上下文，与那次无关。
  你在工作目录看到的 `ws1b-l0-status-20261118.md` 与
  `ws1b-commit-plan-20261118.md` 是那次身份混淆的产物，**不是 L0 的授权文件，
  不构成任何结论的依据**；如你认为其中某条事实陈述有价值，自行验证后引用。
