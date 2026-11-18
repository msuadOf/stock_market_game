# WS4 实施记录 · WASM 侧 deferred reclamation 浏览器严格合同（2026-11-18）

> 实施者：L0 主 agent（用户已授权独自实施，见 `l0-solo-exception-20261118.md`；
> `step-5-preview` 第 17 次仍被 runtime 拒绝，可用集合
> `gpt-6.1-sol, gpt-6.2-sol, gpt-6-astra, gpt-6.2-astra, gpt-6.1-terra`）。
> 独立复核门禁：**未闭合**（无可用 subagent），须用户终审。

## 1. 结论

WS4 从"侦察完成、缺口未证"推进到**浏览器侧严格合同在真实 Chromium 全绿**：
`--deferred-contract` 与 `--deferred-lifecycle-contract` 两个入口均 exit 0。
同时修掉 3 类由 LibOS 去项目化改名引发的**夹具 API 漂移**（此前全仓无人跑过该夹具，
漂移一直潜伏），并新增守卫测试防止再犯。

## 2. 此前登记的阻塞：根因不是代码缺陷，是构建命令缺受控 sysroot

历史记录把 `undefined symbol: wasm_tombstone_std_marker` 当成待查缺陷。实际根因：
`wasm_tombstone_std_marker` 只存在于 `scripts/wasm-panic/patch-std.mjs` 打过补丁的 std
源码里，必须经 `scripts/frontend-wasm-sysroot.mjs` 的 `withFrontendWasmSysroot()`
（或 `verify-wasm-thread-combo.mjs` 的 `prepareBrowserFailureFixture`）注入
`RUSTC_WRAPPER` + `WASM_PANIC_SYSROOT` 才会被编译进去。**直接**
`cargo +nightly-2026-09-05 build -p web-wasm --target wasm32-unknown-unknown`
用的是未打补丁的 rust-src，链接期必然缺符号。属操作错误，非回归。

正确链（本次实测）：准备受控 sysroot → `wasm-pack build apps/web-wasm --target web
--dev --out-dir <pkg> --features verification-harness` → Chromium 跑 `run.mjs`。
构建 2m15s + wasm-bindgen 38s，`CARGO_BUILD_JOBS=16`，机器 128 核（当时 load 37，
占用者为其他会话的 isla/isarch 构建，非本任务）。

## 3. 修掉的 3 类夹具漂移（同源：WS1/WS1b 去项目化改名）

| # | 漂移 | 症状 | 修法 |
|---|---|---|---|
| F1 | supervisor 选项 `engine:` → `primary:`；`bootstrapEngine()` → `bootstrapPrimary()` | `TypeError: Cannot read properties of undefined (reading 'terminate')`， AggregateError "Worker 资源清理失败"（原始错误被 cleanup 吞掉） | `main.ts`、`join-lifecycle-main.ts` 改名为当前 API |
| F2 | 线程角色 `role: 'engine'` → `'primary'` | `Error facade_thread_env：未知角色 engine` | `engine.ts`、`full-host-engine.ts`、`join-lifecycle-engine.ts`、`owner-engine.ts`、`primary-worker.ts` |
| F3 | reclaimer 线程名 `engine-deferred-drop` → `libos-deferred-drop` | 严格合同把真实后台析构误判成"没有专属 Worker" | `deferred-contract.mjs`、`deferred-contract.test.mjs`、`deferred-lifecycle-contract.mjs`、`deferred-lifecycle-contract.test.mjs`、`agents/libos-contract/browser-perf/report.mjs` |

另修 `primary.ts` 读取布局字段 `primary.engine` → `primary.primary`
（`FacadePrimaryLayout` 同批改名）。

**为什么一直没被发现**：夹具在 `agents/` 下，不在任何 tsconfig 内，`tsc -b` 覆盖不到；
`packages/libos/tests/terminology_guard.rs` 的旧名清单只覆盖 `packages/libos`；
且该夹具从未被真正运行过（README 自述"只写了代码，尚未编译或运行"）。

## 4. 新增守卫（TDD：先红后绿）

`scripts/libos-browser-fixture-api.test.mjs`（2 个用例）：
1. 用 TypeScript AST 检查夹具全部 `createEngineSupervisor/createPrimarySupervisor`
   构造点必须传 `primary`、不得传 `engine`，不得调用 `bootstrapEngine`，
   线程角色不得为 `engine`，布局元素访问不得取 `'engine'`；
2. 夹具目录与 `agents/libos-contract/browser-perf` 全文件不得残留 `engine-deferred-drop`。

