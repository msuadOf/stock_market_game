# LIBOS 文档漂移补口实施报告

日期：2026-12-05

## 结论

已按 brief 修正正式合同、rustdoc、README 与主仓历史 WS1b 派工单。未修改运行时代码、测试断言、交易规则或存档格式；未执行 commit/push/stash/checkout/reset。

独立 reviewer 复核尚未执行：当前会话没有可用的 subagent 工具，不能伪称已通过独立复核。

## 修改文件

工作树 `.worktree/libos-ws2-final-20261204`：

- `agents/libos-contract/deferred-reclamation.md`
- `packages/libos/src/deferred_drop/verification.rs`（仅 rustdoc）
- `packages/libos/README.md`（保留实施前已有修改，仅增补 `defer`/`try_defer` 与完成边界说明）

主仓：

- `agents/libos-closure-20261204/ws1b-brief.md`

证据目录：`agents/libos-closure-20261204/libos-doc-drift-addendum/`

## 关键修正

1. 当前合同改为 Native/WASM 正常提交均 `Queued`；WASM 由专用 Reclaimer Worker FIFO 消费，仅队列满返回 `FullInline`。
2. 删除“最小可验收的异步结构（待实现）”现行表述，改为“已实现合同与验收边界”；旧红牌移入明确的历史章节。
3. 完成证明要求 Reclaimer drain/join、宿主 `childExit` 与资源收据共同成立，禁止用调用返回或入队冒充。
4. rustdoc 明确通用探针只观察提交返回与后续快照；WASM 严格完成边界由专用 browser contract 验证。
5. README 区分 `try_defer` 拒绝时 `Err((RejectReason, T))` 返还原值，以及 `defer` 拒绝时显式 panic、不返还原值。
6. 主仓历史 WS1b 派工单改用真实变体 `JoinFailure::NativePanic`，增加历史记录声明与当前合同指向。

## 检索结果

- 四个修改目标的过时精确短语检索：0 匹配，`rg` exit 1。见 `stale-phrase-search.txt`、`ws1b-stale-variant-search.txt`。
- 扩大检索仅命中三处历史记录：主仓 `ws1b/progress.md`、工作树同名历史 progress、工作树历史 `ws1b-brief.md` 副本中的旧变体。它们不属于 brief 指定的主仓现行派工单，未越权修改。见 `full-text-inventory.txt`。
- 修改目标中未再出现“WASM 返回 Inline / 调用返回即完成 / defer 拒绝返还原值 / JoinFailure::PanicPayload”的现行性错误表述。

## 验证

- 文档短测试：14/14 PASS，exit 0。见 `doc-test.txt`；脚本为 `validate_docs.py`。
- 工作树 `git diff --check`：exit 0。见 `worktree-diff-check.txt`。
- 主仓 WS1b `git diff --check`：exit 0。见 `main-ws1b-diff-check.txt`。
- 完整改动证据：`worktree.diff`、`main-ws1b.diff`。
- 尝试运行既有 Rust 文档短测试 `cargo test -p libos --test generic_library_quality`：在 10000ms 普通测试 deadline 内未完成，`rustc -vV` 子进程被 SIGKILL，exit 1；当时 load average 99.58，多个 rustc 正在运行。未放宽普通测试上限，也未声称该测试通过。见 `cargo-test.txt`。

## 未决问题

1. 独立 reviewer 尚未复核增补 diff 与当前实现；当前工具集无 subagent 能力。
2. 既有 `generic_library_quality` Rust 测试因环境饱和超时，未取得通过结果；只读文档短测试已通过。
