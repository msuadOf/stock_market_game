# WS1i 派工：恢复 detached panic 诊断并补齐 PAL 全语义验收

## 前置
- WS1h 完成 M1/M2 后启动。
- 实施 subagent：`step/step-5`。
- 不得修改 pal-pool/control 的 M1/M2 修复、engine 业务、交易规则、AGENTS/ROLE/memory。

## M3 · detached panic 诊断
当前 R+C detached panic 只断言通用 `WASM_POOL_FATAL`，丢失了旧 tombstone/message 证据。

要求：
1. executor 将真实 panic payload 的字符串诊断随最终回执传给 Control（仅诊断，不改变 owner 语义）。
2. Control 的无人接收 panic fatal 消息保留：executor worker/slot/gen、panic sentinel/消息、hard trap 与 panic 的区别。
3. `run.mjs` 恢复等价断言：
   - mode 0：failure 消息包含 `真实 Worker panic 消息` 和真实 executor 身份；
   - hard trap：明确 hard trap，且不得伪造 panic 消息/tombstone；
   - 增加“消息丢失/被替换”负控，通用 pool fatal 不得掩盖诊断缺失。
4. 更新 fixture README 的 consumer panic 最终语义，删除已失效的“无 WASM_POOL_FATAL 是阻塞”描述。

## M4 · 当前源码 PAL 全语义验收
- 用当前源码、受控 sysroot 重建 `packages/libos/tests/pal-browser` artifact。
- 重跑完整语义 case（排除性能 case 7/52，明确记录排除边界）。
- 保存 artifact SHA、Chromium 版本、并发参数、原始退出码。
- 同时重跑默认浏览器门禁，确保 M3 断言增强后仍全绿。

## 文件范围
- `packages/libos/src/pal/wasm_pool/thread.rs`（仅 panic 诊断导出）
- `packages/libos/browser/pal-executor.mjs`
- `packages/libos/browser/pal-control.mjs`（仅 detached panic 诊断消息）
- `agents/wasm-tombstone-followup/browser-fixture/{run.mjs,README.md,相关合同单测}`
- PAL browser artifact 与证据

## 回传
- M3/M4 根因与修复、诊断负控、PAL 全语义结果、默认门禁结果、未决问题。
- 证据放 `agents/libos-closure-20261204/ws1i/`。
