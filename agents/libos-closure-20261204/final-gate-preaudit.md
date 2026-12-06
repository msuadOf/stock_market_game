# LIBOS 最终文档与全量门禁预审

- 日期：2026-12-06（执行跨日完成，日志时间见各文件）
- 角色：未实施本次改动的只读预审 subagent
- 工作树：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-final-gate-audit-20261206`
- 分支：`audit/libos-final-gate-20261206`
- 基准：`dev` / `82c49e10`；预审 HEAD 与 merge-base 均为 `82c49e10`，`git diff dev...HEAD` 为空
- 结论：**BLOCKED / 不可收口**。性能 Action 已运行但 30% 未通过，5% 为 `not-asserted`，WS2 combo/reuse 尚无最终通过证据；本地全量门禁仍有多项真实失败。
- 只读边界：未修改 tracked 代码或文档，未执行 Git 变更。测试产生的 `apps/web/src/types/generated/*.ts` 副作用已按 HEAD 原文恢复；最终 `git status --short --branch` 仅显示分支名，`git diff --check` 通过。
- 日志根目录：`$AUDIT/.tmp/final-gate-preaudit/`，其中 `AUDIT` 为上述工作树路径。

## 1. 文档必须修

### D1. `docs/work-status.md` 完全没有当前 LibOS 收尾状态

- 现状：`docs/work-status.md:1-4` 仍以“核对日期：2026-10-01”开头，全文没有 2026-12-06 性能 Action、5% boundary、WS2 combo/reuse 或当前 engine runtime 失败台账。
- 必须补充一节“2026-12-06 LIBOS 最终门禁预审”，至少登记：
  - Action `47638427299` 已运行，`comparison.json` 的 `pass=false`；
  - 30% 四项中 `throughputLossPct=39.8814%`、`p50RisePct=141.3183%`、`cpuPerTickRisePct=1606.2500%` 失败，`p95RisePct=-23.4987%` 通过；
  - Native/Browser boundary 均为 `budgetEvaluation.verdict=not-asserted`；
  - WS2 combo/reuse 尚未最终通过；
  - 当前 engine lib 的 5 个已知 runtime 失败，以及本次额外观察到的 1 个 `deferred_drop` 并发可疑失败；
  - 本预审的门禁结果与日志路径。
- 证据：`agents/libos-closure-20261204/perf-action-47638427299/summary.md:31-48`、`verification.json:170-213`、`boundary-native.json:1218-1220`、`boundary-browser.json:652-654`。

### D2. `docs/testing.md` 的 LibOS 证据边界未更新为“已运行但未通过”

- 现状：`docs/testing.md:287-293` 只说明性能采集/比较方法和“脚本单测通过不代表已有配对实测”，没有记录已经存在的 Action 实测失败，也没有记录当前完整回归为红。
- 必须修：在 §9 增加当前证据状态，明确 30% 未通过、5% `not-asserted`、WS2 combo/reuse 未最终通过，并链接 `perf-action-47638427299/summary.md` 与当前门禁台账。不得把“已有报告”写成“报告缺失”，也不得把脚本单测通过写成性能达标。
- 同时更新完整回归现状：`scripts/run-full-regression.mjs all` 已实际运行，但被已知 runtime case 阻断；`types:check`、lint、scripts、E2E 仍为红。

### D3. `docs/open-questions.md` 的收尾条件已过期

- 现状：`docs/open-questions.md:9-11` 仍写“验证收尾仍须补齐……性能报告及宿主最终门禁”，容易理解成性能报告尚未产生。
- 必须修：改为“性能报告已产生但 30% 未通过；5% 因无批准预算文件为 `not-asserted`；WS2 combo/reuse 与最终宿主门禁仍待通过”。保留历史证据缺口不得补写的要求。

### D4. `docs/roadmap.md` 未标明 LibOS 基础设施尚未完成最终门禁

- 现状：`docs/roadmap.md:1-18` 只有 Stage 1/2/3 高层状态，没有 LibOS 执行设施当前未收口的提示。
- 必须修：在 Stage 状态附近增加一句当前边界：LibOS 已进入最终门禁预审，但性能 30% 未通过、5% 未断言、WS2 combo/reuse 未最终通过，不能把 Stage 进度等同于发布验收；链接 `work-status.md`。

### D5. `packages/libos/README.md` 缺少当前验证边界入口

- 现状：`packages/libos/README.md:10-21` 的平台矩阵和 `:88-110` 的设计约束/相关文档描述了 API 与边界，没有虚假宣称性能或全量验收通过；但读者无法从包入口知道当前仓库验收仍未收口。
- 必须修：增加简短“验证边界”链接，指向 `docs/testing.md` §9 与当前工作台账；不要把项目内部阶段名或业务语义塞进 LibOS 公共 API 文档。ADR-0044 的 `draft` 状态（`docs/decisions/0044-wasm-panic-tombstone.md:3`）和 ADR-0046 的“实现及三端实跑证据分别核验”表述（`docs/decisions/0046-shared-session-authority.md:3,89-99`）是诚实的，不需要把瞬时门禁结果写进 ADR 决策正文。

### D6. `docs/trading-rules.md` 的简化/不支持登记核对通过

- 该文档已明确登记主要边界，未发现本次 LibOS 文档预审需要改写交易语义：
  - runtime 展示涨跌幅回退近似：`:82-87`；
  - 本 tick 撤单资源下一 tick 才可复用：`:106-107`；
  - 集合竞价虚拟参考价/虚拟匹配量未实现：`:123-125`；
  - 深市竞价参照仍统一用昨收的简化：`:127-129`；
  - 市价保护带与沪深市价类型未细分：`:141-145`；
  - 回购法定期限候选自动核验限制：`:250-252`；
  - native 未知/已结束订单回执简化：`:373-376`；
  - rich Drain 的 TTL/CancelAll/竞价自成交诊断不支持：`:445-446`；
  - 新股无涨跌幅、科创板/北交所、停复牌、退市整理、盘中临停、大宗交易、融资融券等尚未模拟：`:484-500`。
- ADR-0044 与 ADR-0046 未发现大 A 语义漂移；它们明确不改变撮合、资金、股份、T+1、税费或存档语义。

## 2. 门禁阻断

### 2.1 门禁清单

以下退出码均为 supervisor/命令原始退出码；日志均位于 `$AUDIT/.tmp/final-gate-preaudit/`。

| 门禁 | 实际命令 | 退出码 | 结果 | 日志 |
|---|---|---:|---|---|
| 依赖前置 | `NODE_BIN=/tmp/node-v24.18.0-linux-x64/bin node scripts/run-long-validation.mjs 300000 -- env NODE_BIN=/tmp/node-v24.18.0-linux-x64/bin bash scripts/corepack-pnpm.sh install --frozen-lockfile` | 0 | pnpm 11.19.0，99 packages | `00-pnpm-install.log` |
| Rust workspace（首次） | `CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- cargo test --locked --workspace -- --test-threads=16` | 1 | Desktop 测试目标因 `apps/web/dist` 不存在编译失败，未进入测试 | `01a-rust-workspace-pre-build.log` |
| 根 `pnpm build`（非规范前置尝试） | `PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH ... bash scripts/corepack-pnpm.sh build` | 1 | 缺少 `apps/web/wasm-pkg`，Vite 无法解析 4 个 Worker import | `02a-root-pnpm-build.log` |
| 生产构建（规范入口） | `PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- node scripts/frontend-build.mjs --jobs 32 --package-manager corepack` | 0 | WASM、TypeScript、Vite、release WASM 校验通过 | `02-production-build.log` |
| Rust workspace（构建后重跑） | `CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- cargo test --locked --workspace -- --test-threads=16` | 1 | 300000ms 截止，测试尚未完成；supervisor 报告进程树终止未确认 | `01-rust-workspace.log` |
| 前端测试（最终） | `PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH node scripts/run-long-validation.mjs 300000 -- env PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH bash scripts/corepack-pnpm.sh --filter web test` | 0 | 汇总 2298 tests / 2298 pass / 0 fail | `03-frontend-tests.log` |
| 类型检查（冷） | `... bash scripts/corepack-pnpm.sh types:check` | 1 | 300000ms 编译截止，未到绑定校验 | `06a-types-check-cold.log` |
| 类型检查（热） | `PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- env PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH CARGO_BUILD_JOBS=32 bash scripts/corepack-pnpm.sh types:check` | 1 | 6 个 tracked 生成绑定 stale/untracked | `06-types-check.log` |
| lint 聚合 | `... bash scripts/corepack-pnpm.sh lint` | 1 | `cargo fmt --all --check` 失败，后续 Clippy/Web lint 未执行 | `07-lint.log` |
| Web lint | `node scripts/run-with-deadline.mjs 10000 -- env PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH bash scripts/corepack-pnpm.sh --filter web lint` | 1 | 2 条 warning 被 `--deny-warnings` 升级为失败 | `07a-web-lint.log` |
| Clippy | `CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- cargo clippy --locked --workspace --all-targets -- -D warnings` | 1 | LibOS/engine 多项 lint 错误 | `07b-clippy.log` |
| Playwright 安装 | `... bash scripts/corepack-pnpm.sh --filter web exec playwright install chromium` | 0 | Chromium v1243 安装完成 | `08-playwright-install.log` |
| 浏览器 E2E | `PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH node scripts/run-long-validation.mjs 300000 -- env PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH bash scripts/corepack-pnpm.sh test:e2e` | 1 | 58 passed / 15 failed | `09-browser-e2e.log` |
| scripts 测试 | `PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH node scripts/run-long-validation.mjs 300000 -- env PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH bash scripts/corepack-pnpm.sh test:scripts` | 1 | `frontend-build.test.mjs` 3 fail；3 个 sibling 被取消 | `04-scripts-tests.log` |
| scripts 聚焦复跑 | `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 --test-isolation=none scripts/frontend-build.test.mjs` | 1 | 8 pass / 3 fail，稳定复现 | `04a-frontend-build-test.log` |
| actionlint 全 workflow | `node scripts/run-with-deadline.mjs 10000 -- /tmp/actionlint-v1.7.7.Khozw3/actionlint -config-file .../ws3c/actionlint.yaml .github/workflows/*.yml` | 1 | 7 条诊断：5 个 `queue: max`、1 个 alias/steps、1 个 SC2086 | `05-actionlint.log` |
| actionlint 性能 workflow | 同命令，仅 `.github/workflows/libos-performance.yml` | 0 | 0 诊断 | `05a-actionlint-performance.log` |
| engine lib | `CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- cargo test --locked -p engine --lib -- --test-threads=16` | 1 | 3527 passed / 6 failed / 14 ignored | `10-engine-lib.log` |
| `deferred_drop` 单项复跑 | `node scripts/run-with-deadline.mjs 10000 -- cargo test --locked -p engine --lib session::deferred_drop::tests::disconnected_backend_releases_once_and_reports_unexpected_disconnected -- --exact --test-threads=1` | 0 | 1/1 通过 | `10a-engine-deferred-drop-rerun.log` |
| 规范完整回归 | `PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- env PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH CARGO_BUILD_JOBS=32 node scripts/run-full-regression.mjs all --target-dir "$PWD/target"` | 1 | 已知 runtime case 失败后取消在途 lanes | `11-full-regression.log` |
| 独立复核 | 本预审为未实施者只读审查；最终修复后仍需新的完整 diff 独立复核 | 未完成 | 不能关闭独立复核门 | 本报告 |

### 2.2 性能 Action 与 WS2 外部门禁

- Action `47638427299` 最终状态 `completed/failure`，失败步骤为 `Judge product end-to-end budget`，bounded command exit 1。
- 30% 判定 `pass=false`：吞吐损失 `39.8814%`、p50 上升 `141.3183%`、CPU/tick 上升 `1606.2500%`；仅 p95 `-23.4987%` 通过。
- Native/Browser boundary 均已采集，但 `budgetEvaluation.verdict=not-asserted`；仓库没有经批准的 `libos-boundary-budget-v1`，不能宣称 5% 达标。
- WS2 combo/reuse：`ws2-combo-reuse-final-brief.md:7-20` 明确唯一未通过项为 combo/reuse；`ws2-final-acceptance-retry/result.json:2-24` 显示正式构建仍在 300000ms 截止，未发布 receipt，combo/reuse 未完成。当前没有满足“exit 0 + `frontend_dist_reuse=true` + 无 `FRONTEND_DIST_GATE_RED`”的最终证据。

### 2.3 类型检查阻断

`types:generate` 实际重生成后，`scripts/check-generated-types.mjs` 报：

```text
Rust → TypeScript bindings are stale or untracked:
M apps/web/src/types/generated/MarketSnap.ts
M apps/web/src/types/generated/RepurchasePurpose.ts
M apps/web/src/types/generated/RetainedDaySnapshot.ts
M apps/web/src/types/generated/RetainedMinuteSession.ts
M apps/web/src/types/generated/SaveSlot.ts
M apps/web/src/types/generated/SharedRetainedDay.ts
```

这是实际契约漂移，不能靠恢复工作树掩盖；修复后必须重新生成并提交一致绑定，再运行 `types:check`。

### 2.4 lint 阻断

- `cargo fmt --all --check`：大量格式差异，涉及 `packages/engine/examples/*`、`packages/engine/src/runtime/*`、`packages/engine/src/session/*`、`packages/libos/src/**`、`packages/libos/tests/*`。
- Web lint：
  - `apps/web/src/host/wasm-checkpoint-worker.ts:108` `no-unsafe-finally`；
  - `apps/web/src/app/usePausePreferences.ts:66` `react-hooks/exhaustive-deps`。
- Clippy（`-D warnings`）至少包括：
  - `packages/libos/src/pal/contracts.rs:153` `manual_is_multiple_of`；
  - `packages/libos/src/thread_facade.rs:516` `items_after_test_module`；
  - `packages/libos/tests/generic_library_quality.rs:5,72` unused import / non-snake-case；
  - `packages/libos/tests/support/construction_cleanup.rs:73` `cloned_ref_to_slice_refs`；
  - `packages/libos/src/wasm_tombstone.rs:52` `large_enum_variant`；
  - `packages/libos/src/wasm_tombstone_tests.rs:65` `drop_non_drop`；
  - `packages/engine/src/session/runner.rs:230,281` `result_large_err`；
  - `packages/engine/src/session/pipeline/npc_decisions.rs:678` `items_after_test_module`；
  - `packages/engine/src/session/runner/tests.rs:106` `assign_op_pattern`。

### 2.5 scripts 测试阻断

`scripts/frontend-build.test.mjs` 的 3 个用例稳定失败，均在新 `wasm-pack` 版本门处提前报错：

```text
Error: wasm-pack requires the exact wasm-bindgen CLI and crate version 0.2.122
    at executeWasmPackBuild (scripts/wasm-pack-build.mjs:52:11)
```

失败用例：

- `scripts/frontend-build.test.mjs:74` `WASM copy replaces stale generated files only after source checks succeed`；
- `scripts/frontend-build.test.mjs:158` `WASM copy refuses a symlink destination without changing the referenced files`；
- `scripts/frontend-build.test.mjs:189` `frontend 构建在 LICENSE 变更后阻断后续复制`。

根因方向：测试 fixture 的 `Cargo.toml`/`Cargo.lock` 未满足 `scripts/wasm-pack-build.mjs:45-52` 新加的精确 `wasm-bindgen = "=0.2.122"` 合同，导致测试尚未进入其真正要验证的 copy/symlink/LICENSE 分支。应修 fixture 或测试接缝，不得弱化三项断言。

### 2.6 浏览器 E2E 阻断

总计 73 个用例：58 passed / 15 failed。15 个失败均保留 trace 与 `error-context.md`，目录为 `apps/web/test-results/`。

- 11 个 `invalid save: fault[1294] []`：
  - `quick-load-barrier.spec.ts:58,71`；
  - `quick-trading.spec.ts:64,77`；
  - `trading-workflows.spec.ts:63,77,93,115,177,223`。
  - `1294` 对应 `packages/engine/src/session/runner/manual.rs:24-29` 的 `BarrierPending`，不是网络超时。
- 3 个布局坐标越界：
  - `desktop-workspace.spec.ts:36`：expected `<=378`，received `406`；
  - `desktop-workspace.spec.ts:477`：expected `<=401`，received `407`；
  - `kline-coordinates.spec.ts:53`：expected `<=390.1`，received `427`。
- 1 个新游戏状态 5 秒不可见：
  - `company-information.spec.ts:183`，等待“已按 2031-01-01 创建新模拟会话”，页面仍显示“正在建立市场会话”。

### 2.7 actionlint 阻断与工具边界

- 全 workflow 检查失败：
  - `build-web.yml:35`、`ci.yml:33`、`distributions.yml:128`、`release.yml:13,86`：actionlint 1.7.7 不识别官方 `concurrency.queue: max`；
  - `ci.yml:138`：既有 `SC2086`，`$GITHUB_OUTPUT` 未加引号；
  - `distributions.yml:265,276`：旧 actionlint 对 anchor 复用 `steps: *native-steps` 的解析诊断。
- 仅本次性能 workflow `.github/workflows/libos-performance.yml` 使用既有 self-hosted label 配置检查通过，exit 0、0 诊断。
- 全仓 actionlint 红门是否豁免必须显式决定；不能因为目标 workflow 通过就称全仓 actionlint 全绿。

## 3. 已知非阻断失败

### 3.1 5 个已知 engine runtime 失败（相对本次 LibOS diff 非阻断，但完整门禁仍红）

以下 5 项在 `perf-manual-tick-no-clone/review.md:61-63,120-135` 已登记为基线既有失败，本次全部复现：

```text
runtime::calendar_drain_tests::reopen_partial_desk_start_preserves_prior_day_end_and_joins_without_replaying_drain
runtime::day_end_public_views_tests::partial_desk_start_failure_closes_day_end_abort_and_stops_world
runtime::day_end_public_views_tests::partial_group_start_failure_closes_day_end_abort_and_stops_world
runtime::day_end_public_views_tests::partial_start_cleanup_joins_workers_before_resuming_the_original_panic
runtime::day_end_public_views_tests::partial_start_cleanup_reports_unknown_messages_after_joining_every_worker
```

断言位置：`packages/engine/src/runtime/world.rs:1580`（测试股票索引合法）与 `:1592`（测试组索引合法）。规范完整回归也是被其中 `reopen_partial_desk_start...` 阻断。

“非阻断”仅指已有证据表明它们不是本次性能改动引入；按 `docs/testing.md:249-253` 的“CI 必须全绿”要求，最终收口仍应修复，或由用户明确记录基线豁免，不能宣称全量测试通过。

### 3.2 新增并发/时序可疑失败

- `session::deferred_drop::tests::disconnected_backend_releases_once_and_reports_unexpected_disconnected` 在 engine lib 全量运行时失败：`packages/engine/src/session/deferred_drop.rs:585`，`left=11026, right=11025`。
- 同一预构建测试二进制单项精确复跑 1/1 通过（0.00s）。
- 判定：不能静默忽略，需并行复跑/检查计时假设；当前证据不足以归入已知 5 项，也不足以证明稳定回归。

### 3.3 已解决的环境前置问题（不计当前阻断）

- PATH 初始为 Node 26.13.1；已在 `/tmp` 固定 Node 24.18.0，Corepack pnpm 11.19.0。
- 新 worktree 无 Node 依赖；锁文件安装完成。
- 首次 Rust workspace 缺 `apps/web/dist`；规范生产构建后已生成。
- 根 `pnpm build` 缺 WASM 包；规范 `frontend-build.mjs` 已生成并通过。
- Playwright Chromium 缺失；安装后前端测试 2298/2298 通过。

## 4. 建议收口顺序

1. **先修文档真实性**：按 D1–D5 登记性能 Action 失败、5% `not-asserted`、WS2 combo/reuse 未通过、已知 runtime 失败；保持 ADR-0044 为 draft，不把任务状态写进决策正文。
2. **修类型契约**：重新生成并提交 6 个 stale TS 绑定，`types:check` 必须 exit 0。
3. **修静态门禁**：格式、Web lint 两条 warning、Clippy 全部错误；不得用 allow/默认值掩盖真实问题。
4. **修 scripts fixture**：让 3 个 frontend-build 用例进入原断言路径，保留 copy/symlink/LICENSE 强断言；重跑 scripts 全套。
5. **修 E2E**：先处理 11 个 `BarrierPending`，再处理 3 个布局越界与 1 个新游戏状态超时；重跑完整 E2E。
6. **处理 engine 基线红门**：修复 5 个已知 runtime 失败，或取得用户明确基线豁免；并行复跑 `deferred_drop` 可疑失败，不能把一次单项通过当作全量稳定。
7. **重跑规范完整回归**：`run-full-regression.mjs all` 必须在 300000ms 共享 supervisor 下 exit 0；Rust workspace 的 300 秒超时不能伪装成通过。
8. **完成 WS2 combo/reuse 最终验收**：按 brief 使用 jobs=32、300000ms supervisor，保存 exit 0、`frontend_dist_reuse=true`、无 `FRONTEND_DIST_GATE_RED`、glue 匹配和无残留进程证据。
9. **性能收口决策**：若 30% 是硬门禁，先优化并重跑 Actions；5% 必须先有经批准的 `libos-boundary-budget-v1`，否则继续如实标记 `not-asserted`。
10. **最终独立复核**：修复完成后由未实施改动的 subagent 审查完整 diff、A 股语义、必要性与边界测试；本预审不替代该最终复核。
