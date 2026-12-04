# WS1g 实施报告（2026-12-04）

## 结论

- owner 场景已迁移到当前 `createFacadePrimaryHandshake` + R+C pool；在 `assertPoolConfigured()` 后才触发 primary panic。
- 默认 `run.mjs` 全量浏览器门禁退出 0。owner 保留真实 ErrorEvent、结构化 failure、failurePending、primary 终止、live tombstone/sentinel、terminal unknown 断言；primary/ingress 场景的 DEAD `wake: ok / word: 1` 断言保持原样并通过。
- 未修改 PAL/Rust、join lifecycle、engine 业务、交易规则、AGENTS/ROLE/memory；未 commit/push/stash/checkout。

## 根因

1. `owner-engine.ts` 仍使用旧 `createFacadeEngineHandshake` 和 `bindEngineTransport`，没有初始化当前 R+C pool。当前 owner 已发送 `bindPrimaryTransport`，旧入口在脚本初始化阶段直接报“未知 engine transport”，无法进入 Memory/tombstone 路径。
2. 旧入口同时缺少当前 primary 配置所需的 `facade_slot_init`、slot layout、`init_wasm_wait`、`wasm_wait_abort_layout` 和 `wasm_wait_death_layout`。owner 使用 `runtimeOverride:true`，因此 wait abort 布局是必需项，不能照搬未启用 runtime override 的调用。
3. `run.mjs` 把 Chromium `ErrorEvent.message.includes('unreachable')` 当作真实错误证明。当前 unwind WASM 的事件可能没有 message，旧断言在检查结构化故障前就抛 TypeError。
4. R+C 初始化后，DEAD 与 Worker error 存在真实竞态：本次最终日志先收到 `WASM_WORKER_DEATH`，随后在 `context.subsequentFailures` 收到 `WASM_WORKER_SCRIPT / worker-host`。只接受脚本失败会错误拒绝有效证据；只接受任意 failure 又会弱化门禁。

## 最小修复

- `owner-engine.ts`：改用 `bindPrimaryTransport` 和 `createFacadePrimaryHandshake`；使用当前 shared Memory 工厂，登记 Memory/DEATH，初始化 slot/wait 布局并 configure pool；`assertPoolConfigured()` 后触发既有 panic。
- `owner-worker.ts`：继续观察真实 `ErrorEvent`，额外记录 `filename/lineno/colno`，不假设 message 非空。
- `run.mjs`：owner 断言委托给 `owner-contract.mjs`，其余场景与 primary/ingress DEAD 唤醒断言未删改。
- `owner-contract.mjs`（新增）：要求真实 primary ErrorEvent、failurePending、primary termination、live panic tombstone 与 sentinel、terminal unknown；接受 `WASM_WORKER_DEATH / primary-supervisor.death` 或 `WASM_WORKER_SCRIPT / worker-host`。DEAD 先到时必须在 `subsequentFailures` 找到真实脚本失败及其结构化 cause。
- `owner-contract.test.mjs`（新增）：覆盖空 message 的合法证据、DEAD/error 竞态，以及缺失错误、错误故障类型、缺失 tombstone/pending/termination/terminal 的负控。
- `README.md`：记录 owner 当前 handshake 与错误证据语义。

## 红绿证据

- `red-default-run.log` / `.exit`：修改前默认门禁退出 1，旧 owner 初始化失败后断言因 `message` 为 undefined 抛 TypeError。
- `intermediate-default-run.log` / `.exit`：首次迁移后暴露旧 transport 名称不匹配，退出 1。
- `intermediate2-default-run.log` / `.exit`：transport 修正后暴露 DEAD 先到的真实竞态，退出 1；据此补齐两种合法 failure 类型，而非放宽为任意 failure。
- `green-owner-contract.log`：3/3 通过，退出 0。
- `final-default-run.log` / `.exit`：最终默认门禁退出 0；owner 观察到 `WASM_WORKER_DEATH`、live tombstone，以及 subsequent `WASM_WORKER_SCRIPT` 结构化故障。
- `green-api-guard.log`：4/4 通过，退出 0。
- `diff-check.log`：`git diff --check` 无输出，退出 0。
- `key-observations.json`：最终 primary/ingress/owner 原始结构化观测。
- `artifact-sha256.txt`：复用 WS1f 最终制品；WASM SHA-256 为 `04030416bda788c9507dfaabcd48c71a218666871a842bb09eb89339423b05d3`。

最终验收命令：

```sh
WASM_PKG=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-ws1f-verify/pkg \
PLAYWRIGHT_BROWSERS_PATH=/data1/baiyifan/workplace/stock_market_game/.tmp/libos-closure-playwright \
node scripts/run-long-validation.mjs 300000 -- \
node agents/wasm-tombstone-followup/browser-fixture/run.mjs
```

## 未决问题

1. Vite 仍输出既有 `esbuild` unresolved-import 警告，但服务正常启动，默认门禁退出 0；本派工未改依赖。
2. 独立 subagent 复核未执行：当前会话没有可用的 subagent 派生工具，实施者不能替代独立 reviewer。大 A 语义不受影响，因为本批仅修改浏览器测试夹具和证据验收器，未触及交易规则或业务实现。
