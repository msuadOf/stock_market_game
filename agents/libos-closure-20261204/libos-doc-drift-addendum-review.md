# LIBOS 文档漂移补口独立复核

日期：2026-12-05

## 结论

**通过。** 本次四处修正与当前实现一致，未发现必须修改的问题，可以提交。

复核范围仅为增补 diff 及其指向的当前实现；未修改任何被审文件，未执行 Git 变更。工作树文档位于 `.worktree/libos-ws2-final-20261204`，WS1b 派工单位于主仓。

## 必须修

无。

## 建议修

1. `packages/libos/src/deferred_drop.rs:17` 的既有模块级 rustdoc 仍写“`defer` 在 owner 未启动 / 已关闭时返回 `RejectReason`”，但实际公开返回类型是 `Submission`，拒绝时由 `defer` panic，`try_defer` 才返回 `Result<Submission, (RejectReason, T)>`。这是本次增补范围之外的邻近文档漂移，不影响本次四项结论；建议后续单独修正，避免与 README 的新说明互相矛盾。

## 可接受

### 1. 正式 deferred 合同

`agents/libos-contract/deferred-reclamation.md` 已准确描述当前语义：

- Native 与 WASM 正常提交均返回 `Queued`；WASM 正常路径由专用 Reclaimer Worker FIFO 消费，只有队列满才由调用线程内联释放并返回 `FullInline`。
- WASM owner 未启动、启动失败或关闭时拒绝提交；`try_defer` 返还原值，`defer` 显式 panic 且不返还原值。
- `close_wasm_reclaimer` 先撤销 Running 状态并 drop 唯一 `RunningBackend`/Sender，再 join 消费者；消费者循环在 Receiver 断开后排空。正常返回 `true`，未启动或启动失败返回 `false`，重复关闭返回错误。
- 完成证明明确要求 Reclaimer drain/join、宿主同身份 `childExit` 和资源收据共同成立，禁止以提交返回或入队冒充完成。旧 Inline 红牌已移入“历史红牌（已被当前实现取代）”，不再冒充现行合同。

与 `deferred_drop/wasm_owner.rs:82-108,118-141`、`deferred_drop.rs:113-124,209-221` 及 browser fixture 的 `deferred-contract.mjs`、`deferred-lifecycle-contract.mjs` 一致。

### 2. verification rustdoc

`packages/libos/src/deferred_drop/verification.rs:23-26` 已删除“WASM 直接以调用返回为完成边界”，改为通用探针只观察提交返回与后续快照，并将 WASM 严格完成边界交给专用 browser contract 的 drain/join、`childExit` 与资源收据验证。与函数实际 WASM 路径一致：WASM 没有 Native 的 `Gate`，只执行两次提交并取快照。

### 3. README 的 defer / try_defer 区分

`packages/libos/README.md:58-75,84-86` 明确：

- `defer` 只移交所有权、不重试；拒绝时 panic，不返还原值。
- WASM `try_defer` 返回 `Result<Submission, (RejectReason, T)>`，拒绝时返还原值。
- `Queued` 不等于完成；WASM 严格完成还需 drain/join、`childExit` 与资源收据。
- 示例没有暗示 `defer` 会返还原值。

### 4. WS1b 历史派工单

主仓 `agents/libos-closure-20261204/ws1b-brief.md:3-5` 已明确标为历史记录，并指向当前 `thread_facade.rs` 与 fixture README；第 64 行已使用真实变体 `JoinFailure::NativePanic`。该变体与 `thread_facade.rs:58-62` 及 fixture README 第 19 行一致。

## 验证

- 主仓及工作树 `git diff --check -- <四个目标文件>`：均 exit 0，无输出。
- 独立运行 `python3 agents/libos-closure-20261204/libos-doc-drift-addendum/validate_docs.py`：14/14 PASS，exit 0。
- 对工作树三个目标文件执行过时表述检索：仅命中“不能以调用返回或入队冒充完成”等否定式正确说明，无现行性错误匹配。
- 对主仓 WS1b 目标执行精确检索：`JoinFailure::PanicPayload` 0 匹配；`JoinFailure::NativePanic` 1 匹配；历史标记存在。
- 逐项对照当前实现：`wasm_owner.rs`、`deferred_drop.rs`、`verification.rs`、`thread_facade.rs`、browser fixture README 与 deferred contract 验收器。
- 未运行完整 Rust/浏览器回归；本次为文档增补复核，不将实施报告中未通过的 `generic_library_quality` 超时记为通过。

## 可否提交

**可以提交本次四处文档漂移修正。** 建议修第 1 项不属于本次增补范围，不构成本次提交门禁；可在后续文档清理中处理。
