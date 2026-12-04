# WS1l 独立只读复核（2026-12-04）

## 结论

**实现与功能门禁通过，但当前证据包有一项必须修正的归档不一致，因此暂不可宣布 WS1l 闭环。**

- `Payload<A>::as_str()` 已仅由 `#[cfg(panic = "abort")]` 编译；unwind 保留 `PanicPayload::as_str()` 默认实现。
- 静态字符串、动态 `String`、未知类型分支均零分配、只借用、不取得所有权；take/clone 负控已补齐。
- 当前 abort 制品六场景独立回放 **6/6 通过**，动态 payload、真实 token、`failure-pending → DEAD wake` 顺序保留，hard trap 不伪造 panic/DEAD。
- 当前 unwind 默认门禁确实使用晚于 patch 的新制品，日志 **exit 0**，30 条 JSON 结果完整。
- 但 `ws1l/report.md:50` 关于 unwind 构建日志的描述与实际文件不一致，必须先修正证据归档。

复核者未参与 WS1l 实施；除生成本报告外未修改实现、测试或证据文件。

## 必须修

### B1. unwind 构建成功证据与报告、日志不一致

`agents/libos-closure-20261204/ws1l/report.md:50` 称：

> 随后使用 abort 已安装的同版本 `wasm-bindgen 0.2.122` 对已编译 unwind WASM 直接生成 JS，成功段追加到同一日志，`unwind-build.log` / `.exit` 最终 exit 0。

实际证据是：

- `unwind-build.log` 共 582 行，结束于 `wasm-pack exited SIGKILL` 和 `bounded command exited with 1`（第 569–582 行）。
- 该日志 mtime 为 `2026-12-05 03:36:19 +0800`，早于 `unwind-bindgen-version.log` 的 `03:36:44`，也早于最终 unwind 制品的 `03:36:58`；日志中不存在所称的成功段。
- `unwind-build.exit` 内容虽为 `0`，mtime 为 `03:36:59`，但没有对应命令日志把它与某次具体 direct `wasm-bindgen` 调用关联起来。

最终制品本身存在且已被默认门禁使用，因此这不是实现语义阻塞；但 M2 的构建证据链必须可复核，不能保留与原始日志矛盾的陈述。

**修复要求：** 补录实际 direct `wasm-bindgen` 的命令、输入 target WASM SHA-256、输出 WASM/JS SHA-256、退出码与时间；或如实修正报告，明确 `unwind-build.log` 只记录失败的 wasm-pack 尝试，另用独立日志记录成功的 bindgen 步骤。修正后由独立复核者再次核对。

## 建议修

### S1. 修正报告中的 Rust 源码时间笔误

`ws1l/report.md:46` 写最新 Rust 源码为 `03:36:21`，实际 `packages/libos/src/pal/wasm_pool/thread.rs` mtime 为 `2026-12-05 02:36:21 +0800`，`artifacts.json` 中也记录为 UTC `18:36:21`。不影响“制品晚于源码”的结论，但应修正以免证据时间线歧义。

### S2. 合并包继续与无关工作树改动隔离

当前工作区仍有 AGENTS/ROLE/memory、WS3 性能采集器等无关改动。WS1l 自身范围仅为四个实现/测试文件与 `agents/libos-closure-20261204/ws1l/` 证据；正式合并时应按该范围提取，不能混入其他未完成工作。

## 可接受

### 1. `as_str()` 仅 abort，unwind 保持默认实现

- `scripts/wasm-panic/patch-std.mjs:36-50` 在 `Payload<A>::as_str()` 前明确添加 `#[cfg(panic = "abort")]`。
- 两类实际 sysroot 的 `panicking.rs:736-746` 均含相同 abort cfg，SHA-256 均为 `6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482`。
- `scripts/wasm-panic/patch-std.test.mjs:47-55` 移除 abort-only 方法后，unwind 的 `Payload<A>` impl 与原始 fixture 完全一致，unwind 使用 `PanicPayload::as_str()` 默认实现。
- early hook 扩展到 unwind 是 WS1f 既存改动，WS1f 报告第 18 行明确说明，WS1 统一复核与最终复核也已接受该 unwind 语义；WS1l 自身新增范围是给 `Payload<A>::as_str()` 加 abort gating，并补当前 unwind 制品证据。

