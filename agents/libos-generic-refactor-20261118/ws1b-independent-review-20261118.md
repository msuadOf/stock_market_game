# WS1b 独立复核记录（2026-11-18，独立复核 subagent）

> 身份：L0 派发的独立复核代理，只读审查，未实施本批任何改动。
> 派工单：`ws1b-review-brief-slim-20261118.md`（时间盒 25 分钟，实际 09:26–09:41）。
> 被审对象：WS1b 批次（libos 访客主 Worker 角色名 engine→primary 全量改名 + 术语守卫
> F2 修复 + 宿主同步），基线 `bb342e03`。
> 本记录只写复核结论；未修改任何被审文件。

---

## 0. 结论

**有条件通过（可以提交，但必须先按 B1 修正提交方式）。**

- 改动本身：**纯命名改动成立，零行为变更，零新增失败**，47 个受控改动全部落在派工单
  命名表/规则 A/B/C 内（1 处范围外必要改动已按规则 C 上报并经我独立验证确有必要）。
  门禁三问均答"是"。
- 但 **L0 提交方案（`ws1b-commit-plan-20261118.md` / `ws1b-l0-commit-plan-20261118.md`）
  的 pathspec 写法有一个会产出坏树的缺陷（B1）**：按该 pathspec 执行 `git commit -- <paths>`
  会把 3 个 `git mv` 的旧路径删除丢掉，使提交树里**同时存在旧文件与新文件**，届时
  `访客角色模块已按新名落盘` 守卫在该提交上会失败，且 rename 不会被记为 rename。
  B1 属提交操作缺陷，不是实现缺陷；修正方式见 §2 B1，修正后可提交。

---

## 1. 门禁三问

### Q1 大 A 语义：纯命名改动是否真的零行为变更？有无改变/模糊交易、结算、存档、撮合语义？

**答：是零行为变更；对交易/结算/存档/撮合语义零影响。**

依据（我实测，非转引）：

1. **三个 rename 的归一化残差为空或仅 2 行**。对 `HEAD` 旧文件做
   `sed 's/engine/primary/g; s/Engine/Primary/g; s/ENGINE/PRIMARY/g'` 后与新文件比对：
   - `engine-supervisor.ts`→`primary-supervisor.ts`：残差 1 行——排序键字面量
     `"death,engine,ingress,publisher"`→`"death,ingress,primary,publisher"`。这是**必须的**
     （键集合不变，只是 sorted 顺序随改名变化；集合仍是 {death,ingress,primary,publisher}）。
   - `facade-engine-protocol.ts`→`facade-primary-protocol.ts`：残差为空。
   - `facade-engine-handshake.ts`→`facade-primary-handshake.ts`：残差 2 行——错误文案
     `engine DEAD`→`primary DEATH`（见 N1）。
2. **Rust 侧**：`PrimaryRecords.engine`→`primary`、`ENGINE_ID`→`PRIMARY_ID`，字段**顺序未动**
   （primary, ingress, publisher, auxiliary），返回元组顺序未动，`EarlyTarget::Primary` 未动；
   该 struct 私有且无 serde derive，不存在外部契约。`thread_facade.rs` 仅注释。
3. **改名触及的名词全部是"访客 Worker 角色/诊断/协议"词汇**，不进入任何业务数据面：
   - `packages/libos/src` 改名后 `grep -rni engine` 只剩 `ENGINE_SPIN_DISABLE`/`ENGINE_SPIN_US`
     （D5 登记项，在 `src/wait/native.rs`），与 BANNED 不冲突（守卫已断言）。
   - 存档 schema 里的 `role` 是 `ContractRole`（合同交易对手角色，`save/schema/company/books/common.ts`），
     与 Worker 角色**同名不同义**，本批未触碰，也不该被牵连。
   - lifecycle observation / 错误码 / location 标签只进诊断遥观测，不落存档、不进 API 契约。
4. **20 个受改测试文件在当前树与 pristine HEAD 上结果逐一相同**（含 3 个既有失败文件），
   见 §3 表 3。既证明"零新增失败"，也反证"零行为变更"——任何真实行为变化都会在这 20 个
   覆盖握手/监督者/线程绑定/ingress/publisher/checkpoint 的文件上留下差异。

### Q2 必要性与最小范围：每个文件是否都在命名表/规则 A/B/C 内？规则 B/C 界线执行是否一致？

**答：是。47 个受控改动全部可归类；规则 B/C 界线执行一致，且抽样验证通过。**

