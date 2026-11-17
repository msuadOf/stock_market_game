# WS1 执行计划 v2：host 侧契约与 libos 内部名去项目化（2026-11-18）

> 本文件取代 v1 的范围与验收口径（目标不变）。v1 的缺陷与修正见下「修订说明」。
> 术语基准见「术语澄清」——这是本批与后续批的分界，实施前必读。

## 修订说明（v1 → v2，L0 只读核查后重写，2026-11-18 05:2x）

L0 在派工前用只读命令核查 v1 命名表，发现五类缺陷。按 v1 实施会产生
"packages/libos 侧绿、仓库其余侧红"的**假绿**（`scripts/check-web-release-wasm.mjs`
的产物门会因"时钟 import 缺失"而红，浏览器契约夹具会 link 失败），故重写。

| # | v1 缺陷 | 证据（L0 实测） | v2 处置 |
|---|---------|----------------|---------|
| 1 | 消费面只列 `packages/libos/{src,browser}`，漏 8 个仓库内 `engine_clock_now` 消费方 | `grep -rn engine_clock_now` 命中 13 个文件，其中 8 个在 libos 之外 | 全量列入「消费方同步清单」，逐文件给出现次数与改法 |
| 2 | 漏 `packages/libos/examples/libos_boundary_cost.rs` 的 wasm 臂 extern | 该文件 46/55 行（`fn engine_clock_now` + 调用） | 列入本批——它是 5% 封装税探针（`libos-boundary-worker.mjs` 直连臂）的 Rust 侧对端 |
| 3 | 未定义 `ENGINE_SPIN_*` 与 `facadeEngine*` 的归属，实施者只能猜 | `wait/native.rs:54,56,69`；`facade-engine-protocol.ts` 导出面 + apps/web 10 处 wire 字符串 | 显式分三档：本批改 / WS1b 改 / 登记不改（D5 待用户） |
| 4 | `wasm_tombstone.rs` 的 `engine` 字段与 `ENGINE_ID` 未列入 | `wasm_tombstone.rs:223,229,253,263` | **初版误列入本批，已被第 6 条推翻**：它们是主 Worker 角色名，归 WS1b |
| 5 | 术语歧义未澄清：Rust 侧 `engine`=请求方（host），TS 侧 `engine`=主 wasm 模块（guest） | `roles.rs:1,324`（"engine 请求者"/`engine_cancel`） vs `engine-supervisor.ts:21`（`FacadePrimaryLayout.engine` = workerId 0 的主 worker） | 写入「术语澄清」；两批分别落 host / primary，禁止互相套用 |
| 6 | **v2 自身仍有一处归类错误**（L3 实施前自查发现，2026-11-18 05:3x）：v2 把 `wasm_tombstone.rs` 的 `engine:` 字段与 `ENGINE_ID` 归进"Rust 侧 engine=请求方=host"。实际它们是**主 Worker 角色名**，与 `INGRESS_ID`/`PUBLISHER_ID`/`AUXILIARY_ID` 并列成组（`PrimaryRecords { engine, ingress, publisher, auxiliary }`），指访客主 worker 而非 host 请求方 | `wasm_tombstone.rs:221-231,253,263,267`；`thread_facade.rs:273`（"engine/ingress/publisher 记录"） | 移出本批、改归 WS1b（与 TS 侧 `FacadePrimaryLayout.engine` 同批改 `primary`）；守卫测试把 `ENGINE_ID` 列入"登记残留"而非禁用清单 |

## 术语澄清（命名基准，防歧义）

- **Rust 侧**（`clock` / `facade_slot` / `deferred_drop`）：`engine` 指**调用 libos 的请求方**
  ——发起 spawn、取消、等待、读结果的那一端。通用库语境下它就是 **host**。本批统一改 host。
  **例外**：`wasm_tombstone` 的 `PrimaryRecords.engine`/`ENGINE_ID` 与 `thread_facade.rs:273`
  不是请求方，而是与 ingress/publisher/auxiliary 并列的**主 Worker 角色名**——归 WS1b 改
  `primary`，不得在本批改 host（会用同一个词混掉两个含义）。
