# WS1j 实施报告（2026-12-04）

## 结论

- **B1 已修复**：fatal/abort 先完成清理后，后到 `close()` 等待同一清理并 reject 同一个聚合 `closeError`。
- **B2 已修复**：`Worker.onerror` 在 `fatal_task` 覆盖任务状态前读取 panic diagnostic，严格校验地址/长度、严格 UTF-8 解码并传递截断标志；损坏诊断显式失败。
- **B3 未完全关闭**：token 合同与缺失/替换负控已落地，当前源码 abort WASM 已重建；但六场景实测 **4 通过 / 2 失败**。失败均为 mode 1 的动态 `panic_any(String)`，当前 abort std hook 明确不提供动态 payload，最终诊断为 `panic 消息不可用`。未弱化或删除该断言。

因此本轮**不能宣称 B1–B3 全部关闭**。默认浏览器门禁通过；abort 标准入口 exit 1，原始失败见 `green-abort-browser.log`（文件名保留命令槽位，实际结果为失败）。

## B1：fatal/abort 后 close 误 resolve

### 根因

`pal-pool.mjs` 的 `finishing` 只表示清理完成，自身正常 resolve；错误通过 `terminated` 与待定 `closeReply` 交付。`close()` 在 `finishing` 存在时直接返回它，因此 fatal/abort 先到时吞掉失败语义。

### 修复

`close()` 遇到 `finishing` 时返回 `finishing.then(() => { throw closeError; })`，保证等待同一清理完成后交付同一个聚合错误。正常 close、先 close 后 fatal、startup 清理路径不变。

### 红绿证据

- `red-pal-node.log`：新增 fatal-before-close、abort-before-close 均报 `Missing expected rejection`；PAL Node 12 pass / 8 fail，exit 1。
- `green-pal-node.log`：PAL Node **20/20**，exit 0。新增负控验证 abort 的清理超时聚合与 fatal 的 terminate/dispose 聚合，并断言 close 与 terminated 的错误对象相同。

## B2：abort Worker.onerror 丢 panic payload

### 根因

`transportFailure()` 只读 `libos_pal_task_panicked()`，没有读 `libos_pal_panic_message*`，随后以缺省诊断调用 `detachedFatal()`。现有 onerror 测试还把 `panic 诊断缺失` 固化为预期。

### 修复

- 在 Control 内增加与 executor 相同边界的 `panicDiagnostic(token)`：空指针保持“诊断缺失”；地址必须为非负安全整数；长度必须为非负安全整数且不越界；复制字节后使用 `TextDecoder("utf-8", { fatal: true })`；读取截断标志。
- `transportFailure()` 先读 panic 状态，再读诊断，最后才调用 `fatal_task`，满足覆盖任务状态前的读取顺序。
- 诊断读取/解码失败时发布原始诊断错误并返回，不继续伪装为正常 panic 或执行 `fatal_task`；无静默 fallback。
- hard trap 不读取诊断，仍使用原故障码且不发 DEAD。

### 红绿证据

- `red-pal-node.log`：真实 payload、截断、负地址、非整数地址、长度越界、非法 UTF-8 六个 onerror 用例全部失败，exit 1。
- `green-pal-node.log`：上述用例全通过；PAL Node **20/20**，exit 0。调用序列断言损坏诊断时只有 `panicked`，不会错误调用 `fatal_task`。

## B3：token 与当前 abort 证据

### 已落地

`child-death-contract.mjs` 现在要求 `executor worker=\d+ slot=\d+ gen=\d+ token=\d+`。`child-death-contract.test.mjs` 增加 token 缺失及替换为非数字值的负控。

- `red-child-death-node.log`：token 负控失败，4 pass / 1 fail，exit 1。
- `green-child-death-node.log`：**5/5**，exit 0。

### 当前 abort 制品