我的独立计数（与 L0 的 47 一致，与实施记录的 48 不一致，见 N5）：
libos 11（3 rename + README + facade-supervisor-control + facade-supervisor +
facade-thread-binding + wasm-lifecycle-observation + thread_facade.rs +
wasm_tombstone.rs + terminology_guard.rs）+ apps/web 34（host 32 + app 2）+
web-wasm 1 + scripts 1 = **47**；另 8 个未跟踪工作文件（agents/ 台账）。

逐文件过目结果（全部 47 个文件的 diff 我都看了，未抽样跳过）：

- **规则 A（libos 内部）**：3 个 rename 及其内部符号/wire 字符串/错误码/location 标签/
  结构字段/注释，加 `facade-supervisor-control.ts`、`facade-thread-binding.ts`
  （`FacadeThreadRole` 联合成员与校验分支同步）、`wasm-lifecycle-observation.ts`
  （3 处 role 联合）、`facade-supervisor.ts`（2 处注释）、`README.md`（模块表）。
  **完整**：`grep -rn "facadeEngine\|EngineSupervisor\|ENGINE_ID\|markEngineUnallocated\|bootstrapEngine\|bindEngineTransport" packages/libos` 只剩守卫自身。
- **规则 B（宿主自有词汇保留）**：保留且我确认一致的项——
  `createEngineSupervisor`/`EngineSupervisorOptions`（宿主适配器对外 API，内部别名指向
  libos 新符号）、`FacadeEngineGlue`/`createFacadeEngineInitializer`/`EngineEnvironment`、
  `engine-control-worker.*` where 标签、`InitializationPhase = "engine"` 与
  `initializationProgress phase: "engine"`（宿主↔wasm-worker 自有阶段词汇，与 libos 角色无关）、
  `engineLifecycle`/`engineQuiescent`/`VITE_ENGINE_DIAGNOSTICS`、宿主错误文本
  "engine init ..."、`packages/engine` 的 `where: "engine::commit_tick"`、测试标题措辞。
  **特别核实 §4.4 的"收回越界改名"**：`engine-control-owner.ts` 的
  `workerEventFailure(event, role: "engine" | "ingress" | "publisher", ...)` 确实是宿主自产
  where 标签（`engine-control-worker.${role}.${kind}`），与 libos 契约无关，保留正确。
- **规则 C（共享契约两端同步）**：D1–D11 全部字符串 + C3/C4/C5/C14/C15 字段与角色值在
  libos、宿主生产代码、22 个测试、3 个 test-support、`scripts/libos-browser-boundary.test.mjs`
  同步。我另外做了**全仓**核对：`grep -rn '"engine"'`（排除 `packages/engine` 与 `apps/web/src/host`）
  全仓零命中（除守卫文件自身）；说明 `apps/web/src/app`、`apps/web/config`、`apps/server`、
  `apps/desktop`、`packages/native-store`、`packages/std-thread-proto` 没有漏改的角色/协议枚举值。
- **范围外 1 处（§4.1）确认必要**：`apps/web-wasm/src/lib.rs` 的 `TombstonePrimaryLayout.engine`
  →`primary`。验证：该 struct `#[derive(serde::Serialize)]`，由 `wasm_tombstone_init_primary()`
  经 `serde_wasm_bindgen::to_value` 交付 JS（lib.rs:1413–1443）；TS 消费端
  `facade-engine-initialize.ts:132` 把它交给 `createFacadePrimaryHandshake`，后者以
  `Object.keys(source).sort().join(",") !== "death,ingress,primary,publisher"` 精确校验键集合。
  只改 TS 不改 Rust ⇒ 运行期抛 "primary 布局字段非法"。**该范围外改动是最小必要，应保留**。
  web-wasm lib.rs 里其余 `engine` 令牌是 `engine` crate（业务包）路径，正确未动。

### Q3 边界测试与跨层一致性：改名完整性、守卫测试质量、Rust/TS/wire 三层一致？

**答：三层一致；守卫质量良好；改名完整性有守卫固化 + 我独立 grep 双重证据。**

- **Rust/TS/wire 三层对齐核对**：
  - Rust：`PrimaryRecords.primary` / `PRIMARY_ID` / `EarlyTarget::Primary` / `init_primary()` /
    `init_tombstone_primary()`。
  - TS：`FacadePrimaryLayout.primary`、`PrimarySupervisorOptions.primary`、`Resource.role: "primary"`、
    `FacadeThreadRole`、`WasmLifecycleObservation.role`。
  - wire/错误码/location：`facadePrimary{Substrate,Memory,MemoryRegistered,Death,DeathRegistered,
    Configuration,Configured}`、`bindPrimaryTransport`、`FACADE_PRIMARY_BOOTSTRAP`、
    `primary-supervisor.{where}`。
  - 三层之间没有出现"一端改一端没改"的组合（Q2 的全仓 grep + 20 文件实测佐证）。