- **TS browser 侧**（`engine-supervisor.ts` / `facade-engine-handshake.ts` /
  `facade-engine-protocol.ts`）：`engine` 指**被监督的主 wasm 模块**（访客），与
  `ingress` / `publisher` / `death` 并列，是 worker 角色名。通用库语境下应叫
  **primary / child**。这批连同 wire 字符串 `"facadeEngine*"` 整体放到 **WS1b**。
- 两个含义不同：**不得**把 TS 侧的 engine 也叫 host，也**不得**用"默认一个词"混掉差异。
- 产品侧 `apps/web/src/host/engine-*.ts` 的文件名与符号是产品自己的词汇（产品把它的
  wasm 模块叫 engine），本批**不动**，只改指向 libos 的 import 路径。

## 范围决策（L0 定）

### 本批改（WS1）

Rust 侧请求方/host 语义 + libos 自身实现名 + `host_clock_now` wire 名两端 + 其全部消费方。

### WS1b（下一批，需独立计划与独立复核）

`browser/engine-supervisor.ts`、`facade-engine-handshake.ts`、`facade-engine-protocol.ts`
三个文件名及其导出符号（`createEngineSupervisor`、`EngineSupervisorOptions`、
`parseFacadeEngine*`、`FacadeEngine*Message`、`createFacadeEngineHandshake`）、
wire 字符串 `"facadeEngineSubstrate" | "facadeEngineMemory" | "facadeEngineConfiguration" |
"facadeEngineConfigured" | "facadeEngineDeath"`、`FacadePrimaryLayout.engine` 字段。
依据：这些名字指向访客/主 worker，且 wire 字符串由 apps/web 多处生产、libos 解析，
属跨 10+ 产品文件的协议迁移，必须与 WS1 分开排批、单独复核，不得混入本批。

### 登记不改（D5，待用户拍板）

`ENGINE_SPIN_DISABLE` / `ENGINE_SPIN_US`（`packages/libos/src/wait/native.rs:54,56,69`）。
依据：这是运维环境变量契约，被
- `scripts/performance/runtime-sync-policy.mjs` 的 receipt schema（`runtime_environment`
  精确键集合，626/627/877 行）与
- `packages/engine/src/runtime/watchdog_spin_tests.rs:167` 的 panic 文本断言与
- `docs/build-and-deployment.md:267-274` 的操作文档
三处消费。改名会改变性能收据 schema，破坏既有 31 对 AB/BA 封装税证据的可比性。
**默认本批不动**，由守卫测试显式登记该豁免（见「守卫测试」），是否改名等用户 D5。

## 命名表

### Rust（packages/libos/src/ + examples/）

| 旧 | 新 | 位置（实测行号） |
|----|----|------------------|
| `engine_clock_now`（extern import、调用、全部文档注释） | `host_clock_now` | `src/clock.rs:4,12,15,29,42,57`；`src/facade_slot/platform.rs:8`；`examples/libos_boundary_cost.rs:46,55` |
| 错误文本前缀 `engine::clock` | `libos::clock` | `src/clock.rs:75,83,152,160` |
| `seam_engine_fail_seen`（trait 方法 + 分发 + 测试 impl） | `seam_host_fail_seen` | `src/facade_slot/platform.rs:56,57,207,208`；`src/facade_slot/roles.rs:225`；`src/facade_slot/tests/mod.rs:82,251` |
| `engine_cancel`（pub fn + 3 处测试调用） | `host_cancel` | `src/facade_slot/roles.rs:324`；`src/facade_slot/tests/interleave_tests.rs:244`；`src/facade_slot/tests/lifecycle_tests.rs:361,655` |
| 线程名 `engine-deferred-drop` | `libos-deferred-drop` | `src/deferred_drop.rs:108` |
| 注释中的 engine 请求方/ACK/自回收/TLS 等提法 | host 对应词 | `src/facade_slot/roles.rs:1,26,36,70,93,316`；`src/facade_slot/arena.rs:21,28,205,450,620`；`src/facade_slot/codec.rs:27,29,31`；`src/facade_slot/test_supervisor.rs:96,260,265`；`src/facade_slot/tests/interleave_tests.rs:4,25,48,58,185,186,200,215,240,282,312`；`src/facade_slot/tests/lifecycle_tests.rs:27,98,99,126,163,360`；`src/facade_slot/tests/exhaustion_tests.rs:174,184,191`；`src/wasm_tombstone.rs:246`；`src/deferred_drop/wasm_owner.rs:1,59`；`src/wait/native.rs:44`（**仅注释**；同文件 54/56/69 的 env 名属 D5，不动） |

