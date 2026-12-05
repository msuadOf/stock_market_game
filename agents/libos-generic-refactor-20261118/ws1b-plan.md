# WS1b 派工单：访客侧术语去项目化（engine→primary）+ 术语守卫修复（2026-11-18）

> 依据：direction-20261118.md、ws1-plan.md v2.1、l0-rulings-20261118.md（R1 裁定：
> `ENGINE_ID` 等是**访客主 Worker 角色名**，不是 host 请求方，按 WS1b 统一改 primary）、
> ws1-independent-review-20261118.md（F2 挂账本批）。
> 本文件是 L0 在「运营例外」（AGENTS.md 细则 4，2026-11-18 登记：L1 主控连续停滞后
> L0 接管主控职责并直派实施代理）下撰写的派工单。L0 不写业务/测试代码。

## 1. 目标与边界

把 `packages/libos`（通用封装库）里残存的**访客主 Worker 角色名 "engine"** 统一改为
通用名 **"primary"**（该词在本仓库已由 `FacadePrimaryLayout`、`EarlyTarget::Primary`、
`init_primary()` 确立为主 Worker 角色的通用术语），并修复 WS1 术语守卫的死代码 warning。

- 纯命名改动，**零行为变更**；不得借机重构；不得改任何交易/结算/存档/撮合语义。
- 大 A 语义影响：零（无 engine 业务代码、测试逻辑、存档或 API 契约改动）。

## 2. 术语分类规则（三令五申，先读后做）

WS1 已裁定（R1）：**"访客角色名"与"host 请求方名"是两个含义，不得互相套用**。
本批涉及三类名字，处理规则不同：

- **规则 A（libos 内部）**：`packages/libos/` 下一切指代主 Worker 角色的 engine 全部
  改 primary——文件名、导出符号、私有标识符、wire 字符串、错误码、location 标签、
  结构字段、注释、README。
- **规则 B（宿主自有词汇保留）**：`apps/web/src/host/` 下**宿主自己的文件名与宿主
  自己的导出符号**保留 engine 词汇（WS1 先例：`engine-clock-env.ts` 文件名不变，
  libos 符号经 `export *` 透传新名）。本项目宿主语境里 engine = 运行模拟的引擎，
  是正当的项目概念。典型：`createEngineSupervisor`（宿主适配器，注入
  `parseHostFailure` 与 `workerNamePrefix: "stock-game"`）、`FacadeEngineGlue`、
  `createFacadeEngineInitializer`、`EngineEnvironment`、宿主错误文本 "engine init ..."。
- **规则 C（共享契约，两端必须同步）**：wire 消息类型、错误码、location 标签、
  libos 结构字段名——这些是 libos 与宿主之间的协议，libos 改则宿主（含测试夹具）
  必须同步改，禁止只改一端。

## 3. 命名表

### 3.1 Rust（packages/libos/src）

| # | 旧名 | 新名 | 文件 |
|---|---|---|---|
| A1 | `PrimaryRecords` 字段 `engine: TombstoneRecord` | `primary` | src/wasm_tombstone.rs |
| A2 | `const ENGINE_ID: u32 = 0` | `const PRIMARY_ID: u32 = 0` | src/wasm_tombstone.rs |
| A3 | `&records.engine`（全部引用） | `&records.primary` | src/wasm_tombstone.rs |
| A4 | 注释 "初始化 engine/ingress/publisher 记录，engine TLS 在返回前完成绑定" | primary | src/wasm_tombstone.rs、src/thread_facade.rs |

### 3.2 TS 文件名（git mv 保历史，WS1 先例）

| # | 旧路径 | 新路径 |
|---|---|---|
| B1 | packages/libos/browser/engine-supervisor.ts | packages/libos/browser/primary-supervisor.ts |
| B2 | packages/libos/browser/facade-engine-protocol.ts | packages/libos/browser/facade-primary-protocol.ts |
| B3 | packages/libos/browser/facade-engine-handshake.ts | packages/libos/browser/facade-primary-handshake.ts |

### 3.3 TS 导出符号与内部标识符（均在上述三文件内，除非另注）

