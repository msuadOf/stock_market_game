# 既有缺陷修复批 · 实施记录（2026-11-18，L0 独自实施）

> **门禁状态：独立复核门禁未闭合。** 原因：用户授权 L0 独自实施、禁用 subagent
> （见 `l0-solo-exception-20261118.md`），树内不存在「未实施该改动的 agent」。
> 本记录由实施者本人撰写，**不构成独立复核**，须由用户终审。
> 若后续恢复 subagent 能力，可对本批补派独立复核。

## 1. 批次范围（4 项，来自 `dispatch-debt-fix-20261118.md`）

| # | 文件 | 问题 | commit |
|---|---|---|---|
| T1 | `apps/web/src/host/remote-restore.ts` | TS1294：`constructor(readonly outcome…)` 用 parameter property，违反项目 `erasableSyntaxOnly`，Node 25 strip-only 直接报错 | `ca844e07` |
| T2 | `apps/web/src/host/tauri-host.ts:815` | TS2349：`release?.()` 的元素类型被窄化成 `null`，可选调用把 `null` 剥成 `never` | `cb26f479` |
| T3 | `packages/libos/browser/facade-primary-handshake.ts` | 同文件 4 条死亡登记文案两条用 `DEAD`、两条用 `primary DEATH`，词汇不齐 | `53bc6ca9` |
| T4 | `apps/web/src/host/wasm-worker.ts` | 4 条 `engine transport …` 文案描述的是已改名的共享契约消息 `bindPrimaryTransport`，文案与 wire type 对不上 | `e2bbd278` |

## 2. TDD 红绿证据

### T1（红 → 绿）
- 红：`node --test apps/web/src/host/remote-restore.test.ts` →
  `SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript parameter property
  is not supported in strip-only mode`（整个文件无法加载）。
  另 `tsc -b --force` 报 `remote-restore.ts(3,15): error TS1294`。
- 新增回归测试 `RemoteRestoreFailure 用显式字段承载 outcome，不得依赖 parameter property`：
  锁 `instanceof Error` / `name` / `message` / `outcome` / `cause` / `Object.hasOwn(outcome)`
  与另一个构造分支，防止重构时丢 `super(message, options)` 或改公开形状。
- 绿：`remote-restore.test.ts` **3 pass / 0 fail**。

### T2（红 → 绿）
- 红：`tsc -b --force` 报 `tauri-host.ts(815,19): error TS2349: This expression is
  not callable. Type 'never' has no call signatures.`
- 根因（用最小复现探针实证，非猜测）：入口守卫
  `if (disposed || eventUnlisten !== null || failureUnlisten !== null) throw`
  把两者窄化成 `null`；TS 的控制流分析**不会因 `await bindObserverListeners()`
  重置该窄化**（已用「去掉守卫即不报错」的实验反证），于是数组元素类型是 `null`，
  可选调用 `release?.()` 再把 `null` 剥成 `never`。
- 修法：显式声明 `const pendingReleases: (UnlistenFn | null)[] = [eventUnlisten, failureUnlisten]`
  恢复真实类型，并用显式 `if (release === null) continue` 替代可选调用。
  **无 `as` 断言、无 `@ts-expect-error`、零运行时行为变更。**
- 绿：`tsc -b --force` **0 error**（修复前恰 2 个：T1 + T2）。
- **不可单元测试的诚实登记**：`reconnectObserver` 位于
  `if (contractOwners !== null)` 块内，而 `contractOwners` 仅在
  `import.meta.env?.MODE === "e2e" && VITE_SESSION_AUTHORITY_CONTRACT === "1"` 时非 null；
  Node 单测下恒为 null，该路径**只能在 e2e 桌面构建中触达**。
  因此本项只有类型级修复与红绿证据，无 Node 行为测试；这是测试可行性限制，不是遗漏。

### T3（红 → 绿）
- 红：新增测试 `death 登记链路文案与 facadePrimaryDeath 术语一致，不混用 DEAD`
  → `AssertionError: 守卫文案…实际为「DEAD 只允许在 Memory 登记后登记一次」`。
- 修法：两处 `DEAD …` → `primary DEATH …`，与同文件
  `primary DEATH 登记等待超过 10000ms` / `primary DEATH 尚未由主侧确认`
  及消息类型 `facadePrimaryDeath` / `facadePrimaryDeathRegistered` 对齐。
- 绿：`facade-engine-handshake.test.ts` **7 pass / 0 fail**。
- 范围说明：`JOIN_DEAD_CODE`（slot 状态机编码）与 `wasm-wait-death.ts` 的
  `wasm DEAD`（指 Rust 全局 DEAD 标志）**不在本项范围**，未改。