> 实施方式：上表是**必须清零的旧名清单**，不是穷尽 Sites。允许用
> `grep -rni engine <上表文件>` 自行发现其余同义注释点并一并改；改完后
> `grep -rn` 旧名在这些文件内必须零命中（守卫测试会查）。

### TS（packages/libos/browser/）

| 旧 | 新 | 位置 |
|----|----|------|
| 文件 `engine-clock-env.ts` | `host-clock-env.ts` | `browser/engine-clock-env.ts` 整体 |
| 导出 `engine_clock_now()` | `host_clock_now()` | 同文件 29 行 |
| 导出 `engineClockDegradation` | `hostClockDegradation` | 同文件 21 行；消费方 `apps/web/src/host/engine-clock-env.test.ts:3,17,25` |
| 日志标签 `[engine-clock]` 与文案 "engine 时钟门面" | `[host-clock]` / "host 时钟门面" | 同文件 25 行 |
| 注释中的 `env.engine_clock_now`、`engine::clock`、`apps/web/src/host/engine-clock-env.ts` 路径 | `env.host_clock_now`、`libos::clock`、新文件名 | 同文件 8,9,13 行 |
| `browser/README.md` 模块表第 8 行 | 改为 `host-clock-env.ts` | `browser/README.md:8`（第 10 行 `engine-supervisor.ts` 属 WS1b，**本批不动**） |

### 不动的（显式记录，防实施者自行扩大）

- `browser/engine-supervisor.ts`、`facade-engine-handshake.ts`、`facade-engine-protocol.ts`
  及其全部导出符号与 `"facadeEngine*"` wire 字符串 → WS1b。
- `ENGINE_SPIN_DISABLE` / `ENGINE_SPIN_US` → D5，登记不改。
- `apps/web/src/host/engine-*.ts`、`facade-engine-*.ts` 的产品侧文件名与符号 → 产品词汇，
  本批只改指向 libos 的 import 路径。
- `agents/libos-contract/`、`docs/` 中的历史表述 → 历史证据，不改写。
- 槽协议状态机名词（OK/FAIL/CANCELLED/ACK/join）本就是通用词。
- `src/wasm_tombstone.rs` 的 `PrimaryRecords { engine, ingress, publisher, auxiliary }` 与
  `ENGINE_ID`/`INGRESS_ID`/`PUBLISHER_ID`/`AUXILIARY_ID`、`src/thread_facade.rs:273` 的
  "engine/ingress/publisher 记录"：**主 Worker 角色名**，与 host 请求方是两个含义，归 WS1b
  统一改 `primary`（本批改会破坏同名并行集合的语义，见修订说明第 6 条）。

## 消费方同步清单（本批必须同改；附 L0 实测出现次数）