- **守卫质量（`tests/terminology_guard.rs` 重写）**：
  - F2 修复成立：`REGISTERED_RESIDUE` 改为 `(&str, &str)`（名字+所在文件）并成为
    `登记残留仍在原处未被误改` 的唯一断言来源，用例体硬编码副本已删；死代码警告消除。
  - 新增两条防"静默通过"断言：清单不得为空、残留与 BANNED 不得冲突。设计正确。
  - 新增 `访客角色模块已按新名落盘`：3 个新文件存在 + 3 个旧文件不存在，堵住"靠删文件过检"。
  - F3 收口：文件头显式声明 `scan_all()` 只覆盖 `{src,browser,examples}` 且不含 `tests/`，
    并声明这不构成仓库级清零证明。诚实。
  - `ENGINE_ID` 从残留清单移入 BANNED，`ENGINE_SPIN_*` 留在残留清单并与 BANNED 不冲突
    （守卫自身断言，实测通过）。
- **边界测试覆盖**：角色枚举值的**消费方**（不只是符号名）已被覆盖——Q2 已证明除
  `error-details.ts`/`engine-control-client.ts`（本批已修）外无其他消费方；
  `engine-control-client.ts` 的 3 处白名单、`error-details.ts` 的 1 处展示校验均已同步，
  且我实测这两个文件的测试与 pristine HEAD 同结果。

---

## 2. 发现清单

### BLOCKER

**B1（提交方案，非实现）**：`ws1b-commit-plan-20261118.md` 的提交 1 pathspec 只列了 3 个
rename 的**新路径**。以此 pathspec 执行 `git commit -- <paths>` 会丢弃索引中已暂存的
**旧路径删除**，导致提交树同时含有旧文件与新文件。

我做了最小复现（`/tmp/renametest`，与仓库同构：`git mv` 暂存 rename + `git add` 暂存内容修改，
再 `git commit -- <新路径>`）：

```
--- index state ---        A  new.ts / D  old.ts
--- partial commit with NEW path only ---
--- resulting tree ---     new.ts / old.ts / other.txt      <-- old.ts 又回到提交树
--- status after commit --- D  old.ts                         <-- 删除仍未提交
```

后果：① 该提交上 `访客角色模块已按新名落盘` 断言"旧文件不存在"会失败；② 树里出现重复模块；
③ rename 不会被记为 rename（计划执行检查里"3 个 rename 仍为 R100"无法满足）。

**修正方式（二选一，我都已验证可行）**：
- 方案 1（推荐）：先 `git add` 计划中的 47 个路径，然后**不带 pathspec** 执行
  `git commit -m "..."`。当前索引除 3 个 rename 外为空（我实测
  `git diff --cached --name-status` 只有 3 行 R100），未跟踪的 agents/ 台账不会被带入。
- 方案 2：pathspec 同时包含 3 个旧路径与 3 个新路径（共 50 项）。
- 提交后必须复跑 `git show --name-status HEAD`（确认 3 个 rename 形态）、
  `git ls-tree -r --name-only HEAD | grep -c "browser/engine-supervisor.ts"`（必须为 0）、
  `cargo test -p libos --test terminology_guard`（必须 5/5）。

### SHOULD-FIX

**S1（证据链）**：实施记录的全量 web 数字"当前树 327 过/11 挂 vs pristine HEAD 326 过/12 挂"
在 `ws1b-green.log` 里**没有逐文件原始证据**。绿日志 §J/§J2 是 `run-web-tests.mjs` 分片跑
（`shard_file_counts:[1,113,112,112]`，`max_concurrent_processes:4`），在第一个 shard
（remote-lifecycle.test.ts）失败后兄弟分片被中止，日志内只有约 394 个 ✔、7 个 ✖ 和 4 行
"Web test shard failed"。因此 327/11 与 326/12 这两个合计数**无法从所给证据复现**。
- 我**不**判定为数字失实：我用独立方法证实了其实质结论（见 §3 表 3：20 个受改测试文件
  两树逐一相同，零新增失败），且实施记录对唯一反向差异（`file-target-permissions.test.ts`）
  给出了"权限类抖动"的解释，方向自洽。