| # | 旧名 | 新名 |
|---|---|---|
| C1 | `EngineSupervisorOptions` | `PrimarySupervisorOptions` |
| C2 | `createEngineSupervisor` | `createPrimarySupervisor` |
| C3 | `FacadePrimaryLayout` 字段 `engine` | `primary` |
| C4 | `EngineSupervisorOptions` 字段 `engine: Worker` | `primary: Worker` |
| C5 | `Resource.role` 联合成员 `"engine"` | `"primary"` |
| C6 | `markEngineUnallocated` | `markPrimaryUnallocated` |
| C7 | `bootstrapEngine` / `bootstrapEngineTransport` | `bootstrapPrimary` / `bootstrapPrimaryTransport` |
| C8 | `FacadeEngineSubstrateMessage` | `FacadePrimarySubstrateMessage` |
| C9 | `FacadeEngineMemoryMessage` | `FacadePrimaryMemoryMessage` |
| C10 | `FacadeEngineDeathMessage` | `FacadePrimaryDeathMessage` |
| C11 | `FacadeEngineConfigurationMessage` | `FacadePrimaryConfigurationMessage` |
| C12 | `parseFacadeEngineDeath/Memory/Configuration/Configured/Substrate` | `parseFacadePrimary*` |
| C13 | `createFacadeEngineHandshake` | `createFacadePrimaryHandshake` |
| C14 | `FacadeThreadRole` 成员 `"engine"`（facade-thread-binding.ts，含校验分支与错误文本） | `"primary"` |
| C15 | lifecycle observation `role: "engine"`（wasm-lifecycle-observation.ts 三处联合） | `"primary"` |
| C16 | 局部变量/参数名（如 `engineResource`、`const engine = ...`）按语义改 `primaryResource` 等 | — |

### 3.4 共享契约字符串（规则 C：libos + 宿主 + 测试夹具全量同步）

| # | 旧字符串 | 新字符串 |
|---|---|---|
| D1 | `"facadeEngineSubstrate"` | `"facadePrimarySubstrate"` |
| D2 | `"facadeEngineMemory"` | `"facadePrimaryMemory"` |
| D3 | `"facadeEngineMemoryRegistered"` | `"facadePrimaryMemoryRegistered"` |
| D4 | `"facadeEngineDeath"` | `"facadePrimaryDeath"` |
| D5 | `"facadeEngineDeathRegistered"` | `"facadePrimaryDeathRegistered"` |
| D6 | `"facadeEngineConfiguration"` | `"facadePrimaryConfiguration"` |
| D7 | `"facadeEngineConfigured"` | `"facadePrimaryConfigured"` |
| D8 | `"bindEngineTransport"` | `"bindPrimaryTransport"` |
| D9 | `"FACADE_ENGINE_BOOTSTRAP"` | `"FACADE_PRIMARY_BOOTSTRAP"` |
| D10 | location 标签 `"engine-supervisor.${where}"` / `"engine-supervisor.death"` / `"engine-supervisor.deadline"` / `"engine-supervisor.failurePending"` | `"primary-supervisor.*"` 同形 |
| D11 | libos 错误文本中的 "facade engine ..." / "engine bootstrap" / "engine Memory" 等指代主 Worker 的表述 | primary 同义表述 |

### 3.5 术语守卫更新（packages/libos/tests/terminology_guard.rs）

1. **F2 修复（独立复核挂账项）**：让 `REGISTERED_RESIDUE` 成为唯一清单——
   "登记残留仍在原处"用例改为遍历该常量断言，删除用例体里的硬编码副本；
   在文件头注释写明 `scan_all()` 只覆盖 `packages/libos/{src,browser,examples}`，
   宿主侧 engine 词汇为有意保留（规则 B），不构成仓库级清零证明（F3 收口）。
2. **BANNED 追加 WS1b 旧名**（显式清单，不做大小写不敏感子串禁令——WS1 设计约束）：
   至少含 `EngineSupervisorOptions`、`createEngineSupervisor`、`markEngineUnallocated`、
   `bootstrapEngine`、`bootstrapEngineTransport`、`FacadeEngine`、`parseFacadeEngine`、
   `createFacadeEngineHandshake`、`facadeEngine`、`bindEngineTransport`、
   `FACADE_ENGINE_BOOTSTRAP`、`engine-supervisor`、`facade-engine`、`ENGINE_ID`。
   - `ENGINE_ID` 从 `REGISTERED_RESIDUE` **移入** BANNED（本批改名，WS1 守卫注释同步更新）。
   - `ENGINE_SPIN_DISABLE` / `ENGINE_SPIN_US` **留在** `REGISTERED_RESIDUE`（D5 待用户拍板）。
3. **REQUIRED 追加 WS1b 新名**（与 BANNED 新增项一一对应，防"删代码过检"）：
   至少含 `PrimarySupervisorOptions`、`createPrimarySupervisor`、`markPrimaryUnallocated`、
   `bootstrapPrimary`、`bootstrapPrimaryTransport`、`FacadePrimarySubstrateMessage`、
   `parseFacadePrimaryConfigured`、`createFacadePrimaryHandshake`、`facadePrimaryMemory`、
   `facadePrimaryConfigured`、`bindPrimaryTransport`、`FACADE_PRIMARY_BOOTSTRAP`、`PRIMARY_ID`。
4. 可增加落盘断言：`browser/primary-supervisor.ts` 存在且 `browser/engine-supervisor.ts` 不存在。
5. 守卫文件自身会出现旧名字符串（BANNED 清单里）——沿用 WS1 机制：断言时排除
   `tests/terminology_guard.rs` 自身（WS1 已有此机制，保持）。

