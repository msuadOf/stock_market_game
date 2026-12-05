# WS1 提交方案（L0，2026-11-18）

> 前置门禁：独立复核通过前不得提交。本文件只做方案与命令登记，执行仍待复核结论。
> 纪律：显式 pathspec，禁 `git add -A`；本地提交，不 push。

## 提交 1 — 代码与守卫（30 个文件）

```
refactor(engine): LibOS 公开术语去项目化并加术语守卫
```

pathspec（`git commit` 用显式列表；rename 已在索引，勿 `git add -A`）：

```
apps/web-wasm/src/libos_performance_verification.rs
apps/web/src/host/engine-clock-env.test.ts
apps/web/src/host/engine-clock-env.ts
apps/web/vite.config.ts
packages/libos/browser/README.md
packages/libos/browser/engine-clock-env.ts   # 已 git mv 为 host-clock-env.ts（索引内 rename）
packages/libos/browser/host-clock-env.ts
packages/libos/examples/libos_boundary_cost.rs
packages/libos/src/clock.rs
packages/libos/src/deferred_drop.rs
packages/libos/src/deferred_drop/wasm_owner.rs
packages/libos/src/facade_slot/arena.rs
packages/libos/src/facade_slot/codec.rs
packages/libos/src/facade_slot/platform.rs
packages/libos/src/facade_slot/roles.rs
packages/libos/src/facade_slot/test_supervisor.rs
packages/libos/src/facade_slot/tests/exhaustion_tests.rs
packages/libos/src/facade_slot/tests/interleave_tests.rs
packages/libos/src/facade_slot/tests/lifecycle_tests.rs
packages/libos/src/facade_slot/tests/mod.rs
packages/libos/src/wait/native.rs
scripts/build-targets.test.mjs
scripts/check-web-release-wasm.mjs
scripts/check-web-release-wasm.test.mjs
scripts/fixtures/libos-wait-api-browser.mjs
scripts/libos-browser-boundary.test.mjs
scripts/package-static-web.test.mjs
scripts/performance/README.md
scripts/performance/libos-boundary-worker.mjs
packages/libos/tests/terminology_guard.rs     # 新增守卫（TDD 红步先于改名）
```

commit body 要点（诚实登记）：
- 改名集合与消费方同步见 ws1-impl-record-20261118.md §3；
- `ENGINE_ID`/`ENGINE_SPIN_*` 为登记残留（守卫 REGISTERED_RESIDUE 显式登记），
  WS1b/D5 后续处理，不在本批；
- `apps/web/src/host/engine-clock-env.ts` 文件名按计划不变（仅 import 路径），
  它是宿主侧 re-export 门面；
- 本机既有失败（Node 24.18 缺失、remote-restore.ts TS1294、tauri-host.ts TS2349、
  wasm-pack 产物不完整）在 pristine HEAD 复现，不属本批，已单独立账。

## 提交 2 — 工作记录（agents/ 台账）

```
docs(docs): 登记 WS1 实施记录、L0 裁定与提交方案
```

```
agents/libos-generic-refactor-20261118/incidents-20261118.md
agents/libos-generic-refactor-20261118/l0-rulings-20261118.md
agents/libos-generic-refactor-20261118/ws1-impl-record-20261118.md
agents/libos-generic-refactor-20261118/ws1-plan.md
agents/libos-generic-refactor-20261118/ws1-commit-plan-20261118.md
agents/libos-generic-refactor-20261118/ws1-independent-review-20261118.md   # 复核产出（待落盘）
```

## 提交前复跑（L0 只读验证，已有日志；提交前各复跑一次确认树未变）

- `cargo test -p libos`（期望 90 绿，含守卫 4）
- `cargo test -p libos --test terminology_guard`（期望 4 绿）
- `node --test scripts/libos-browser-boundary.test.mjs`（期望 5 绿）
- `node --test scripts/check-web-release-wasm.test.mjs`（期望 20 绿）
- `node --test scripts/build-targets.test.mjs`（期望 24 绿）
- `node --test scripts/package-static-web.test.mjs`（期望 2 绿）
- `node --test apps/web/src/host/engine-clock-env.test.ts`（期望 2 绿）

## 提交后

- 不 push；向用户汇报 WS1 收尾，并列 D1~D5/WS1b 待拍板项。