### 2. 静态、动态、未知类型分支零分配且不取得所有权

实现通过 `self.inner.as_ref()` 借用内容：

- `&'static str` 通过 `downcast_ref` 返回原串；
- `String` 通过 `downcast_ref::<String>().map(String::as_str)` 借用；
- 未知类型与空 `inner` 返回 `None`。

方法体不包含 `take_box()`、`.take()`、`.clone()`、`Box::new`、格式化或字符串复制。测试还精确断言 `None => None`，并禁止 `take_box|Box::new|format!|to_string|to_owned`。当前测试是文本级负控，未做分配计数，但结合代码审查未发现分配或所有权移交。

### 3. 当前 abort 六场景 6/6，关键顺序保留

独立将 `abort-six-scenarios.json` 送入当前 `assertChildDeathContract`，结果 **6/6 通过**：

- mode 0/1 × pending false/true 均保留真实 executor worker/slot/gen/token；
- mode 1 两例均保留 `panic=动态 payload`；
- panic 场景均先 `failure-pending`，再 `death-wake`，最终 `FACADE_DEAD_PANIC:0x1`；
- mode 2 保持 `FACADE_DEAD_HARDTRAP:0x4`，无伪造 panic 消息或 DEAD wake。

abort 制品 SHA-256：

- WASM：`8b751464041e3d20a28397919acdfebb5c7f57b828a4910040fa9657d4507df4`
- JS：`24b01fb3b6da45c7eecc0f6489f97e0b9309cf1ca621b850d8be70d9b6dfd8dc`
- mtime：`2026-12-05 03:35:38 +0800`，晚于 patch `03:28:26` 和实际最新 Rust 源码 `02:36:21`。

### 4. 当前 unwind 默认门禁使用新制品

- unwind WASM SHA-256：`c2d3f91d420a544b7e36b246f98a589bf03351569a4638509dd4c915ba00f6c7`
- unwind JS SHA-256：`25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105`
- 制品 mtime：`2026-12-05 03:36:58 +0800`，晚于 patch 与 Rust 源码。
- `default-gate.log` mtime 为 `03:37:46`，owner 记录明确引用 `apps/web-wasm/.tmp/ws1l-unwind-pkg2/web_wasm.js`。
- `default-gate.exit` 为 `0`；独立解析日志得到 **30/30** 条 JSON 结果，owner 已真实终止。

因此 M2 的“当前源码 unwind 默认门禁”结论成立；B1 仅是构建过程归档需要补强。

### 5. 大 A 语义、最小范围与跨层一致性

本批仅修改 std panic 诊断补丁、补丁测试、sysroot 固定摘要和验证证据，未触及撮合、资金、股份、税费、涨跌幅、委托受理、存档或沪深交易日历，**未发现大 A 语义影响**。实现、测试、sysroot 摘要与证据中的 `panic=abort/unwind` 概念一致；除 B1 证据归档外，未发现跨层语义漂移或不必要复杂度。

## 本次验证

| 检查 | 结果 |
|---|---|
| `patch-std.test.mjs` + `prepare-sysroot.test.mjs` | **7/7 通过** |
| PAL Node `packages/libos/tests/pal-browser/*.test.mjs` | **20/20 通过** |
| `child-death-contract.test.mjs` | **5/5 通过** |
| 记录态 abort 六场景重新校验 | **6/6 通过** |
| 默认门禁日志 JSON 解析与制品引用 | **30/30；引用 `ws1l-unwind-pkg2`；owner terminated** |
| sysroot/制品 SHA 与 mtime | 与 `artifacts.json` 一致；制品晚于 patch/源码 |
| `git apply --check --reverse implementation.diff` | 通过 |
| scoped `git diff --check` 与四个文件 `node --check` | 通过 |

未重跑会创建临时 symlink 的浏览器入口；默认门禁结论基于原始日志、退出码、制品 SHA/mtime 和日志内制品路径交叉核对。

## 可否合并

**暂不可。** 实现本身没有发现合并阻塞，但必须先修复 B1 的 unwind 构建证据归档不一致，再由独立复核者确认。S1/S2 可随后修正或在实际合并时处理。
