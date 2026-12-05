# LIBOS 文档漂移补口 brief

## 工作树
- `.worktree/libos-ws2-final-20261204`：修正正式合同、rustdoc、README。
- 主仓：修正历史 WS1b 派工单的失效 API 名称，并标注为历史记录。

## 必须修正
1. `agents/libos-contract/deferred-reclamation.md`
   - 删除/改写“WASM 返回 Inline、调用者等待析构”的当前语义。
   - 当前合同：Native 与 WASM 正常提交均返回 `Queued`；WASM 由专用 Reclaimer Worker FIFO 消费，只有队列满才 `FullInline`。
   - 将“最小可验收的异步结构（待实现）”改为“已实现合同与验收边界”，保留历史红牌作为历史证据但明确已被当前实现取代。
   - 完成边界必须由 Reclaimer drain/join 与宿主 childExit/资源收据证明，不得以调用返回或入队冒充。
2. `packages/libos/src/deferred_drop/verification.rs`
   - rustdoc 不得再写“WASM 直接以调用返回为完成边界”。
   - 明确该通用探针只观察提交返回与后续快照；WASM 严格完成边界由专用 browser contract 的 drain/join/childExit 证据验证。
3. `packages/libos/README.md`
   - 区分 `defer` 与 `try_defer`：`try_defer` 未启动/关闭返回 `Err((RejectReason, T))` 返还原值；`defer` 拒绝时显式 panic，不返还原值。
   - 代码示例与说明不得暗示 `defer` 会返还原值。
4. `agents/libos-closure-20261204/ws1b-brief.md`
   - 将 `JoinFailure::PanicPayload` 改为当前真实变体 `JoinFailure::NativePanic`。
   - 标注该派工单为历史记录；当前合同以 `thread_facade.rs` 与 fixture README 为准。

## 验收
- 全文检索不得再有现行性“WASM 同步 Inline/调用返回即完成”“defer 拒绝返还原值”“JoinFailure::PanicPayload”错误表述。
- `git diff --check` 通过。
- 独立 reviewer 复核增补 diff 与当前实现一致。