- 工具链：`nightly-2026-09-05`、wasm-pack `0.13.1`、受控 `.tmp/ws1h-sysroot`、verification-harness、`CARGO_BUILD_JOBS=16`、进程外 300000ms deadline、`--no-opt`。
- 构建命令使用 WS1h 的完整 abort RUSTFLAGS（`-C panic=abort` 及 shared-memory/TLS/link exports）；新 target `.tmp/ws1j-abort-target`，产物 `.tmp/ws1j-abort-pkg`。
- `abort-build.log`：构建与打包 exit 0。
- WASM SHA-256：`0747c6cf07fa4c7b7b7ac83f0b8b5f5655cd0d52348e9372ccf797585144c50d`。
- JS SHA-256：`24b01fb3b6da45c7eecc0f6489f97e0b9309cf1ca621b850d8be70d9b6dfd8dc`。
- 源码 `thread.rs` 时间 `2026-12-05 02:36:21 +0800`，产物时间 `2026-12-05 03:02:56 +0800`，晚于当前 Rust 源码。
- Chromium：`157.0.8103.38`（本次使用 Playwright chromium-1243 二进制）。

### 六场景结果（未提前中止）

标准 `--abort-contract` 在 mode 1 首次失败即退出。为保留全部六场景证据，新增仅用于取证的 `collect-child-death.mjs`，逐场景运行同一真实 fixture 与同一合同，不修改断言。

| mode | pending | 结果 |
|---|---|---|
| 0 静态 panic | false | 通过；真实 payload、token、DEAD 顺序与 wake 均满足 |
| 1 动态 panic_any(String) | false | **失败**；`panic 消息不可用`，合同要求 `动态 payload` |
| 2 hard trap | false | 通过；HARDTRAP，无伪造 panic/DEAD |
| 0 静态 panic | true | 通过 |
| 1 动态 panic_any(String) | true | **失败**；`panic 消息不可用` |
| 2 hard trap | true | 通过 |

- `abort-six-scenarios.log`：采集命令 exit 1；完整六条原始结果。
- `abort-six-scenarios.json`：机器可读六场景证据。
- `abort-six-summary.json`：4 pass / 2 fail 摘要。

## 默认浏览器门禁

使用 WS1i 当前 verification-harness 制品 `.tmp/ws1i-verify-pkg4`（其 WASM SHA 见 `default-artifact-sha256.txt`）运行无参数默认入口：

```sh
node scripts/run-long-validation.mjs 300000 -- \
  node agents/wasm-tombstone-followup/browser-fixture/run.mjs
```

`default-gate.log`：**exit 0**。包含 join lifecycle、child-death 六场景、world-stop、watchdog、deferred、primary/ingress 与 owner 场景。保留既有 Vite esbuild unresolved-import 警告、favicon 404 和 primary panic 的显式 shutdown timeout 诊断；这些未导致门禁失败。

前两次默认门禁尝试误把 PAL 专用制品目录当作 verification 制品，因缺少 `web_wasm.js` 失败；第三次使用正确制品后通过。最终日志已覆盖为成功日志，失败原因在此如实登记。

## 改动文件

- `packages/libos/browser/pal-pool.mjs`
- `packages/libos/browser/pal-control.mjs`
- `packages/libos/tests/pal-browser/release-errors.test.mjs`
- `packages/libos/tests/pal-browser/control-abort.test.mjs`
- `packages/libos/tests/pal-browser/control-abort-adapter.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/child-death-contract.mjs`
- `agents/wasm-tombstone-followup/browser-fixture/child-death-contract.test.mjs`
- `agents/libos-closure-20261204/ws1j/`（证据与取证脚本）

未修改 engine 业务、交易规则、AGENTS/ROLE/memory、WS2/WS3 文件；未 commit/push/stash/checkout。`static-check.log`：全部改动 JS/MJS 的 `node --check` 与 scoped `git diff --check` exit 0。

## 未决问题与建议

1. **B3 阻断：abort 动态 payload 获取。** `scripts/wasm-panic/patch-std.mjs` 明确只把 `PanicPayload::as_str()` 提供的消息传给 early hook；`panic_any(String)` 不提供 `as_str`，因此共享 diagnostic 只能明确记录“panic 消息不可用”。要关闭 mode 1，需要单独授权并设计 abort 安全的动态 payload 传递/复制方案，或正式决定该场景在 abort 下的简化语义；不得直接放宽当前断言。
2. 按项目门禁仍需未实施改动的独立 subagent 审查完整 diff；本轮未声称完成独立复核。
3. 大 A 语义：本批仅涉及 LibOS Worker 生命周期、panic 诊断和验证夹具，无撮合、资金、股份、税费、交易日历或存档语义变更。
