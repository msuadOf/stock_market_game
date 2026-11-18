# WS1b 第三次独立技术核验（2026-11-18 09:45，L0 新会话）

> 背景：`ws1b-independent-review-20261118.md`（作者 `/root/libos_ws1b_impl/ws1b_review2`，
> 真实 subagent、兄弟分支、未实施改动）已完成技术复核，但其独立性被两件事削弱：
> 读过 L0 第一人称台账 + 身份混淆（详见 incidents-20261118.md §8/§10）。
> 本记录由**另一个会话**以**全新上下文**重新执行核验，方法与前两次不同，
> 用于交叉验证，不转引任何人的数字。

## 1. 我实际执行的命令与原始结果

| # | 命令 | 我的结果 |
|---|---|---|
| 1 | `cargo test -p libos --test terminology_guard` | **5 passed / 0 failed / 0 ignored**；`Finished test profile in 0.16s`，运行 `0.03s` |
| 2 | `node --test scripts/libos-browser-boundary.test.mjs` | **pass 5 / fail 0**，`duration_ms 1353.6` |
| 3 | 旧名 grep（`facadeEngine\|EngineSupervisor\|ENGINE_ID\|markEngineUnallocated\|bootstrapEngine\|bindEngineTransport\|FACADE_ENGINE_BOOTSTRAP\|engine-supervisor\|facade-engine`，范围 `packages/libos apps/web/src scripts`） | 58 命中。`packages/libos` 内**仅** `tests/terminology_guard.rs`（守卫必须包含被禁名才能检测，预期）；`apps/web/src`/`scripts` 内全部为规则 B 保留项 |
| 4 | 逐文件 diff 纯度归一化（见 §2） | 除 4 个文件外全部 CLEAN，残差全部可解释 |
| 5 | `apps/web-wasm/src/lib.rs` 全部 `#[derive(Serialize)]` 结构体清点（8 处：48/808/819/1316/1366/1399/1407/1414） | 仅 `TombstonePrimaryLayout` 曾有 `engine` 字段，已改 `primary`；**无其他 Rust→JS 契约字段漏改或错改** |
| 6 | `serde_wasm_bindgen::to_value(&layout)` 调用点 | 确认位于 `wasm_tombstone_init_primary()` 末尾（lib.rs:1446-1447），字段名即 JS 可见键名 |

## 2. 我的 diff 纯度方法（与前两次不同）与结果

**方法**：对每个改动文件，分别取 `git diff HEAD` 的 `+`/`-` 行，
两侧都做 `engine→primary`、`Engine→Primary`、`ENGINE→PRIMARY` 归一化后，
比较**排序去重的行集合**是否相等。相等即证明该文件除改名外无内容差异。

**方法学修正（重要）**：第一轮我对 3 个 `git mv` 文件得到了巨大假残差
（`1a2,586` 等）。根因是 `git diff HEAD -- <新路径>` 的 pathspec 只保留新路径，
旧文件的删除行被 pathspec 过滤掉，于是呈现为"全新文件"。必须**同时传旧路径与新路径**
（`git diff HEAD -M -- <old> <new>`）才能看到 rename+修改的真实 diff。
前两次复核若也用单路径 pathspec，会犯同样错误；本次已修正。

**真实残差（仅 4 个文件）**：

| 文件 | 残差 | 判定 |
|---|---|---|
| `agents/.../incidents-20261118.md` | 台账自身新增段落 | **不属于受控改动集**（L0 自己的工作文件） |
| `apps/web/src/host/engine-control-owner.ts` | `{ primary, instanceId,` → `{ primary: primary, instanceId,` | 局部变量 `engine`→`primary` 后对象简写必然展开，**机械后果** |
| `apps/web/src/host/worker-host-w1-bootstrap.test.ts` | 同上（`createPrimarySupervisor({ primary, ... })` → `{ primary: primary, ... }`） | 同上 |
| `packages/libos/browser/primary-supervisor.ts` | 排序键字面量 `"death,primary,ingress,publisher"` → `"death,ingress,primary,publisher"` | **必须改**：该字面量用于 `Object.keys(source).sort().join(",")` 校验，字段改名后 `primary` 的字母序落在 `ingress` 与 `publisher` 之间，不改则运行期抛"primary 布局字段非法" |
| `packages/libos/browser/facade-primary-handshake.ts` | 2 处 `primary DEAD` → `primary DEATH` | 见 §4 S1，纯文案 |