- 归类为**方法学/记录缺陷**：建议把实施记录 §2 第 11 行的表述改为与实际方法一致
  （逐文件 4 并发跑 + 与 pristine 工作树对照），并把逐文件通过/失败台账补进证据文件，
  否则"零新增失败"只有结论没有可复现过程。

**S2（跨层用词一致性，低）**：`apps/web/src/host/wasm-worker.ts` 的 4 处错误文案
（"engine transport 只允许绑定一次"、"engine transport 必须是对象"、"engine transport 字段无效"、
"engine transport 失败"）校验的是**已改名的共享契约消息** `bindPrimaryTransport`
（同函数内 `source.type !== "bindPrimaryTransport"`）。宿主把整个 WASM 引擎称作 engine 属规则 B，
但这几处描述的是规则 C 的契约对象，读报错时文案与 wire type 对不上。
建议改为 "primary transport ..."，或在派工单规则 B 的"典型"清单里显式登记这类文案
（目前只登记在实施记录 §4.5，未进派工单）。

**S3（工作区洁净度，低）**：实施记录称"调试用临时测试文件已删除；工作区无杂物"，但
`.tmp/` 下仍有 `ws1b_patch_libos.py`、`ws1b_patch_host.py`、`run-all-web-tests.sh`、
`run-changed-tests.sh`、`w1.txt`、`w1b.txt`（mtime 07:54–08:21）。`.tmp/` 已被
`.gitignore:123` 忽略，不会进提交，故不影响本批；但与记录表述不符。建议删除或在记录中
改口。我读过这两个 patch 脚本：是带 `assert c == n` 计数保护的机械改名脚本，无业务逻辑。

### NOTE

**N1**：`facade-primary-handshake.ts` 两处错误文案 `engine DEAD`→`primary DEATH`（P3）。
判断**可接受**：与消息类型 `facadePrimaryDeath`、`WASM_WORKER_DEATH`、`watchWasmDeath` 对齐，
纯文案、语义中性。但同文件相邻文案仍是"DEAD 登记确认"，词汇略不齐；可另行统一，不阻塞。

**N2（既有失败清单不完整）**：本批触改的 20 个测试文件里有 3 个在 pristine HEAD 上就失败
（`engine-control-lifecycle.test.ts` 1 例、`wasm-worker-ownership.test.ts` 5 例、
`worker-host-w1-bootstrap.test.ts` 1 例），而派工单 §5 的"已知既有失败"只登记了
Node 版本导致的 7 个文件与 wasm-pack 导致的 2 个。这两树结果完全相同，**不是本批回归**；
但其中 `engine-control-lifecycle.test.ts` 的失败是断言失败
（`assert.ok(posted.some(value=>value.type==="failure"))`，第 303 行）而非
`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`，属另一类问题，建议另行立项排查（不属本批范围）。

**N3（守卫覆盖面）**：`collect_sources()` 只收 `.rs`/`.ts`，`browser/README.md` 的模块表
改名不受守卫保护（本批我已人工核对，正确）。

**N4（派工单枚举缺陷）**：§3.1/§3.6 漏了 primary 布局 JSON 的真正生产者
（`apps/web-wasm/src/lib.rs`）与 2 个角色契约校验消费方（`engine-control-client.ts`、
`error-details.ts`）。实施者已如实上报（§4.1/§4.2）且修复正确。建议按实施者建议在派工单
模板补一条"grep 角色/协议枚举值，而非只 grep 符号名"——本次若无全量 web 套件对照会漏过。

**N5（记账偏差）**：实施记录 §3 称"48 个受控改动 + 2 个本工作文件"，实测为
**47 个受控改动 + 8 个未跟踪工作文件**（apps/web 34 而非 35）。L0 状态台账已记同一差额。
不影响改动内容。

**N6（P7 时间戳疑点：不成立）**：绿日志内部 `date` 头与文件 mtime 一致（最后一条
`### L: 最终复跑 2026-11-18T08:22:36+08:00` vs `ws1b-green.log` mtime 08:22:44；
`ws1b-impl-record` mtime 08:23:26）；进度文件的 HH:MM 标签反而**落后**于日志
（"07:40 启动" vs 红步 `date` 头 07:48:38）。**未见时间线造假风险**，
"进度文件比系统时间快约 9 分钟"的说法与证据相反，建议从疑点清单移除。

---

## 3. 我实际执行的命令与原始结果

