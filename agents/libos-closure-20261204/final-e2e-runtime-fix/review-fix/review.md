# E2E/runtime 复核修复独立复审

- 日期：2026-12-06
- 角色：独立 reviewer；未参与 `bd6dff2..bffd9a4a` 的实施。
- 工作树：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-final-triage-20261206`
- 基准：`bd6dff287bf2a3a21a73e87884a66a8f13917b4f`
- 提交：`bffd9a4ae0f5af95e19dcc23fc32670a66dd615d`
- 范围：完整 diff，5 个文件，24 insertions / 18 deletions。

## 结论

**M1、M2、S1 均已修复；本 diff 未发现交易、资金、股份、T+1、税费或存档格式语义变化。但当前不可合并：用户要求的完整 Web 单测和 engine lib 全量均未获得全绿结果。** 完整 73 条 E2E、quick-load 2 条、新游戏 E2E 83 条相关 Web 单测和 `git diff --check` 均通过。

## 必须修

### V1：完整 Web 单测存在 2 个确定性失败，当前无法宣称 Web 单测全绿

- 命令：`node scripts/run-long-validation.mjs 300000 -- pnpm --filter web test`
- 结果：退出码 1。`app-memory-terminal-gate.test.ts` 为 4 passed / 2 failed；测试 runner 随后中止同 shard 的其他文件。
- 失败用例：
  - `apps/web/src/app/app-memory-terminal-gate.test.ts:72`：`其他结构化或字符串错误保留既有明确恢复入口`
  - `apps/web/src/app/app-memory-terminal-gate.test.ts:81`：`共享市场的启动失败也不会显示本地存档恢复入口`
- 原始错误均为 `ReferenceError: snapshotTick is not defined`，位置在测试内 `renderError()` 动态执行的 AppShell AST（`app-memory-terminal-gate.test.ts:41`）。
- 该测试文件和 `App.tsx` 在 `bd6dff2..bffd9a4a` 中均未修改；单独重跑仍为 4 passed / 2 failed。因此这是基准已有的确定性红灯，但不是本 diff 引入。合并门禁仍需修复该测试环境，或由负责人明确记录并接受基线豁免。

### V2：engine lib 全量连续两次失败，且失败项随运行变化

- 命令：`node scripts/run-long-validation.mjs 300000 -- cargo test -p engine --lib`
- 第一次：**3531 passed / 2 failed / 14 ignored**，112.33s，退出码 101。
  - `runtime::day_end_public_views_tests::partial_desk_start_failure_closes_day_end_abort_and_stops_world`：期望 241，实际 240。
  - `runtime::candle_retirement_tests::candle_install_matches_desk_authority`：active OHLCV 成交量期望 200，实际 0。
- 第二次：**3529 passed / 4 failed / 14 ignored**，99.16s，退出码 101。
  - `runtime::candle_retirement_tests::candle_install_matches_desk_authority`
  - `runtime::candle_retirement_tests::candle_knob1_tamper_proves_publication_source`
  - `runtime::day_end_public_views_tests::partial_start_cleanup_joins_workers_before_resuming_the_original_panic`
  - `runtime::desk_semantics_tests::r09_partial_fill_cancel_releases_remainder_only`
- 上述 5 个不同失败用例随后逐一 `--exact` 重跑，均为 1 passed / 0 failed。失败项变化表明是全量并行下的测试隔离/时序不稳定，而非本 diff 触及的 engine 生产逻辑；本 diff 也没有修改 `packages/engine`。
- 合并门禁仍需稳定这些测试，或由负责人明确记录并接受该并行全量基线不稳定，不能把单项重跑通过冒充全量通过。

## 建议修

### S1：更新最终验证记录，补齐完整 Web 单测和 engine lib 全量结果

- `agents/libos-closure-20261204/final-e2e-runtime-fix/review-fix/validation.md` 当前记录聚焦 Web 单测 83/83、quick-load 2/2 和完整 E2E 73/73，但没有记录完整 Web 单测红灯及 engine lib 全量的两次并行失败。
- 建议在 V1/V2 解决或正式豁免后更新该记录，区分“聚焦通过”“全量失败”“单项重跑通过”，避免后续误读为所有门禁已通过。

### S2：精确命名 quick-load 故障阶段

- 当前实现已经先完成真实 `gzipSaveCodec.encode()`（内部执行 `CompressionStream`），再在 codec 返回前注入失败；测试也显式断言 `stage === "compressed"`。
- 建议把用例名改为“压缩完成后的写入失败”或同等表述，使读者不会误以为失败由 `CompressionStream` 本身或 IndexedDB `repo.write()` 抛出。现有实现已满足 M2 的路径要求，此项仅为命名精度建议。

## 可接受

1. **M1 已修复。** `apps/web/e2e/company-information.spec.ts:214-222` 不再比较跨 WorkerHost 的 generation；改为等待“已按 2031-01-01 创建新模拟会话”成功通知、等待 ready，并用新日期及 `季度报告 · 2029-03-31` 验证新 baseline。新游戏聚焦 E2E 1/1 通过。
2. **M2 已修复。** `apps/web/src/host/wasm-checkpoint-worker.ts:91-98` 的 E2E codec 先调用真实 `gzipSaveCodec.encode()`，完成 `CompressionStream` 压缩后再进入闸门；`apps/web/e2e/quick-load-barrier.spec.ts:38-40,59-65` 显式断言 `compressed` 阶段并验证错误包装、当前局保留和上一快速槽不变。quick-load 2/2 通过。
3. **S1 已修复。** `apps/web/src/app/useSessionHostLifecycle.ts:383-388` 先 `setReady(true)`，后发布 `pendingSessionNotice`；`apps/web/src/app/session-host-lifecycle.test.ts:77-85` 已同步断言该顺序。相关 83 条 Web 单测全部通过。
4. **改动范围最小。** 完整 diff 仅 5 个文件，全部对应 M1/M2/S1；E2E 写入闸门仍只在 `import.meta.env.MODE === "e2e"` 创建，生产 codec 仍直接使用 `gzipSaveCodec`。
5. **未发现大 A 语义漂移。** 本批没有修改交易规则、资金、股份、T+1、税费、公司报告或存档 schema 的生产逻辑。

## 验证与原始结果

### 静态检查

- `git diff --check bd6dff287bf2a3a21a73e87884a66a8f13917b4f..bffd9a4ae0f5af95e19dcc23fc32670a66dd615d`：退出码 0，无输出。
- `git diff --check`：退出码 0，无输出。
- `git diff --cached --check`：退出码 0，无输出。
- 未执行 commit、push、merge、stash、reset、checkout 或 restore。

### Web 单测

- 聚焦命令：`node ../../scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 --test-isolation=none src/app/session-host-lifecycle.test.ts src/app/save-commands.test.ts src/save/save-repository.test.ts src/save/worker-checkpoint-repository.test.ts`
- 结果：**83 passed / 0 failed**，398.58ms。
- 全量命令：`node scripts/run-long-validation.mjs 300000 -- pnpm --filter web test`
- 结果：**失败**；`app-memory-terminal-gate.test.ts` 4 passed / 2 failed，错误见 V1。

### E2E

- quick-load：`node scripts/run-long-validation.mjs 300000 -- pnpm --filter web exec playwright test e2e/quick-load-barrier.spec.ts --workers=2`
  - 结果：**2 passed（26.1s）**。
- 新游戏：`node scripts/run-long-validation.mjs 300000 -- pnpm --filter web exec playwright test e2e/company-information.spec.ts -g "新游戏默认 2030" --workers=1`
  - 结果：**1 passed（20.0s）**。
- 完整 E2E：`node scripts/run-long-validation.mjs 300000 -- pnpm --filter web exec playwright test --workers=2`
  - 结果：**73 passed（1.8m）**。
  - Vite 仅报告既有 chunk size 警告。

### engine lib

- 全量执行两次，结果见 V2：第一次 3531 passed / 2 failed；第二次 3529 passed / 4 failed；均 14 ignored。
- 5 个失败用例逐一 `--exact` 重跑：**5/5 通过**。
- 既有 warning：`thread_facade` 未使用、`COMMIT_FIELD_EXPECTED` 未使用。

### 测试副作用与工作树状态

- `cargo test -p engine --lib` 中的 `export_bindings` 测试改写了 6 个 tracked generated 文件：`apps/web/src/types/generated/MarketSnap.ts`、`RepurchasePurpose.ts`、`RetainedDaySnapshot.ts`、`RetainedMinuteSession.ts`、`SaveSlot.ts`、`SharedRetainedDay.ts`。
- 这些改动不是本提交 diff 的内容，也不是 reviewer 人工编辑；为避免违反只读要求，reviewer 未执行还原或 Git 变更，故复核结束时工作树显示上述 6 个文件为 modified。负责人应在合并前清理或确认这些生成物。