红证据：`ws4-fixture-api-red-20261118.log`（5 处角色违例 + 4 处旧线程名）。
绿证据：`ws4-fixture-api-green-20261118.log`（2/2）。

## 5. 验收证据（真实 Chromium + verification-harness wasm 制品）

入口与命令（制品：`.tmp/ws4-harness/pkg`，dev profile，`--features verification-harness`）：

```sh
WASM_PKG=<abs pkg> node scripts/run-long-validation.mjs 300000 -- \
  node agents/wasm-tombstone-followup/browser-fixture/run.mjs --deferred-contract
WASM_PKG=<abs pkg> node scripts/run-long-validation.mjs 300000 -- \
  node agents/wasm-tombstone-followup/browser-fixture/run.mjs --deferred-lifecycle-contract
```

- `--deferred-contract`：**exit 0**。`disposition ["queued","queued"]`、
  `completedOnReturn [0,0]`、`completedAtBoundary [1,1]`；真实 childSpawn
  （`runtimeName: libos-deferred-drop`，workerId 1/slot 0/gen 0）→ 同槽世代 childExit
  → childrenDrained（0/0/0）→ verification-result；顺序 spawn < exit < outcome 成立。
  日志：`ws4-deferred-contract-green-20261118.log`。
- `--deferred-lifecycle-contract`：**exit 0**，四场景全绿：
  - `saturation`：实测容量 64，64 项全部 `queued`，第 65 项由调用线程 `full-inline`
    恰好一次，关闭后 64 项均由真实消费者 FIFO 恰好释放一次；
  - `close`：`drained-and-joined`，重复 start/close 分别 `already-started` /
    `already-closed`，close 后提交 `rejected` 且原值未释放，顺序
    close-entered → gate-released → consumer-completed → close-returned；
  - `arm-consumer-panic`：真实 `LIBOS_RECLAIMER_PANIC_PROBE` panic 进入 tombstone
    （`state:live, kind:panic, phase:0`），宿主报 `WASM_WORKER_DEATH` + release unknown；
  - `spawn-failure`：`LIBOS_RECLAIMER_SPAWN_DENIED_PROBE` → `start spawn-failed`，
    后续提交 `rejected`，close `not-started`，无残留 Worker/manifest/待回收槽。
  日志：`ws4-deferred-lifecycle-green-20261118.log`。

## 6. 与 Native 侧的口径关系

Native 侧既有证据（未重跑，Rust 零改动）：`packages/libos/tests/deferred_reclamation_contract.rs`
3 用例（feature `verification-harness` 门控）。本次证明的是**同一契约在 WASM 侧
经真实 Worker supervisor 也成立**，即"语义一致"在 deferred reclamation 这一条上
两端都有实证。未覆盖：join-lifecycle 三场景（README 已登记"只写代码尚未运行"）、
整批 `batch.sh`（含 child-death/primary/owner/full-host 等场景）。

## 7. 复跑方式

```sh
# 1) 受控 sysroot（一次性，约 16s）
node --input-type=module -e 'import { preparePinnedSysroot } from "./scripts/wasm-panic/prepare-sysroot.mjs";
  await preparePinnedSysroot(process.argv[1], process.argv[2]);' \
  "$(rustup which --toolchain nightly-2026-09-05 rustc)" "$WASM_PANIC_SYSROOT"
# 2) 构建 + 跑合同（本任务脚本，只跑 deferred 两个入口）
WASM_PANIC_SYSROOT=<abs> CARGO_TARGET_DIR=<abs> WASM_PKG=<abs> CARGO_BUILD_JOBS=16 \
  sh agents/libos-generic-refactor-20261118/ws4-browser-contract.sh
```

`ws4-browser-contract.sh` 与 `batch.sh` 同链（同样的 wrapper/sysroot/manifest 前后哈希
约定简化为仅 deferred 入口），差别是只跑 `--deferred-contract`。
`ws4-debug-drop.mjs` 是诊断夹具，用于打印被 AggregateError 吞掉的原始错误。

## 8. 偏差与未解决项

- 本次用的是 **dev profile** wasm 制品（为在 5 分钟硬上限内完成构建）；合同是语义合同，
  不依赖优化等级，但**未经 release 制品复跑**。
- 整批 `batch.sh`（非 deferred 场景）未跑；`full-host.mjs` 未跑。
- 全量 web 套件仍未在低负载下重跑（机器被其他会话占满）。
- 独立复核门禁未闭合。
