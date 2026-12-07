# WS2 full-host dataPort 初始化握手修复记录（2026-12-07）

## 结论

**失败；full-host 单次验收退出 1，按指令立即停止，未运行 combo、未重试、未提交。**

起点分支 `fix/libos-ws2-final-integration-20261206`，HEAD `6044a44d02840d0c742e183c4e56d8f2ff597873`。上一 subagent 未提交的 `full-host-engine.ts` 与 `scripts/libos-browser-fixture-api.test.mjs` 改动已保留，并在此基础上继续修改。

## 契约核对与修复

- 产品 `wasm-worker.ts` 在 `bindPrimaryTransport` 后只绑定并启动 `dataPort`；随后由 `dataPort` 接收 `init`。
- `createFacadeEngineInitializer` 的产品顺序为：Memory 登记 → WASM 实例化 → DEATH 登记 → runtime wait 初始化 → `facade_slot_init_for_setup` → `facade_slot_layout` → 安装 layout → `handshake.configure()`。
- `full-host-engine.ts` 已改为在 `dataPort` 接收 `init` 后执行初始化，并按上述顺序调用 `facade_slot_init_for_setup`、读取 `facade_slot_layout`、完成 `handshake.configure()`。
- 产品 `worker-host.ts` 默认发送 `runtimeOverride: true` 与 wait settings；夹具补充 `init_wasm_wait`、`wasm_wait_abort_layout`、`wasm_wait_death_layout` 的解析，并作为 `handshake.configure()` 的 wait 布局参数交付。
- 未修改生产交易语义，未修改 `full-host.mjs` 的 death/panic/unknown 释放断言。

## 修改文件

- `agents/wasm-tombstone-followup/browser-fixture/full-host-engine.ts`
- `scripts/libos-browser-fixture-api.test.mjs`

最终差异见 `09-final.diff`，Git 状态见 `08-final-git-status.log`。

## 验证证据

1. dataPort init 顺序红测：`01-red-test.log`，退出 1；旧夹具缺少 `dataPort` message listener。
2. runtime wait 布局红测：`02-runtime-red-test.log`，退出 1；旧实现缺少 `init_wasm_wait`。
3. 绿测：`03-green-test.log`，7/7 通过，退出 0。
4. focused 短测：`04-focused-tests.log`，41/41 通过，退出 0；外部 10000ms deadline，文件并发 4。
5. performance 短测：`05-performance-tests.log`，143/143 通过，退出 0；外部 10000ms deadline，文件并发 4。
6. `node --check` 与 `git diff --check`：`06-syntax-diff-check.log`，退出 0。
7. full-host 单次：`07-full-host.log`，退出 1；外部 300000ms supervisor，使用 `/tmp/ws2-transport-fix/pkg`。事件顺序已到：
   `memoryRegistered → memoryAck → instantiated → deathAck → configured → allocationConfigured → failurePending(WASM_WORKER_DEATH) → nativeError(WASM_PRIMARY_TOMBSTONE_PROBE)`。
   但页面在 4000ms 内未显示 `WASM_WORKER_DEATH`，且未出现 `failure` / `terminal` 事件，验收器超时退出 1。
8. combo：未运行，遵守 full-host 失败后的立即停止条件。
9. commit：未创建；未 push/merge/stash/reset。

## 未决问题

full-host 已通过 dataPort init、setup、layout、configure，并触发真实 primary panic 与 `WASM_WORKER_DEATH` failurePending；但故障没有在当前 4000ms 验收窗口内进入页面错误码与 terminal/unknown 释放收尾。需要后续单独排查 full-host 夹具在 configured 后的业务消息、shutdown/quiescence 与 failure 传播路径；本轮按指令未重试、未运行 combo、未提交。

独立 subagent 复核未执行：当前工具集无 subagent 派生能力。