### 3.6 宿主侧同步（apps/web、scripts）

| # | 动作 | 文件 |
|---|---|---|
| G1 | shim 文件名保留，改指向：`export * from ".../facade-primary-handshake.ts"` | apps/web/src/host/facade-engine-handshake.ts |
| G2 | 同上：`export * from ".../facade-primary-protocol.ts"` | apps/web/src/host/facade-engine-protocol.ts |
| G3 | 适配器改 import：`createPrimarySupervisor as createLibosSupervisor`、`type PrimarySupervisorOptions as LibosOptions`；继续导出宿主 API `createEngineSupervisor` 与 `EngineSupervisorOptions`（规则 B） | apps/web/src/host/engine-supervisor.ts |
| G4 | 真实宿主逻辑：`createFacadeEngineHandshake` → `createFacadePrimaryHandshake`（import 与调用点）；`FacadeEngineGlue`/`createFacadeEngineInitializer`/`EngineEnvironment`/"engine init ..." 错误文本保留（规则 B） | apps/web/src/host/facade-engine-initialize.ts |
| G5 | D 表全部字符串 + C3/C4/C5/C14/C15 字段与角色值，在宿主测试与 worker 脚本中同步 | 下列 G6 枚举的全部文件 |
| G6 | required 模块清单与导入闭包断言改新文件名 | scripts/libos-browser-boundary.test.mjs |

**G6 枚举基线**（L0 侦察于 2026-11-18 07:5x，实施者须自行 grep 复核，逐文件人工分类，
禁止不分类全局替换）：
`apps/web/src/host/facade-engine-initialize.test.ts`、
`facade-engine-handshake.test.ts`、`facade-engine-protocol.test.ts`、
`facade-runtime-initialize.test.ts`、`facade-initial-archive.test.ts`、
`facade-shutdown-initialize.test.ts`、`engine-supervisor.test.ts`、
`engine-supervisor-handshake.test.ts`、`engine-supervisor-shutdown.test.ts`、
`engine-supervisor-get-substrate.test.ts`、`engine-control-owner.ts`、
`engine-control-lifecycle.test.ts`、`wasm-allocation-observation.test.ts`、
`wasm-checkpoint-client.ts`、`wasm-checkpoint-client.test.ts`、
`wasm-checkpoint-worker.ts`、`wasm-ingress-worker.ts`、`wasm-publisher-worker.ts`、
`wasm-worker.ts`、`wasm-worker-facade-init.test.ts`、`wasm-worker-failure.test.ts`、
`wasm-worker-ingress-bridge.test.ts`、`wasm-worker-ownership.test.ts`、
`wasm-worker-restore-preflight.test.ts`、`worker-host-initialization-failure.test.ts`、
`worker-host-legacy.test-support.ts`、`worker-host-w1-bootstrap.test.ts`、
`worker-host-w1.test-support.ts`、`worker-transport.test-support.ts`、
`session-host-lifecycle-worker-release.test.ts`、`session-host-lifecycle.test.ts`、
`worker-host-w1-bootstrap.test.ts`、`facade-engine-initialize.ts`（G4）。
（`grep -rn 'facadeEngine\|FacadeEngine\|EngineSupervisor\|createEngineSupervisor\|engine-supervisor\|bindEngineTransport\|FACADE_ENGINE_BOOTSTRAP' apps/web/src scripts` 可复现该集合；
有些文件只含宿主自有符号（规则 B 不动），有些只含 wire 字符串（规则 C 必动），逐一判定。）

### 3.7 明确不做

- 不改 `ENGINE_SPIN_DISABLE` / `ENGINE_SPIN_US`（D5 待用户拍板；守卫显式登记）。
- 不改 `apps/web/src/host/engine-clock-env.ts` 等 WS1 已定盘的宿主文件名与宿主词汇。
- 不改任何交易/结算/存档/撮合/市场逻辑；不重构命名表之外的任何东西。
- docs/、UX-CONTRACT.md、DESIGN.md 无这些字符串的契约记录（L0 已 grep 确认），
  故本批不涉及正式文档；如实施中发现文档引用，上报 L0 而不擅自改。

## 4. TDD 步骤（铁律 1）

1. **红步**：先改 `tests/terminology_guard.rs`（3.5）与
   `scripts/libos-browser-boundary.test.mjs`（3.6 G6）的期望，然后跑：
   - `cargo test -p libos --test terminology_guard` → 必须红
   - `node --test scripts/libos-browser-boundary.test.mjs` → 必须红
   原始输出存 `ws1b-red.log`。
2. **绿步**：按命名表改名 + 宿主同步，再跑同一批命令转绿，原始输出存 `ws1b-green.log`，
   连同第 5 节全量验收。
