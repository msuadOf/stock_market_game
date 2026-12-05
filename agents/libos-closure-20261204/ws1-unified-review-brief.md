# WS1 统一独立复核

- 复核者：`step/step-5`，未参与任何 WS1 子批次实施。
- 只读，不修改文件；可运行验证。
- 输入：当前工作树中 WS1/WS1b/WS1c/WS1d/WS1e/WS1f/WS1g 的完整 diff，以及各目录报告/日志。

## 审查范围
- `packages/libos/browser/facade-primary-handshake.ts`
- `packages/libos/browser/pal-*.mjs`
- `packages/libos/src/pal/**`
- `packages/libos/src/wasm_tombstone.rs`
- `packages/libos/src/thread_facade.rs`
- `scripts/wasm-panic/patch-std.mjs` 与测试
- `packages/libos/tools/prepare-pal-sysroot.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/**`
- `scripts/libos-browser-fixture-api.test.mjs`
- `apps/web/src/host/facade-engine-handshake.test.ts`

## 必答问题
1. `poolConfigured` 是否只由真实 pool 回复置位；无 pool/重复/dispose 边界是否正确。
2. R+C executor 生命周期是否真实：normal childExit、cleanup-failure、forced 物理终止、零资源与 unknown 回执。
3. panic 语义是否正确：有 owner 返回原 payload、无人接收才 pool fatal；primary/辅助 Worker tombstone 与 DEAD 不被 PAL executor 抢占。
4. deferred reclamation 的 Queued/FIFO、饱和、关闭、panic、启动失败合同是否真实且未弱化。
5. sysroot panic hook 的 abort/unwind 分支是否与 PAL/非 PAL 身份一致，是否引入双重 panic 或 payload 丢失。
6. adapter 字符串替换、BroadcastChannel、超时、错误事件观测是否稳健；是否存在静默 fallback。
7. 大 A 语义、跨层契约、必要性、最小范围与额外复杂度。
8. 是否仍有默认门禁、PAL 全语义 case 或独立复核遗漏。

## 输出
`agents/libos-closure-20261204/ws1-unified-review.md`：先结论，分必须修/建议修/可接受，最后给可否合并。
