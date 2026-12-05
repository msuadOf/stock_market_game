# WS1b 提交方案（L0，2026-11-18）

> 前置门禁：独立复核通过前不得提交。纪律同 WS1：显式 pathspec，禁 `git add -A`；
> 本地提交，不 push；工作文件（agents/ 台账与日志）单独一个 docs 提交或不提交
> （`*.log` 已被 .gitignore 忽略）。

## 提交 1 — 代码与守卫（48 个受控改动）

```
refactor(engine): LibOS 访客角色术语去项目化并修术语守卫
```

内容：libos 内访客主 Worker 角色名 engine→primary（3 个 git mv rename、
导出符号、wire 字符串 facadeEngine*→facadePrimary*、错误码
FACADE_ENGINE_BOOTSTRAP→FACADE_PRIMARY_BOOTSTRAP、location 标签、结构字段、
Rust PrimaryRecords.engine/ENGINE_ID→primary/PRIMARY_ID）+ 宿主按规则 B/C
同步（shim 改指向、契约枚举值同步、测试夹具）+ 术语守卫修复
（REGISTERED_RESIDUE 单清单化消死代码警告 + WS1b 名单 + 新落盘用例）。

pathspec（47 个文件）：

```
apps/web-wasm/src/lib.rs apps/web/src/app/error-details.test.ts apps/web/src/app/error-details.ts apps/web/src/host/engine-control-client.ts apps/web/src/host/engine-control-lifecycle.test.ts apps/web/src/host/engine-control-owner.ts apps/web/src/host/engine-supervisor-get-substrate.test.ts apps/web/src/host/engine-supervisor-handshake.test.ts apps/web/src/host/engine-supervisor-shutdown.test.ts apps/web/src/host/engine-supervisor.test.ts apps/web/src/host/engine-supervisor.ts apps/web/src/host/facade-engine-handshake.test.ts apps/web/src/host/facade-engine-handshake.ts apps/web/src/host/facade-engine-initialize.test.ts apps/web/src/host/facade-engine-initialize.ts apps/web/src/host/facade-engine-protocol.test.ts apps/web/src/host/facade-engine-protocol.ts apps/web/src/host/facade-initial-archive.test.ts apps/web/src/host/facade-runtime-initialize.test.ts apps/web/src/host/facade-shutdown-initialize.test.ts apps/web/src/host/facade-thread-binding.test.ts apps/web/src/host/wasm-allocation-observation.test.ts apps/web/src/host/wasm-checkpoint-worker.ts apps/web/src/host/wasm-ingress-worker.ts apps/web/src/host/wasm-publisher-worker.ts apps/web/src/host/wasm-worker-facade-init.test.ts apps/web/src/host/wasm-worker-failure.test.ts apps/web/src/host/wasm-worker-ingress-bridge.test.ts apps/web/src/host/wasm-worker-ownership.test.ts apps/web/src/host/wasm-worker-restore-preflight.test.ts apps/web/src/host/wasm-worker.ts apps/web/src/host/worker-host-legacy.test-support.ts apps/web/src/host/worker-host-w1-bootstrap.test.ts apps/web/src/host/worker-host-w1.test-support.ts apps/web/src/host/worker-transport.test-support.ts packages/libos/browser/README.md packages/libos/browser/facade-primary-handshake.ts packages/libos/browser/facade-primary-protocol.ts packages/libos/browser/facade-supervisor-control.ts packages/libos/browser/facade-supervisor.ts packages/libos/browser/facade-thread-binding.ts packages/libos/browser/primary-supervisor.ts packages/libos/browser/wasm-lifecycle-observation.ts packages/libos/src/thread_facade.rs packages/libos/src/wasm_tombstone.rs packages/libos/tests/terminology_guard.rs scripts/libos-browser-boundary.test.mjs 
```

## 提交 2 — 台账（docs(docs)）

```
docs(docs): 登记 WS1b 派工单、实施记录、L0 复验与状态台账
```

pathspec：agents/libos-generic-refactor-20261118/ws1b-plan.md、
ws1b-progress.md、ws1b-impl-record-20261118.md、ws1b-review-brief-20261118.md、
ws1b-l0-status-20261118.md、ws1b-commit-plan-20261118.md、
incidents-20261118.md，以及（复核完成后）ws1b-independent-review-20261118.md。

## 执行检查

- [ ] 独立复核记录存在且结论为非"不通过"
- [ ] `git diff --cached --name-status` 中 3 个 rename 仍为 R100
- [ ] 提交后 `cargo test -p libos --test terminology_guard` 复跑 5/5
- [ ] 不 push（推送须用户确认）