3. 红步期间其他 libos 测试可能因改名未完成而编译失败——属预期，记录即可；
   TDD 红步的判据是上述两个守卫失败。

## 5. 验收命令（全部实测，原始输出入日志；本机 load 45+，命令慢，如实记录耗时，禁止伪造）

| # | 命令 | 期望 |
|---|---|---|
| 1 | `cargo test -p libos` | 零失败；总数 = WS1 基线 90 + 本批新增守卫用例数 |
| 2 | `cargo test -p libos --test terminology_guard` | 全绿（**显式 selector**，F1 教训：中文用例名匹配不到二进制名 filter） |
| 3 | `cargo test -p libos --features verification-harness` | 零失败；基线 93 |
| 4 | `cargo +nightly-2026-09-05 build -p libos --target wasm32-unknown-unknown` | 通过；警告集与 WS1 基线逐条对照（18 条，仅 engine_cancel→host_cancel 换名后的集合），零新增 |
| 5 | `cargo check -p libos -p engine -p server -p web-wasm -p native-store --all-targets` | 通过；唯一 warning 仍是 packages/engine/src/lib.rs:79 unused import thread_facade（基线既有）；**F2 的 REGISTERED_RESIDUE dead_code 警告必须消失** |
| 6 | `node --test scripts/libos-browser-boundary.test.mjs` | 5/5 |
| 7 | `node --test scripts/check-web-release-wasm.test.mjs` | 20/20 |
| 8 | `node --test scripts/build-targets.test.mjs` | 24/24 |
| 9 | `node --test scripts/package-static-web.test.mjs` | 2/2 |
| 10 | `node --test apps/web/src/host/engine-clock-env.test.ts` | 2/2 |
| 11 | G6 枚举的宿主测试文件逐个 `node --test <file>` | 与 pristine HEAD 对照：既有失败集合不变（见下），零新回归 |
| 12 | `pnpm -s tsc -b apps/web`（按仓库既有类型检查命令） | 既有 2 个 error（remote-restore.ts TS1294、tauri-host.ts TS2349）不得增加 |
| 13 | 旧名 grep：`packages/libos` 内 3.1~3.4 旧名零命中（守卫自身登记处与 ENGINE_SPIN_* 除外）；`apps/web/src`、`scripts` 内 D 表旧名零命中 | 零命中 |

**既有失败对照方法**（WS1 先例，ws1-impl-record §5）：对每个失败文件用
`git worktree add <HEAD> --detach <tmpdir>` 建纯净工作区（符号链接 node_modules）重跑，
失败集合一致才可判定为既有失败。已知既有失败：本机 Node 25.8.2 vs 钉版 24.18.0 导致
7 个 web 测试文件失败（remote-restore.ts parameter property 触发
ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX，可用 `NODE_OPTIONS=--experimental-transform-types`
绕过——这是环境适配不是仓库改动）；wasm-pack 本机产物不完整导致
frontend-build.test.mjs 2 个失败。

## 6. 回传格式与证据路径

- `agents/libos-generic-refactor-20261118/ws1b-progress.md`：**每 15 分钟更新一次**
 （已读文件、已改文件、下一条命令、遇到的阻塞）。
- `agents/libos-generic-refactor-20261118/ws1b-red.log` / `ws1b-green.log`：原始输出。
- `agents/libos-generic-refactor-20261118/ws1b-impl-record-20261118.md`：结论、验收表
 （命令/结果/与基线对照）、改动文件清单、**主动上报的偏差**（发现问题不许自己扛，
 也不许静默扩范围）、既有失败对照结论。
- **不提交**（L3 不提交）。如 `git mv` 把 rename 放进索引，在记录里提醒 L0 用显式
 pathspec，禁 `git add -A`。

## 7. 时间盒与升级

- 单次运行 wall-clock 时间盒 **90 分钟**；超时 1.5 倍未完成：上报进度与剩余，
  由 L0 决定续跑、降级或改范围。
- 单点阻塞超过 3 轮（如某测试无法归因）立即上报，不得无限深挖。
- 完成后由 L0 派**未实施本批的 fresh agent** 做独立复核（大 A 语义 + 必要性 +
  边界测试完备性），通过后才算 WS1b 收尾。

## 8. 身份与权限（开工必读）

- 你是**实施代理**（相当于 L3/L4），不是主控，不是 L0。不要读 AGENTS.md / ROLE.md /
  memory/ 等治理文档（读了会产生身份幻觉，历史已 7 次因此停滞/跑偏）。
- 不得派生任何 subagent；不得自行改写本派工单（发现问题写进 progress/impl-record 上报）。
- 不得为让测试通过而弱化断言；失败如实记录。
- 与用户没有沟通渠道，也不要尝试联系。