> 下面全部是本复核会话实测；与 L0/实施者的声称分开列。

**机器状态**：`date` = Wed Nov 18 09:27:51 CST 2026；`load average` 45+（他人占用），
命令偏慢，均已如实记录。

### 表 1 — 派工单指定的 3 条快命令

| # | 命令 | 我的实测结果 |
|---|---|---|
| 1 | `cargo test -p libos --test terminology_guard` | **5 passed / 0 failed**（登记残留仍在原处未被误改、时钟环境模块已按新名落盘、访客角色模块已按新名落盘、新名已就位且非空壳、旧宿主角色名零出现） |
| 2 | `node --test scripts/libos-browser-boundary.test.mjs` | **5 pass / 0 fail**，duration_ms 1371.5 |
| 3 | `grep -rn "facadeEngine\|EngineSupervisor\|ENGINE_ID\|markEngineUnallocated\|bootstrapEngine\|bindEngineTransport" packages/libos apps/web/src scripts` | `packages/libos` 内仅 `tests/terminology_guard.rs` 的 BANNED 清单自身（6 行）；`apps/web/src` 内仅宿主自有 `createEngineSupervisor`/`EngineSupervisorOptions`（规则 B，含 8 个测试/生产文件的 import 与 1 条注释）；`scripts` 零命中 |

补充（超出 3 条，但对 Q1/Q3 关键，均只读）：

| # | 命令 | 结果 |
|---|---|---|
| 4 | `cargo test -p libos` | **91 passed / 0 failed**（73+5+0+5+4+4+0），与实施记录 91/0 一致 |
| 5 | 三 rename 归一化残差（`git show HEAD:<old>` → sed engine/Engine/ENGINE→primary → 与新文件 diff） | primary-supervisor.ts 残差 1 行（排序键）、facade-primary-protocol.ts 残差 0 行、facade-primary-handshake.ts 残差 2 行（DEAD→DEATH） |
| 6 | `grep -rn '"engine"' apps packages scripts`（排除 `packages/engine`、`apps/web/src/host`） | 仅 `packages/libos/tests/terminology_guard.rs` 注释与若干 `scripts/**` 里的 `-p engine` cargo 参数字面量；**无角色/协议枚举值漏改** |
| 7 | `grep -rln '"ingress"'`（同上排除范围） | 仅 `apps/web/src/app/error-details.ts` 与 `error-details.test.ts`（本批已改）⇒ P6 无漏网 |
| 8 | `grep -rn "engine" packages/libos/src` | 仅 `src/wait/native.rs` 的 `ENGINE_SPIN_DISABLE`/`ENGINE_SPIN_US`（D5 登记项） |
| 9 | `grep -rn "engine-supervisor\|facade-engine-protocol\|facade-engine-handshake" .`（排除 .git/node_modules/target/agents） | 仅 `apps/web/src/host/*` 的宿主 shim 文件名（规则 B 保留）与守卫自身；libos 侧零命中 |
| 10 | `apps/web-wasm/src/lib.rs` 布局生产者核对 | `TombstonePrimaryLayout` `#[derive(serde::Serialize)]`，`wasm_tombstone_init_primary()` 用 `serde_wasm_bindgen::to_value(&layout)` 交付 JS；TS 侧精确校验键集合 `death,ingress,primary,publisher` ⇒ P2 确认必须改 |
| 11 | `git diff --cached --name-status` | 仅 3 行 `R100`（facade-primary-handshake/protocol、primary-supervisor）；索引无其他暂存改动 ⇒ B1 的方案 1 可行 |
| 12 | `git diff HEAD --name-status` + 全 47 文件 diff 过目 | 与 §1 Q2 计数一致；`git status --porcelain` 无 `.orig`/`.rej`/备份杂物 |
| 13 | B1 最小复现（/tmp/renametest、renametest2、renametest3） | 只给新路径的 partial commit 会把旧路径删除丢掉（树里旧新并存）；给双路径或不带 pathspec 均正确 |

### 表 2 — L0/实施者声称 vs 我的验证

