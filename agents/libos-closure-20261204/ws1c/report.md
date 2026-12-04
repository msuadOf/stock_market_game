# WS1c 实施报告（2026-12-04）

## 结论

**M1、M3 已修复并通过定向验收；默认门禁仍未全绿，阻塞位于明确禁止本 WS 修改的 PAL/Rust panic 传播路径。**

- M1：handshake 现在分别记录 `configured` 与 `poolConfigured`，提供 `assertPoolConfigured()`；无 pool 的 configured 回复仍可完成普通配置，但不能发布 `poolReady`。
- M3：join lifecycle 三模式已迁移到 R+C 池执行器，不再创建旧槽位 child Worker，也不再读取旧 join slot 作为完成证明。
- 默认门禁在 join lifecycle 三模式通过后，于既有 child-death panic 场景失败：真实 panic 未进入宿主终止路径。该问题与 WS1 已登记的 consumer panic 阻塞同源；本 WS 未修改 PAL/Rust panic 路径。

## 根因

### M1 · poolReady 证明不足

`facadePrimaryConfigured` 协议允许无 pool 回复，但旧夹具只调用 `assertConfigured()` 后无条件发送 `poolReady:true`。因此“收到 configured”被错误提升为“R+C 池已配置”。

修复：handshake 显式维护 pool 状态，close/dispose 时清除；夹具在发送 ready 前调用 `assertPoolConfigured()`。单测同时覆盖无 pool 负控与含真实 MessagePort/shared lifecycle 的正控。

### M3 · join lifecycle 仍走旧模型

旧页面使用 `createEngineSupervisor` 与 `join-lifecycle-child.ts`，依赖旧槽位 child 的 bootstrap/trampoline 和 join slot 状态；当前 R+C 架构下启动停留在 `startup`。此外，R+C 的 `WorkerHandle::join_index()` 返回 `None`，旧夹具读取 join word 的证明方式本身也不适用于新模型。

修复：primary 改用 `createPrimarySupervisor` + `poolAdapter`，通过真实 `WorkerHandle::spawn/join` 提交任务。cleanup 闸门位于真实 R+C executor 的 `__wbindgen_thread_destroy` 包装器内，使用 primary 在共享 WASM Memory 中分配并清零的 16 字节区域；不借助旧 child、旧 join slot 或伪造故障。

## 改动文件

本 WS 实际修改：

- `packages/libos/browser/facade-primary-handshake.ts`
- `apps/web/src/host/facade-engine-handshake.test.ts`
- `agents/wasm-tombstone-followup/browser-fixture/engine.ts`
- `agents/wasm-tombstone-followup/browser-fixture/join-lifecycle-engine.ts`
- `agents/wasm-tombstone-followup/browser-fixture/join-lifecycle-main.ts`
- `agents/wasm-tombstone-followup/browser-fixture/join-lifecycle-contract.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/join-lifecycle-contract.test.mjs`（新增）
- `agents/wasm-tombstone-followup/browser-fixture/vite.config.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/run.mjs`（仅增加超时状态输出）
- `agents/wasm-tombstone-followup/browser-fixture/README.md`
- `scripts/libos-browser-fixture-api.test.mjs`
- `agents/libos-closure-20261204/ws1c/`（证据与本报告）

工作区原有 WS1 改动保留未回退；`implementation.diff` 是相关路径当前完整 diff，可能包含这些既有改动。

## 红绿日志与门禁

| 检查 | 结果 | 日志 |
|---|---|---|
| M1 红态 | exit 1：缺少 `assertPoolConfigured`，无 pool 回复仍可完成普通 configured | `red-m1-handshake.log` |
| M1 绿态 | exit 0 | `green-m1-handshake.log` |
| M3 红态 | exit 1：三模式均停在 `startup`，8000ms 超时 | `red-m3-join-lifecycle.log` |
| M3 绿态 | exit 0：normal / cleanup-failure / forced 全通过 | `green-m3-join-lifecycle.log` |
| handshake + join 证据验收器 + API 守卫 | exit 0，16/16 | `green-unit-and-api.log` |
| `--deferred-contract` | exit 0 | `gate-deferred-contract.log` |
| `--join-lifecycle-contract` | exit 0 | `green-m3-join-lifecycle.log` |
| 默认 `run.mjs` | **exit 1**：join 三模式通过后，child-death panic 未进入宿主终止路径 | `gate-default.log` |
| `--deferred-lifecycle-contract`（补充诊断） | **exit 1**：仅 consumer panic，实际为正常 childExit，无 `WASM_POOL_FATAL` | `gate-deferred-lifecycle.log` |
| brief 指定 API 命令 | exit 0，4/4 | `gate-api.log` |
| 语法检查与 `git diff --check` | 通过 | 命令无输出 |

最终 join 关键证据：

- normal：`value=64859`、重复 join 明确拒绝、gate `[1,1,1,1]`、同代 `childExit`、`childrenDrained`、`finalRelease kind=released`，所有计数为零。
- cleanup-failure：gate `[2,1,0,0]`、`WASM_POOL_FATAL`、`incomplete:true`、无正常 childExit、释放回执 unknown。
- forced：gate `[0,1,0,0]`、实际 discard 终止、`incomplete:true`、无正常 join/退出、释放回执 unknown。
- 故障模式未请求正常 drain，证据明确记录 `drainState=not-requested`，不伪造 drain 拒绝。

## 未决问题

1. **默认门禁阻塞（超出本 WS 范围）**：child-death 与 deferred consumer panic 均由 Rust panic 被捕获后返回正常任务完成，执行器发出正常 `childExit`，池未进入故障域。需要具备 PAL/Rust 写权限的后续 WS 修复 panic 状态传播；不得由浏览器夹具伪造 `WASM_POOL_FATAL`。
2. **独立复核未执行**：本轮为唯一 writer，未派生 reviewer；请 L0 安排未实施改动的 agent 复核语义、必要性与边界测试。
3. 日志中的 favicon 404 与 Vite `esbuild` unresolved-import 警告为既有噪声；定向断言均不依赖它们。

未修改 PAL/Rust panic 路径、engine 业务、交易规则、AGENTS/ROLE/memory；未执行 commit/push/stash/checkout。