| 文件 | 命中 | 改什么 |
|------|------|--------|
| `apps/web/src/host/engine-clock-env.ts` | 0（只有 import 路径） | 第 2 行路径改 `.../packages/libos/browser/host-clock-env.ts`；**文件名不变** |
| `apps/web/src/host/engine-clock-env.test.ts` | 4 | `engine_clock_now`→`host_clock_now`、`engineClockDegradation`→`hostClockDegradation`、注释里的 `env.engine_clock_now`/`engine 时钟门面` |
| `scripts/libos-browser-boundary.test.mjs` | 0（只引用文件名） | 5 处：①13 行 `required` 清单 `engine-clock-env`→`host-clock-env`；②**61-65 行的参数化断言必须特殊处理**——它假定"宿主文件名 = libos 文件名"（`assert.equal(code, `export * from ".../browser/${name}.ts"`)`），而本批宿主侧仍叫 `engine-clock-env.ts`、libos 侧改成 `host-clock-env.ts`，同名前提交错；正确做法是把 `engine-clock-env` 从 62 行循环清单移出，改为一条显式断言：`apps/web/src/host/engine-clock-env.ts` 的 body 恰等于 `export * from "../../../../packages/libos/browser/host-clock-env.ts";`；③72 行动态 import 路径；④81 行闭包含存断言改 `packages/libos/browser/host-clock-env.ts`；⑤82 行 `engine-supervisor.ts` **不动**（WS1b） |
| `scripts/check-web-release-wasm.mjs` | 3 | `CLOCK_IMPORT_NAME = "host_clock_now"`（51 行）+ 33/38/169 行注释 |
| `scripts/check-web-release-wasm.test.mjs` | 14 | 全部 `engine_clock_now` 字面量与注释 |
| `scripts/build-targets.test.mjs` | 1 | 58 行 wasm import 段构造 |
| `scripts/package-static-web.test.mjs` | 1 | 13 行 wasm import 段构造 |
| `scripts/fixtures/libos-wait-api-browser.mjs` | 1 | 15 行 env 注入 |
| `scripts/performance/libos-boundary-worker.mjs` | 3 | 8 行 import 表断言、19/52 行 env 注入 |
| `scripts/performance/README.md` | 1 | 64 行 clock-now 探针说明 |
| `apps/web/vite.config.ts` | 1 | 13 行注释 `env.engine_clock_now` → `env.host_clock_now`（alias 指向产品文件，**配置不动**） |
| `packages/libos/examples/libos_boundary_cost.rs` | 2 | 46 行 extern、55 行调用 |

> 完整性自检（2026-11-18 L0 订正）：宿主侧 `apps/web/src/host/engine-clock-env.ts`
> 的文件名按计划**有意不变**（vite alias 与产品词汇），故 `engine-clock-env` 一词在宿主侧
> 的约 20 处命中属**登记保留**，不是漏改。因此自检口径按名字分两类：
> 1. `engine_clock_now` / `engineClockDegradation` / `seam_engine_fail_seen` /
>    `engine_cancel` / `engine-deferred-drop` / `engine::clock`：全仓库（排除 agents/、
>    docs/、target/、node_modules/ 与守卫测试自身）必须零命中；
> 2. `engine-clock-env`：libos 侧零命中；宿主侧命中必须全部指向
>    `apps/web/src/host/engine-clock-env.ts` 这一再导出 shim 或其测试，逐个人工确认。
> （原"全部旧名全仓零命中"的表述与"宿主文件名不变"自相矛盾，永不可满足，故作废。）

## TDD 顺序（先红后绿）

1. **写失败守卫（Rust）**：新增 `packages/libos/tests/terminology_guard.rs`。
   - 用 `std::fs` 遍历 `CARGO_MANIFEST_DIR/src`、`CARGO_MANIFEST_DIR/browser`、
     `CARGO_MANIFEST_DIR/examples`（按文本读，跨语言同查）；
   - 断言旧名清单 `engine_clock_now` / `seam_engine_fail_seen` / `engine_cancel` /
     `engine-deferred-drop` / `engine::clock` / `engineClockDegradation` /
     `engine-clock-env` 零出现；
   - 断言新名 `host_clock_now` / `seam_host_fail_seen` / `host_cancel` /
     `libos-deferred-drop` / `libos::clock` / `hostClockDegradation` /
     `host-clock-env` **各至少出现 1 次**（防止靠删代码让守卫通过）；
   - **显式登记残留**：断言 `ENGINE_SPIN_DISABLE`/`ENGINE_SPIN_US` 仍在
     `src/wait/native.rs`（D5 待用户）、`ENGINE_ID` 仍在 `src/wasm_tombstone.rs`
     （WS1b 角色名），使残留可见、后续改名必须 consciously 更新守卫；
   - 守卫里**不得**出现"大小写不敏感地禁 `engine` 子串"这种过宽规则（会误伤
     `ENGINE_SPIN_*` 与 WS1b 文件）。
