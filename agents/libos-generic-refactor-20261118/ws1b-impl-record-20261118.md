# WS1b 实施记录（L3/L4 实施代理，2026-11-18）

> 任务书：`ws1b-plan.md`（L0 在「运营例外」下直派）。
> 原始输出：`ws1b-red.log`（红步）、`ws1b-green.log`（绿步 + 全量验收）。
> 进度流水：`ws1b-progress.md`。

## 1. 结论

**WS1b 完成：libos 访客主 Worker 角色名 engine → primary 全量改名 + 术语守卫修复
（F2）+ 宿主同步。纯命名改动，零行为变更；验收命令全绿；相对 pristine HEAD 零新增
失败、零新增警告。** 附带 4 项必须上报的偏差（§4）与 1 项计划缺陷（§5）。

## 2. 验收命令实测（本机 load 45+，他人 isla-runner/verilator 占满多核，如实记录耗时）

| # | 命令 | 结果 | 与基线对照 |
|---|---|---|---|
| 1 | `cargo test -p libos` | **91 passed / 0 failed** | 基线 90 → +1（新增守卫用例） |
| 2 | `cargo test -p libos --test terminology_guard` | **5 passed / 0 failed** | 基线 4 → +1（`访客角色模块已按新名落盘`）；F1 教训已遵守：显式 `--test` selector |
| 3 | `cargo test -p libos --features verification-harness` | **94 passed / 0 failed** | 基线 93 → +1 |
| 4 | `cargo +nightly-2026-09-05 build -p libos --target wasm32-unknown-unknown` | 通过（0.63s，增量） | **用全新 target 目录与 pristine HEAD 工作树同构重建，警告集逐条相同（21 行，含 libos lib 18 条与 `host_cancel`），零新增** |
| 5 | `cargo check -p libos -p engine -p server -p web-wasm -p native-store --all-targets` | 通过（27.4s） | 与 pristine HEAD 同构对照：**基线 11 行警告 → 当前 9 行**；差异正是 `REGISTERED_RESIDUE is never used` 及其汇总行消失（F2 已修）；其余 9 条（`engine/src/lib.rs:79 unused import thread_facade`、web-wasm/server test-target 死代码）为基线既有 |
| 6 | `node --test scripts/libos-browser-boundary.test.mjs` | 5/5 | 与基线相同 |
| 7 | `node --test scripts/check-web-release-wasm.test.mjs` | 20/20 | 与基线相同 |
| 8 | `node --test scripts/build-targets.test.mjs` | 24/24 | 与基线相同 |
| 9 | `node --test scripts/package-static-web.test.mjs` | 2/2 | 与基线相同 |
| 10 | `node --test apps/web/src/host/engine-clock-env.test.ts` | 2/2 | 与基线相同 |
| 11 | **全量 web 测试**（338 个 `*.test.ts[x]`，逐文件 4 并发，`NODE_OPTIONS=--experimental-transform-types`） | 当前树 **327 过 / 11 挂** | pristine HEAD 同法 **326 过 / 12 挂**；**当前树失败集 ⊆ 基线失败集（11 ⊂ 12），零新增失败**。唯一反向差异 `src/save/file-target-permissions.test.ts` 基线挂、当前树单独重跑 2/2 过（权限类抖动，与本批无关，本批未触碰 save/file-target 代码） |
| 12 | `pnpm exec tsc -b`（apps/web） | 仅 2 个 error | 与基线**逐条相同**：`remote-restore.ts(3,15)` TS1294、`tauri-host.ts(815,19)` TS2349；**零新增**（过程中曾新增 4 个，已修，见 §4.3） |
| 13 | `node scripts/run-script-tests.mjs` | 98 过 / 2 挂 | 2 个失败与 WS1 登记的既有失败逐条相同（`frontend-build.test.mjs` 的 WASM copy 两例，本机 wasm-pack 产物不完整所致） |
| 14 | 旧名 grep 清零 | `packages/libos` 内 BANNED 旧名零命中（守卫自身与 `ENGINE_SPIN_*` 登记项除外）；`apps/web/src`、`scripts` 内 D 表旧名零命中 | 守卫 5/5 已固化该性质 |

**TDD 红步证据**（`ws1b-red.log`）：先改守卫与 browser-boundary 期望后，
`terminology_guard` **3 failed / 2 passed**（旧宿主角色名零出现、新名已就位且非空壳、
访客角色模块已按新名落盘），`libos-browser-boundary` **2 failed / 3 passed**
（required 清单 ENOENT + 指纹断言）。改名完成后双双转绿。

## 3. 改动文件清单（git status 50 项 = 48 个受控改动 + 2 个本工作文件）