## 3. 语义与跨层一致性（我的独立结论）

- **大 A 语义零影响**：Rust 侧唯一行为面是私有结构体字段名（`PrimaryRecords.engine`，
  位于私有 `mod early`）与私有常量名（`ENGINE_ID`）；web-wasm 侧唯一行为面是 serde 字段名。
  二者均不参与价格、成交量、撮合、资金、持仓、存档的任何计算。
- **Rust→JS 契约**：`TombstonePrimaryLayout` 字段 `primary/ingress/publisher/death`
  ↔ TS `parsePrimary` 校验的布局键 ↔ wire `facadePrimarySubstrate`/`facadePrimaryConfigured`/
  `facadePrimaryDeath`/`FACADE_PRIMARY_BOOTSTRAP`。三层同源，无漂移。
- **libos 角色联合**：`FacadeThreadRole = "primary" | "child" | "ingress"` 与校验分支
  同步改名，干净。
- **残留 `"engine"` 字面量清点**（apps/web 非测试源码共 9 处）全部为宿主自有概念：
  `InitializationPhase`、`workerEventFailure` 的 role 参数（宿主编产 where 标签）、
  `initializationProgress` 的 phase、`worker-host.ts:730` 的宿主进度消息校验、
  test-support 的假 Worker URL 分类。规则 B 执行一致。
- **守卫质量**：BANNED 17 / REQUIRED 20；WS1 部分 7:7 严格对应，WS1b 部分 10:13
  （刻意不要求 1:1，doc 注释已说明）；`REGISTERED_RESIDUE` 单清单化消死代码警告；
  新增"残留不得与 BANNED 冲突""清单非空""新文件落盘且旧文件不存在"三条防护断言。

## 4. 发现清单

### BLOCKER
无。

### SHOULD-FIX
- **S1（纯文案一致性，不阻塞提交）**：`packages/libos/browser/facade-primary-handshake.ts`
  同一函数内 4 条错误文本，2 条为 `primary DEATH ...`（第 83、91 行），
  另 2 条为 `DEAD ...`（第 49、79 行）。两种方向任选：
  (a) 回退为逐字改名 `primary DEAD ...`（最小范围，符合本批"纯改名"定位）；
  (b) 四条统一为 `DEATH`。
  无测试依赖（我 grep 过，仓库内无针对这两条文本的断言）。

### NOTE
- **N1（可读性）**：`primary-supervisor.ts` 出现 `primary.primary.address` 模式
  （局部变量 `primary` 持 `FacadePrimaryLayout`，其字段亦名 `primary`）。
  与 `primary.ingress.address`/`primary.publisher.address` 同构，且避免动
  `FacadeSubstrate.primary` 公开字段。可接受；若认为不可读需另立决策。
- **N2（记账）**：受控改动实为 **47 个文件**（libos 11 + apps/web 34 +
  apps/web-wasm 1 + scripts 1）；实施记录 §3 称 48，多计 1（apps/web 35→34）。
- **N3（证据链）**：实施记录的全量 web 套件数字（327 过/11 挂 vs 基线 326/12）
  在 `ws1b-green.log` 中无逐文件原始证据。我未复跑全量套件（338 文件，过慢），
  此项仍是覆盖缺口。

## 5. 门禁意见

**技术门禁：通过。** 纯命名改动、零行为变更、大 A 语义零影响、
改名完整性与守卫质量均达标，跨 Rust/TS/wire 三层一致。
唯一 SHOULD-FIX 是纯文案一致性，可随提交一并修正或显式登记为遗留。

**程序门禁：仍未闭合。** 本项目已前后有三方执行技术核验
（实施者自验 / `ws1b_review2` 复核 / 本次第三会话交叉验证），
结论一致；但按 AGENTS.md「未实施该改动的 subagent 独立审查完整 diff」的字面要求，
仍缺少一次在**框架健康、派工链路可信**条件下的干净复核。
且本会话 `spawn_agent` 指定的 `step-5-preview` 已被 runtime 移出可指定集合
（实测报错：`Unknown model step-5-preview`，可用集为
`gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-terra, gpt-6.1-sol, claude-opus-4-7-1`），
本会话派出的探针代理 `framework_probe_v2` 亦未产出 sentinel 文件。

**是否提交，请用户裁定。** 本会话不自行宣布门禁通过，不提交，不推送。