2. **更新 TS 侧期望（先红）**：按「消费方同步清单」改
   `scripts/libos-browser-boundary.test.mjs` 的期望（新文件名清单 + 精确重导出串 +
   闭包含存断言），此时该测试应红。
3. **确认红**：跑 `cargo test -p libos terminology_guard` 与
   `node --test --test-timeout=10000 scripts/libos-browser-boundary.test.mjs`，
   把原始输出存 `agents/libos-generic-refactor-20261118/ws1-red.log`。
4. **改名**：按命名表改 Rust + TS，同步全部 import、注释、错误文本、测试断言。
5. **全绿**：跑「验收命令」全表，原始输出存 `ws1-green.log`。
6. **不借机构筑 API**：本批只改名，不新增/删除公开项，不改任何行为与语义。

## 验收命令（全部必须过；输出存档）

1. `cargo test -p libos`（基线 86 通过 + 守卫 4 用例；注意守卫用例名为中文，
   定向跑必须用 `--test terminology_guard`，`cargo test -p libos terminology_guard`
   这一形式匹配的是二进制名、会选出 0 个用例——2026-11-18 guard_fix3 实证）
2. `cargo test -p libos --features verification-harness`（基线 89 通过 + 守卫 4 用例；
   该命令会编译 examples，覆盖 `libos_boundary_cost.rs`）
3. `cargo +nightly-2026-09-05 build -p libos --target wasm32-unknown-unknown`
4. `cargo check -p libos -p engine -p server -p web-wasm -p native-store`（引擎零回归口径）
5. `node --test --test-timeout=10000 scripts/libos-browser-boundary.test.mjs`（基线 5/5）
6. `node --test --test-timeout=10000 scripts/check-web-release-wasm.test.mjs`
7. `node --test --test-timeout=10000 scripts/build-targets.test.mjs`
8. `node --test --test-timeout=10000 scripts/package-static-web.test.mjs`
9. `node --test --test-timeout=10000 --test-isolation=none --test-force-exit apps/web/src/host/engine-clock-env.test.ts`
   （cwd=apps/web；单文件快验，正式口径是 10）
10. `node scripts/run-web-tests.mjs`（长验收，整命令 300000ms 上限；机器被他人任务占满时
    如实登记实测 wall time，不得伪造）
11. 全仓库旧名清零 grep（见「消费方同步清单」自检段）

## 风险

- **vite alias `/^env$/`**：alias 指向 `apps/web/src/host/engine-clock-env.ts`（产品文件，
  经 `ENGINE_ENV_BROWSER_URL` 配置），本批不改名，故 alias 配置不动；只有该文件内部
  指向 libos 的 import 路径变。改错方向（去改 alias 或改产品文件名）即为越界。
- **产物门与夹具同源**：`check-web-release-wasm.mjs` 断言"恰 1 次 env.host_clock_now"，
  `libos-boundary-worker.mjs`/`libos-wait-api-browser.mjs` 注入同名 import——三处必须
  与 Rust extern 同名，任一处漏改会在**运行期**才炸，故要求同批改完并跑 wasm 构建。
- **错误文本 `engine::clock` → `libos::clock`**：若既有测试断言旧文本，同步改测试
  （属改名一部分；不得删断言）。L0 已核 `packages/engine` 无对该文本的断言。
- **`engineClockDegradation`**：仅 1 个消费方（产品侧 node 测试），改名成本低。
- **机器负载**：本机正被他人 isla-runner/chipyard 任务占满多核；编译与测试耗时会显著
  高于基线记录。长命令必须带 deadline，实测耗时如实记录，不得据此调整通过标准。