- **packages/libos（11 项）**：
  - `git mv`（索引已暂存 rename，提交须用显式 pathspec）：
    `browser/engine-supervisor.ts` → `browser/primary-supervisor.ts`；
    `browser/facade-engine-protocol.ts` → `browser/facade-primary-protocol.ts`；
    `browser/facade-engine-handshake.ts` → `browser/facade-primary-handshake.ts`。
  - Rust：`src/wasm_tombstone.rs`（`PrimaryRecords.engine`→`primary`、`ENGINE_ID`→`PRIMARY_ID`、
    全部 `records.engine` 引用、注释）、`src/thread_facade.rs`（仅注释）。
  - TS：上述三文件内全部导出符号/私有标识符/wire 字符串/错误码/location 标签/结构字段/
    错误文本/注释；`browser/facade-supervisor-control.ts`、`browser/facade-thread-binding.ts`
    （`FacadeThreadRole` 联合成员与校验分支）、`browser/wasm-lifecycle-observation.ts`
    （三处 role 联合）、`browser/facade-supervisor.ts`（2 处注释）、`browser/README.md`（模块表）。
  - 测试：`tests/terminology_guard.rs`（重写，见 §3.1）。
- **apps/web-wasm（1 项，范围外必要改动，见 §4.1）**：`src/lib.rs`
  `TombstonePrimaryLayout.engine` → `primary`。
- **scripts（1 项）**：`libos-browser-boundary.test.mjs`（required 清单 + 指纹断言改新文件名）。
- **apps/web（35 项）**：
  - 3 个 shim/适配器：`host/facade-engine-handshake.ts`、`host/facade-engine-protocol.ts`
    （文件名保留、改指向 libos 新文件）、`host/engine-supervisor.ts`（适配器改 import 与
    内部类型别名；对外 API `createEngineSupervisor`/`EngineSupervisorOptions` 按规则 B 保留）。
  - 生产逻辑：`host/facade-engine-initialize.ts`（`createFacadePrimaryHandshake` +
    `bindFacadeThreadEnvironment` 的 `role: "primary"`）、`host/engine-control-owner.ts`
    （`markPrimaryUnallocated`、`bootstrapPrimaryTransport`、生命周期观测 `event.role === "primary"`、
    `PrimarySupervisorOptions.primary` 选项键）、`host/engine-control-client.ts`（见 §4.3）、
    `host/wasm-worker.ts`、`host/wasm-ingress-worker.ts`、`host/wasm-publisher-worker.ts`、
    `host/wasm-checkpoint-worker.ts`（`parseFacadePrimarySubstrate` + wire 字符串）、
    `app/error-details.ts`（见 §4.3）。
  - 测试与夹具：22 个 `.test.ts` + 3 个 `test-support`（wire 字符串、primary 布局 JSON 字段、
    `PrimarySupervisorOptions.primary` 选项键、角色联合值、`bindPrimaryTransport`）。

### 3.1 术语守卫重写（`tests/terminology_guard.rs`）

1. **F2 修复**：`REGISTERED_RESIDUE` 改为 `(&str, &str)`（名字 + 所在文件）并成为
   `登记残留仍在原处未被误改` 用例的**唯一**断言来源（删除用例体硬编码副本，死代码警告消除）；
   新增「残留与 BANNED 不得冲突」断言，防止"既登记不改又列入清零"的矛盾；
   新增「清单不得为空」断言，防止空清单令用例静默通过。
2. **F3 收口**：文件头注释显式写明 `scan_all()` 只覆盖 `packages/libos/{src,browser,examples}`
   且不含 `tests/`（守卫自身因此不被扫描），并声明**这不构成仓库级清零证明**——宿主侧
   engine 词汇按规则 B 有意保留，只有共享契约（规则 C）要求两端同步。
3. **BANNED 追加 WS1b 旧名**：`EngineSupervisor`、`markEngineUnallocated`、`bootstrapEngine`、
   `FacadeEngine`、`facadeEngine`、`bindEngineTransport`、`FACADE_ENGINE_BOOTSTRAP`、
   `engine-supervisor`、`facade-engine`、`ENGINE_ID`（`ENGINE_ID` 按计划从残留清单移入）。
4. **REQUIRED 追加 WS1b 新名**：`PrimarySupervisorOptions`、`createPrimarySupervisor`、
   `markPrimaryUnallocated`、`bootstrapPrimaryTransport`、`FacadePrimarySubstrateMessage`、
   `parseFacadePrimaryConfigured`、`createFacadePrimaryHandshake`、`facadePrimary`、
   `bindPrimaryTransport`、`FACADE_PRIMARY_BOOTSTRAP`、`primary-supervisor`、`facade-primary`、
   `PRIMARY_ID`。（刻意不收录 `FacadePrimary`——WS1 前已被 `FacadePrimaryLayout` 占用，
   属弱断言。）