| 声称 | 我的验证 | 判定 |
|---|---|---|
| 守卫 5/5、`cargo test -p libos` 91/0 | 复跑一致 | **属实** |
| browser-boundary 5/5 | 复跑一致 | **属实** |
| 47 个受控改动（libos 11 + web 34 + web-wasm 1 + scripts 1） | 独立计数一致 | **属实**（实施记录的 48 为记账偏差） |
| 3 个 rename 在索引中为 R100 | `git diff --cached --name-status` 一致 | **属实** |
| 纯命名、零行为变更 | 归一化残差仅 3 行必要改动 + 20 测试文件两树同结果 | **属实** |
| 相对 pristine HEAD 零新增失败 | 20 个受改测试文件两树逐一相同 | **属实**（但合计数 327/11 vs 326/12 无原始证据，见 S1） |
| `apps/web-wasm/src/lib.rs` 字段是 JS 可见契约、必须改 | serde 序列化路径 + TS 精确键校验 | **属实** |
| 进度文件时间戳比系统时间快约 9 分钟 | 日志 `date` 头与 mtime 差 ≤10s；进度标签反而落后 | **不成立**（N6） |

### 表 3 — 20 个受改测试文件：当前树 vs pristine HEAD（`git worktree add --detach /tmp/ws1b-review-base HEAD`，符号链接 node_modules，`NODE_OPTIONS=--experimental-transform-types`，8 并发）

| 文件 | 当前树 | pristine HEAD | 判定 |
|---|---|---|---|
| app/error-details.test.ts | 12/0 | 12/0 | 相同 |
| host/engine-control-lifecycle.test.ts | 12 过 / 1 挂 | 12 过 / 1 挂 | 相同（既有） |
| host/engine-supervisor-get-substrate.test.ts | 1/0 | 1/0 | 相同 |
| host/engine-supervisor-handshake.test.ts | 5/0 | 5/0 | 相同 |
| host/engine-supervisor-shutdown.test.ts | 8/0 | 8/0 | 相同 |
| host/engine-supervisor.test.ts | 56/0 | 56/0 | 相同 |
| host/facade-engine-handshake.test.ts | 6/0 | 6/0 | 相同 |
| host/facade-engine-initialize.test.ts | 4/0 | 4/0 | 相同 |
| host/facade-engine-protocol.test.ts | 1/0 | 1/0 | 相同 |
| host/facade-initial-archive.test.ts | 11/0 | 11/0 | 相同 |
| host/facade-runtime-initialize.test.ts | 16/0 | 16/0 | 相同 |
| host/facade-shutdown-initialize.test.ts | 1/0 | 1/0 | 相同 |
| host/facade-thread-binding.test.ts | 13/0 | 13/0 | 相同 |
| host/wasm-allocation-observation.test.ts | 1/0 | 1/0 | 相同 |
| host/wasm-worker-facade-init.test.ts | 1/0 | 1/0 | 相同 |
| host/wasm-worker-failure.test.ts | 36/0 | 36/0 | 相同 |
| host/wasm-worker-ingress-bridge.test.ts | 4/0 | 4/0 | 相同 |
| host/wasm-worker-ownership.test.ts | 47 过 / 5 挂 | 47 过 / 5 挂 | 相同（既有） |
| host/wasm-worker-restore-preflight.test.ts | 3/0 | 3/0 | 相同 |
| host/worker-host-w1-bootstrap.test.ts | 12 过 / 1 挂 | 12 过 / 1 挂 | 相同（既有） |

另跑 `app/session-host-lifecycle-worker-release.test.ts`（实施记录 §4.2 点名的漏改受害文件）：
当前树 1/1 过，pristine HEAD 1/1 过——证实该文件的失败只出现在**改名半成品的中间态**
（libos 已改、宿主校验未改），与本批最终态无关。
（注：首次在 pristine 工作树跑出 1 挂是 `ERR_MODULE_NOT_FOUND '@reduxjs/toolkit'`，
补符号链接 `apps/web/node_modules` 后消失；该次失败是我的工作树搭建假象，已排除，不计入结论。）

**合计：20 + 1 个文件，两树通过/失败集合完全相同 ⇒ 零新增失败、零修复性变化。**

---

## 4. 明确意见：是否可以提交

**可以提交，但必须先做两件事：**

1. **按 B1 修正提交方式**（`git add` 47 个路径后不带 pathspec 提交，或 pathspec 含 3 个旧路径），
   并在提交后复跑 `git show --name-status HEAD`、旧文件存在性检查、守卫 5/5。
2. **按 S1 修订实施记录 §2 第 11 行的全量 web 数字表述**（或补逐文件台账），
   使"零新增失败"有可复现的过程证据；本复核的表 3 可直接作为该证据引用。

S2/S3 与各 NOTE 均不阻塞提交，可另行处理。B1 若不修正，我给出的是**不通过**——
它会产出坏树并让守卫在提交上失败。
