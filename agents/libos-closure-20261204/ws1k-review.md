# WS1k 独立只读复核（2026-12-04）

## 结论

**不通过，当前不可合并。** `Payload<A>::as_str()` 的实现本身正确：静态 `&'static str`、动态 `String` 和未知类型分支符合要求，零分配、不调用 `take_box()`、不移交 payload 所有权；patch 锚点与摘要锁定有效；当前 abort 制品的六场景记录经独立回放校验为 6/6，动态 payload、token 和 pool-fault→DEAD 顺序均保留；PAL Node 独立复跑 20/20。

但存在两个合并阻塞：

1. WS1k 把 early hook 从仅 `panic=abort` 扩大到全部 wasm32，实际改变了 unwind 路径，违反本批“不改变 unwind”和最小范围要求。
2. 默认浏览器门禁使用的是 WS1i 旧制品，早于本次 patch；在 M1 未修复前，该结果不能证明当前源码的 unwind 默认门禁通过。

## 必须修

### M1. early hook 的 cfg 扩大到了 unwind，超出 WS1k 范围

- `scripts/wasm-panic/patch-std.mjs:10-19` 将原来的 `#[cfg(all(target_arch = "wasm32", panic = "abort"))]` 改为 `#[cfg(target_arch = "wasm32")]`，只把 `intrinsics::abort()` 单独留在 `panic = "abort"` 下。
- 因此 `panic=unwind` 现在也会在 `panic_count::increase()` 和标准 hook 前调用 `wasm_tombstone_early`；此前不会。该入口会对非 PAL Worker 发布全局 DEAD/tombstone，见 `packages/libos/src/wasm_tombstone.rs:359-404`，所以这不是无副作用的诊断增强。
- `scripts/wasm-panic/patch-std.test.mjs:50-52` 还明确断言旧 abort-only cfg 不得出现，把该范围扩大固化成了测试预期。
- WS1k brief 要求“不改变 unwind 行为”；即使扩大 early hook 是既存设计意图，也应单独立项并补当前源码 unwind 证据，不能夹在 abort 动态 payload 修复中。

**修复要求：** 恢复 abort-only early hook cfg，只保留 `Payload<A>::as_str()` 覆盖；同步修正测试。若坚持扩大 unwind 范围，须另行授权、说明语义变化，并用当前源码重建 unwind 制品后重跑完整默认门禁。

### M2. 默认浏览器门禁证据不是当前源码制品

- `agents/libos-closure-20261204/ws1k/report.md:63-73` 明确使用 `.tmp/ws1i-verify-pkg4`。
- 独立核对结果：该 WASM SHA-256 为 `03323ec3d74e38e6feeffb1c146b429c539a56f583603d6c12c3aaca19872ce6`，文件时间为 `2026-12-05 02:43:13 +0800`；本次 `patch-std.mjs` 时间为 `03:12:18`，`prepare-pal-sysroot.mjs` 为 `03:13:41`。
- 由于 M1 当前确实改变 unwind 生成代码，旧制品的 `default-gate.log` 只能证明 WS1i 状态通过，不能证明 WS1k 当前状态通过。

**修复要求：** 修复 M1 后，用当前受控 sysroot 和当前源码重建 unwind verification-harness 制品，记录新 SHA/时间，并无参数重跑默认浏览器门禁。

## 建议修

### S1. 零分配测试仍是文本守卫，建议补强负控

`scripts/wasm-panic/patch-std.test.mjs:31-42` 能证明生成文本包含预期分支，且没有 `take_box`/`Box::new`/格式化/字符串复制，但没有禁止 `self.inner.take()`、`clone()` 等其他可能改变所有权或分配的写法；对未知类型也只是宽泛匹配 `None`。

建议至少增加 `.take()`、`.clone()` 等负控，并精确断言 `None => None`；条件允许时，用生成代码的 Rust 聚焦测试或分配计数验证静态、动态、未知类型三种分支。当前实现经代码审查未发现分配，但测试尚未完全固定这一性质。

## 可接受

- **`as_str()` 语义正确。** `scripts/wasm-panic/patch-std.mjs:36-49` 通过 `self.inner.as_ref()` 借用内容；静态分支返回原串，`String` 分支调用 `String::as_str`，未知类型和空 `inner` 返回 `None`。没有 `take_box()`、`take()`、`Box`、格式化或复制。
- **unwind 所有权路径未被 `as_str()` 本身破坏。** 新方法只读借用；但 M1 的 early hook cfg 扩大仍需修复。
- **patch 锚点精确且失败显式。** `scripts/wasm-panic/patch-std.mjs:22-28,53-58` 同时锁定 `panic_with_hook` 和真实 `Payload<A>::get()` 收尾，缺失、重复、漂移或已打补丁均抛错；PAL sysroot 摘要 `bd857ff6…f94b7` 与证据文件和 `.tmp/ws1k-sysroot4` 实际产物一致，见 `packages/libos/tools/prepare-pal-sysroot.mjs:28`。
- **abort 六场景证据有效。** 当前 abort WASM SHA-256 `f05c3030…2eeb3` 与报告一致，制品晚于当前 Rust/patch 源码。独立将 `abort-six-scenarios.json` 送入现有 `assertChildDeathContract`，6/6 通过；mode 1 两例均为 `panic=动态 payload`，保留真实 token，且 `failure-pending` 先于 DEAD wake；mode 2 保持 hard trap，无伪造 panic/DEAD。
- **Node 门禁独立通过。** patch/sysroot 6/6、PAL Node 20/20、child-death/API 守卫 9/9；scoped `git diff --check` 无输出。
- **大 A 语义无影响。** 本批仅修改 std panic 诊断补丁、摘要和验证证据，未触及撮合、资金、股份、税费、交易日历或存档语义。除 M1 外，改动范围与 WS1k 目标基本一致，无新依赖。
- **空 `LICENSE` 导致正式打包门禁不可用已如实登记。** 这是仓库既有外部阻塞，不是本补丁引入；本地 abort verification 构建明确降级取证，未冒充正式发布门禁。

## 本次验证

| 检查 | 结果 |
|---|---|
| `patch-std.test.mjs` + `prepare-sysroot.test.mjs` | 6/6 通过 |
| PAL Node `*.test.mjs` | 20/20 通过 |
| child-death contract + browser fixture API 守卫 | 9/9 通过 |
| 记录态 abort 六场景重新通过合同校验 | 6/6 通过 |
| abort/sysroot/默认制品 SHA 与时间核对 | abort 与 sysroot 一致；默认制品早于本次 patch |
| scoped `git diff --check` | 通过 |

本次未修改实现或测试，仅生成本复核报告；未重跑会创建临时 symlink 的浏览器入口。

## 可否合并

**不可合并。** 先修复 M1、M2，再重跑 patch/sysroot/PAL Node、当前源码 abort 六场景和当前源码默认浏览器门禁，并由独立复核者再次确认。