5. **新增用例** `访客角色模块已按新名落盘`：断言三个新文件存在且三个旧文件不存在
   （防"靠删文件过检"）。

## 4. 必须上报的偏差

### 4.1 范围外必要改动：`apps/web-wasm/src/lib.rs`（计划 §3.1 只列了 `packages/libos/src`）
派工单的规则 C 说"libos 改则宿主必须同步，禁止只改一端"，但 §3.1/§3.6 的文件枚举漏了
**primary 布局 JSON 的真正生产者**：`TombstonePrimaryLayout`（`#[derive(serde::Serialize)]`）
经 `wasm_tombstone_init_primary()` 序列化给 JS，其字段名就是 TS `parsePrimary` 校验的
`{primary, ingress, publisher, death}` 键名与排序键。只改 TS 消费端会让运行期直接抛
"primary 布局字段非法"。已按最小必要改名 1 个结构字段 + 1 个局部变量 + 1 条注释，
**请 L0 确认该范围外改动**。

### 4.2 计划 G6 枚举遗漏 2 个文件（只被全量测试套件抓到）
`apps/web/src/host/engine-control-client.ts` 与 `apps/web/src/app/error-details.ts`
不在派工单任何清单里，却各自**校验 libos 的角色契约值**（前者 3 处：
`memoryRegistered`/`allocationConfigured`/`quiescent` 的 role 白名单；后者 1 处：
tombstone identity.role 展示校验）。漏改的后果不是编译错误而是**运行期拒绝 +
宿主创建 rejected**（`session-host-lifecycle-worker-release.test.ts` 挂：
`WASM_CONTROL_WORKER @ worker-host.control: memoryRegistered 身份无效`）。
已修。**建议 L0 在派工单模板里补一条"grep 角色/协议枚举值，而非只 grep 符号名"**。

### 4.3 过程中我引入并自行修复的 4 个新类型错误（诚实登记）
全局替换只覆盖 `role: "engine"` 形态，漏了 `event.role === "engine"`、
`createEngineSupervisor({ engine, ... })` 简写选项键、`fixture("engine")` 传参等形态，
`tsc -b` 报 4 个新 error；连同 §4.2 的运行期失败，均已修复并复跑确认回到基线 2 error。

### 4.4 主动收回 1 处越界改名
`engine-control-owner.ts` 的 `workerEventFailure(event, role: "engine" | "ingress" | "publisher", ...)`
被全局替换误改。该角色类型是**宿主自产的 where 标签**（`engine-control-worker.${role}.${kind}`），
调用点传 `"engine"`，与 libos 契约无关（规则 B）。已改回 `"engine"`，两侧一致。

### 4.5 保留而未改的宿主 engine 词汇（规则 B，供复核抽样）
`createEngineSupervisor`/`EngineSupervisorOptions`（宿主适配器对外 API）、
`FacadeEngineGlue`/`createFacadeEngineInitializer`/`EngineEnvironment`、
宿主错误文本（"engine init ..."、"engine transport 只允许绑定一次"等）、
`engineLifecycle`/`engineQuiescent`/`initializationProgress phase: "engine"`/
`InitializationPhase = "engine"`、`engine-control-worker.*` where 标签、
`VITE_ENGINE_DIAGNOSTICS`、`where: "engine::commit_tick"`（packages/engine 业务错误码）、
测试标题中的 "engine" 措辞。共 28 个文件仍含宿主自有 engine 词汇。

### 4.6 局部变量命名判断
`createPrimarySupervisor` 内持有 `FacadePrimaryLayout` 的局部变量仍名 `primary`，
于是字段访问呈 `primary.primary.address`。判断：与 `primary.ingress.address`、
`primary.publisher.address`、`primary.death` 完全同构，且避免动 `FacadeSubstrate.primary`
公开字段，故不改局部变量名。若复核认为可读性不可接受，可另行决策。

## 5. 给 L0 的未决项

- **D5 仍待用户拍板**：`ENGINE_SPIN_DISABLE`/`ENGINE_SPIN_US` 未改名，守卫残留清单
  已显式登记（并新增"不得与 BANNED 冲突"断言）。
- **提交**：本批未提交（L3 不提交）。`git mv` 已把 3 个 rename 放进索引，
  **提交必须用显式 pathspec，禁 `git add -A`**（工作区另有 2 个未跟踪工作文件）。
- **建议**：WS4（deferred reclamation 语义对齐）之前，可考虑把 §4.2 的"契约枚举值
  grep"补进派工单模板；本次若没有全量 web 套件对照，该漏改会被漏过。
