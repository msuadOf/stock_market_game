# guard_fix3 只读核查记录（2026-11-18）

> 代理：`/root/guard_fix3`。启动后未收到任务书，已两次向 `/root` 上报并请求裁定，
> 至今（约 25 分钟）未收到回复。本代理**未创建或修改任何被测产物**，
> 只执行只读/验证命令。原始输出：`guard-fix3-verify-20261118.log`。
>
> 未动手改 `packages/libos/tests/terminology_guard.rs` 的原因：`/root/libos_guard_fix2/ws1_review_v2`
> 与 `/root/ws1_independent_review2` 两个独立复核代理当时仍在运行，并发改写会让它们的复核对象失效。

## 1. 结论摘要

WS1 的术语守卫**本身是真绿的（4/4，独立复现）**，但围绕它有 3 项实证问题：
一项是验收命令选不中用例、一项是守卫自身死代码、一项是 WS1 汇报失实且守卫覆盖面
窄于计划自定口径。

## 2. 逐项证据

### F1 验收命令 `cargo test -p libos terminology_guard` 选不中守卫的 4 个用例

- 实测输出：`Running tests/terminology_guard.rs ... running 0 tests ... 4 filtered out`。
- 原因：过滤词 `terminology_guard` 匹配的是**测试二进制名**，而 4 个用例名是中文
  （`旧宿主角色名零出现` / `新名已就位且非空壳` / `时钟环境模块已按新名落盘` /
  `登记残留仍在原处未被误改`），一个都不匹配该过滤词。
- 正确 selector：`cargo test -p libos --test terminology_guard` →
  `running 4 tests ... test result: ok. 4 passed; 0 failed`。
- 影响：ws1-plan.md「验收命令」#1/#2 与 ws1-green.log 记录的形式**无法证明守卫跑过**；
  「守卫 4/4 绿」这一结论本身成立，但证据链断在这一步。
- 建议：把 `--test terminology_guard` 显式写入验收命令表（属 L0 文档职责）。

### F2 `REGISTERED_RESIDUE` 是死代码，残留登记机制名不副实

- `packages/libos/tests/terminology_guard.rs:41` 声明
  `const REGISTERED_RESIDUE: &[&str] = &["ENGINE_SPIN_DISABLE", "ENGINE_SPIN_US", "ENGINE_ID"];`
- 实测 `cargo test -p libos --test terminology_guard` 报
  `warning: constant REGISTERED_RESIDUE is never used`（dead_code）。
- `登记残留仍在原处未被误改` 用例把三个名字**硬编码在断言体里**，没有遍历该常量。
- 与该文件自己的注释承诺相反——注释写「守卫显式登记，迫使后续改名必须 consciously
  更新本清单」，实际存在两份清单（常量 + 硬编码），改一处漏一处不会报错。
- 这是 WS1 **新引入**的 warning。ws1-impl-record 的「警告集与基线逐条相同……零新增」
  只针对 `cargo build --target wasm32-unknown-unknown`（不编译 `tests/`），未覆盖 test
  target，故该 warning 未被登记。

### F3 `engine-clock-env` 的仓库级零命中不成立；守卫覆盖面窄于计划自定口径

- ws1-impl-record §2 第 13 项自称「全仓库旧名 grep 清零｜零命中（守卫自身与 `agents/`
  历史台账除外）」。
- 实测：`engine-clock-env` 在守卫文件之外有约 20 处命中：
  - `apps/web/config/diagnostics-glue.ts:6`（`ENGINE_ENV_BROWSER_URL`）
  - `apps/web/src/host/diagnostics-glue-plugin.test.ts:59,60`
  - `apps/web/src/host/{facade-child-worker,wasm-worker,wasm-ingress-worker,
    wasm-checkpoint-worker,wasm-publisher-worker}.ts` 及 `engine-clock-env.test.ts`
  - 5 个测试文件：`facade-thread-env.test.ts`、`wasm-ingress-worker-shutdown.test.ts`、
    `wasm-ingress-worker.test.ts`、`wasm-worker-ingress-bridge.test.ts`、
    `wasm-worker-ownership.test.ts`
  - `apps/web/vite.config.ts:12`（注释）、`scripts/libos-browser-boundary.test.mjs:69,71,76`