### T4（红 → 绿）
- 红：新增测试文件 `wasm-worker-transport-terms.test.ts`，
  断言守卫失败文案必须匹配 `/^primary transport /`
  → 实际 `engine transport 必须是对象`。
- 修法：`dispatch-debt-fix-20261118.md` 点名的 4 处改为 `primary transport …`，
  与同仓 `wasm-ingress-worker.ts` 的 `ingress transport 字段无效` 命名惯例一致。
- 绿：`wasm-worker-transport-terms.test.ts` **2 pass / 0 fail**
  （含「合法绑定不报错」对照，证明没有把守卫改坏）。
- 范围说明：`engine transport controlPort 尚未绑定`（指宿主自有 `engineControlPort`）
  与 `engine 不接受 transport 绑定后的全局消息`（指整个 WASM 引擎）**未改**，
  属宿主自有词汇（规则 B）。

## 3. 回归证据（区分「我引入的失败」与「既有失败」）

方法：对每个可疑失败，用**受控基线**复现——只保留 `remote-restore.ts` 的
最小等价修复、其余改动全部回退到 HEAD，再跑同一文件。若失败集完全相同，
则判定为既有失败。

| 测试文件 | 当前树 | 受控基线（仅最小修复） | 判定 |
|---|---|---|---|
| `remote-restore.test.ts` | 3/0 | — | 本批修复对象 |
| `tauri-host.test.ts` | 41/0 | — | 无回归 |
| `facade-engine-handshake.test.ts` | 7/0 | — | 本批修复对象 |
| `wasm-worker-transport-terms.test.ts` | 2/0 | — | 本批新增 |
| `wasm-worker-failure.test.ts` | 36/0 | — | 无回归 |
| `wasm-worker-facade-init / ingress-bridge / restore-preflight` | 1/0、4/0、3/0 | — | 无回归 |
| `wasm-worker-ownership.test.ts` | 47 过 / **5 挂** | 47 过 / **5 挂**（同名同因） | **既有** |
| `remote-lifecycle.test.ts` | 10 过 / **3 挂** | 10 过 / **3 挂**（同名同因） | **既有** |
| `worker-host-w1-bootstrap.test.ts` | 12 过 / **1 挂** | — | **既有**（与记录基线一致） |
| `session-host-lifecycle.test.ts` | 51 过 / **4 挂** | 51 过 / **4 挂**（同名同因 `WasmDocumentMemoryError`） | **既有（环境）** |
| 其余 13 个受影响文件（import 闭包内） | 全 0 挂 | — | 无回归 |

既有失败原因：`WasmDocumentMemoryError: 真实发布包尚未证明 String restore 与
topology 导出` —— 本机 wasm 发布产物不完整，属环境缺口，非代码缺陷。

### 全量 web 套件：未能取得完整结论（如实登记）

- 用官方 `scripts/run-web-tests.mjs` 跑了 2 轮（第 2 轮加
  `STOCK_GAME_WEB_TEST_CPU_BUDGET=32`），**两轮各有 4 个文件因 10 秒单文件 deadline
  超时被中止**，且**两轮超时的文件不同**（第 1 轮：initial-allocation、
  facade-supervisor、facade-wasm-module、engine-control-lifecycle；
  第 2 轮：protocol-effects 等）。
- 超时原因全部是 `reached its final cleanup cutoff within the total 10000ms deadline`，
  **没有一条是断言失败**。机器 load 40~44（他人 isla-runner/verilator 占满），
  4 个并发进程在 128 核上跑不动 10 秒预算。
- 按 AGENTS.md「单条命令/单 case 10 秒硬上限」与「不得把分钟级运行伪装成普通单测」，
  L0 **不放宽 deadline、不谎报通过**，改为以上述「受影响文件逐一 + 受控基线」的
  方式取得确定性回归证据。全量套件需在机器负载下降后重跑。

## 4. 大 A 语义影响

**零影响。** 4 项全部是：类型语法合规（T1）、TS 控制流窄化缺陷的类型修正（T2）、
错误文案术语统一（T3/T4）。未触碰任何交易、结算、存档、撮合逻辑；
未改任何 wire 字符串、错误码、消息 type、存档 schema 或 API 契约。
T3/T4 只改**面向人的错误消息文本**，且改后与对应 wire type 更一致（更不易误读）。

## 5. 复核门禁

未闭合（无独立审查者）。需用户终审：
1. T2 的修法（显式类型 + 显式 null 判定，而非 `as` 断言）是否可接受；
2. T3/T4 的术语方向（`primary DEATH` / `primary transport`）是否认可；
3. 全量 web 套件延期重跑是否可接受。