- 但这批残留**是有意保留的**：ws1-plan 明写宿主侧 `apps/web/src/host/engine-clock-env.ts`
  「文件名不变」；实测该文件内容即
  `export * from "../../../../packages/libos/browser/host-clock-env.ts";` 的再导出 shim；
  vite alias 配置按计划「不动」。
- 因此**不是命名缺陷，而是两处真问题**：
  1. ws1-plan 自定的「完整性自检：全仓库（排除 `agents/`、`docs/`、`target/`、
     `node_modules/`）grep 上表全部旧名必须零命中」与「宿主文件名不变」
     **自相矛盾、永不可满足**；
  2. 守卫 `scan_all()` 只遍历 `CARGO_MANIFEST_DIR/{src,browser,examples}`，即**仅
     packages/libos**；而计划明令「只 grep `packages/libos` 是 v1 的假绿口径，禁止」。
     守卫因此给出仓库级已清零的假象。
- 其余 6 个旧名（`engine_clock_now` / `seam_engine_fail_seen` / `engine_cancel` /
  `engine-deferred-drop` / `engine::clock` / `engineClockDegradation`）实测确实仓库级
  清零（仅守卫自身命中）。
- `host_clock_now` 覆盖面实测符合计划要求：libos 两端 + 消费方共 14 文件。

## 3. 顺带核实的 R3 既有失败（`tsc -b` apps/web 实测复现）

| # | 位置 | 错误 | 性质 |
|---|------|------|------|
| 1 | `apps/web/src/host/remote-restore.ts(3,15)` | TS1294 `erasableSyntaxOnly` | `constructor(readonly outcome: ..., message, options)` 的 parameter property；真实代码缺陷 |
| 2 | `apps/web/src/host/tauri-host.ts(815,19)` | TS2349 `Type 'never' has no call signatures` | 第 810 行已断言 `eventUnlisten`/`failureUnlisten` 均 null 否则 throw，第 814-815 行却仍 `for (const release of [eventUnlisten, failureUnlisten]) { release?.() }`，cleanup 实际永不执行——逻辑死代码，非单纯类型噪音 |

两处本批均未触碰，pristine HEAD 复现，不计入 LibOS 重构。

## 4. 建议派发（等 L0 裁定；未擅自动手）

- **P1 守卫修复**（最贴合 guard_fix3 名义，纯守卫 + 注释，零行为变更）：
  让 `REGISTERED_RESIDUE` 成为唯一残留清单（用例遍历它，消除 dead_code）；把「守卫仅覆盖
  packages/libos」的范围限制显式写进守卫文档注释；把宿主侧 `engine-clock-env.ts` shim
  显式登记为 WS1b 残留（与 `ENGINE_ID` 同机制），使范围边界可见而非静默。
- **P2 真代码缺陷**：修 `remote-restore.ts:3` parameter property（改写为显式字段赋值，
  保持 `RemoteRestoreFailure.outcome` 公开契约不变）。
- **P3 真代码缺陷**：修 `tauri-host.ts:814-815` 的 never 调用——需先判定这段 cleanup 的
  预期语义（改为 bind 前保存旧 listener，还是整段删除），涉及宿主生命周期语义，
  不应由实施层单方面决定。
- **P4 文档订正（L0 职责）**：修正 ws1-plan 完整性自检的自相矛盾、ws1-impl-record §2
  第 13 项的失实陈述，并把 `--test terminology_guard` 补进验收命令表。

## 5. 大 A 语义影响

**零。** 本记录为只读核查产物，未改动任何 engine / web / server / desktop 代码、测试、
存档或 API 契约。F1/F2/F3 指向的问题全部集中在 `packages/libos/tests/terminology_guard.rs`
这一**测试守卫文件**与 WS1 的汇报文档上，不触及交易、撮合、结算、存档语义。
