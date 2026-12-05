# WS1k 实施报告（2026-12-04）

## 结论

- `panic=abort` 下 `panic_any(String)` 的动态 payload 缺口已修复：early hook 现在能读取 `String::as_str()`，不分配、不取得所有权、不改变 unwind 路径。
- 当前源码重建的 abort verification-harness WASM：child-death 六场景 **6/6 通过**；mode 1 两个场景均保留 `panic=动态 payload`。
- patch 测试 **3/3**、sysroot 测试 **3/3**、PAL Node 门禁 **20/20**、无参数默认浏览器门禁 **exit 0**。
- 未修改 PAL 行为、engine、交易规则、AGENTS/ROLE/memory、WS2/WS3；未 commit/push/stash/checkout。

## 根因

锁定 nightly std 的 `PanicPayload::as_str()` 默认返回 `None`。`begin_panic` 内的 `Payload<A>` 只实现 `take_box()` 与 `get()`，没有覆盖 `as_str()`。`panic_with_hook` 的 early hook 因而只能对静态字符串取得消息；`panic_any(String)` 经此路径进入 abort 时，消息为空且 `has_message=false`，浏览器合同收到 `panic 消息不可用`。

## 改动

1. `scripts/wasm-panic/patch-std.mjs`
   - 精确锚定锁定 std 的 `impl<A: Send + 'static> PanicPayload for Payload<A>`。
   - 新增 `as_str(&mut self) -> Option<&str>`：借用 `inner`，先识别 `&'static str` 并返回原串，再对 `String` 调用 `as_str()`，其他类型及空 `inner` 返回 `None`。
   - 不调用 `take_box()`、不构造 `Box`、不格式化或复制字符串；abort 前的 early hook 语义与 unwind 路径保持不变。
   - Payload 锚点缺失、重复或已打补丁时显式失败。
2. `scripts/wasm-panic/patch-std.test.mjs`
   - fixture 补入真实 `Payload<A>` 的 `get()`/impl 收尾锚点。
   - 断言静态与 `String` 分支、原串返回、未知类型 `None`，并禁止 `as_str` 方法体出现所有权移交或分配操作。
   - 增加 Payload 锚点重复负控。
3. `scripts/wasm-panic/prepare-sysroot.test.mjs`
   - sysroot fixture 同步真实 Payload 锚点，并断言生成源码包含动态 `String` 分支。
4. `packages/libos/tools/prepare-pal-sysroot.mjs`
   - 仅更新补丁后 `panicking.rs` 的锁定 SHA-256，保持 TLS 补丁及 PAL 行为不变；不更新会导致受控 sysroot 构建拒绝新补丁产物。
5. `agents/libos-closure-20261204/ws1k/`
   - 本地 abort 构建脚本、六场景取证脚本、原始日志、摘要、制品 SHA 与本报告。

## 红绿证据

- `red-patch-std.log` / `.exit`：旧实现 **1 pass / 2 fail，exit 1**；失败为 `Payload 必须覆盖 as_str` 和 Payload 重复锚点未被拒绝。
- `green-patch-std.log` / `.exit`：**3/3，exit 0**。
- `red-prepare-sysroot.log` / `.exit`：旧 fixture 缺 Payload 锚点，**2 pass / 1 fail，exit 1**。
- `green-prepare-sysroot.log` / `.exit`：**3/3，exit 0**。
- `green-pal-node.log` / `.exit`：PAL Node **20/20，exit 0**。
- `static-check.log`：本次 JS/MJS `node --check` 与 scoped `git diff --check` 全部通过。

## 当前 abort 制品与六场景

- 工具链：`nightly-2026-09-05`（锁定 commit `0ed41eb4142dda2df61eb1145a312c1a9d62eb56`）、wasm-pack `0.13.1`。
- 受控 sysroot：`.tmp/ws1k-sysroot4`；target：`.tmp/ws1k-abort-target`。
- 构建参数：`verification-harness`、`CARGO_BUILD_JOBS=16`、完整 shared-memory/TLS/link exports、`panic=abort`、`--no-opt`；进程外 300000ms deadline。
- `abort-build.log` / `.exit`：构建与打包 **exit 0**，耗时 2m47s。
- 制品：`apps/web-wasm/.tmp/ws1k-abort-pkg`（wasm-pack 将相对 out-dir 解析到 crate 下）。
- WASM SHA-256：`f05c303059385128cda51faec799c98fcff37f06357eb09580d9412b9f42eeb3`。
- JS SHA-256：`24b01fb3b6da45c7eecc0f6489f97e0b9309cf1ca621b850d8be70d9b6dfd8dc`。
- 当前 `thread.rs` 时间 `2026-12-05 02:36:21 +0800`，WASM 时间 `2026-12-05 03:19:37 +0800`，产物晚于该 Rust 源码。

| mode | pending | 结果 | 关键证据 |
|---|---|---|---|
| 0 静态 panic | false | 通过 | 真实 Worker panic 消息、token、DEAD/wake |
| 1 动态 panic_any(String) | false | 通过 | `panic=动态 payload`、token、DEAD/wake |
| 2 hard trap | false | 通过 | HARDTRAP，无伪造 panic/DEAD |
| 0 静态 panic | true | 通过 | 真实 Worker panic 消息、token、DEAD/wake |
| 1 动态 panic_any(String) | true | 通过 | `panic=动态 payload`、token、DEAD/wake |
| 2 hard trap | true | 通过 | HARDTRAP，无伪造 panic/DEAD |

`abort-six-scenarios.log` / `.exit`：**6 pass / 0 fail，exit 0**。原始记录见 `abort-six-scenarios.json`，摘要见 `abort-six-summary.json`。

## 默认浏览器门禁

沿用 WS1j 的默认门禁制品口径，使用 `.tmp/ws1i-verify-pkg4`（WASM SHA `03323ec3d74e38e6feeffb1c146b429c539a56f583603d6c12c3aaca19872ce6`）运行无参数入口：

```sh
WASM_PKG="$PWD/.tmp/ws1i-verify-pkg4" \
  node scripts/run-long-validation.mjs 300000 -- \
  node agents/wasm-tombstone-followup/browser-fixture/run.mjs
```

`default-gate.log` / `.exit`：**exit 0**。join lifecycle、child-death 六场景、world-stop、watchdog、deferred、primary/ingress 与 owner 场景通过。保留既有 Vite esbuild unresolved-import 警告和 primary panic 的显式 shutdown timeout 诊断，未导致门禁失败。

## 未决问题

1. 仓库既有 `LICENSE` 为 0 字节用户改动，正式 `executeWasmPackBuild` 门禁明确拒绝（`abort-build-license-gate.log`）。为不修改该无关文件，本次取证脚本显式记录警告后仅运行本地 verification-harness 构建，不发布、不复制 LICENSE；正式发布打包仍须由用户处理 LICENSE 后重新过门禁。
2. 早期两次本地构建因 wasm-pack 将尾部 cargo 参数吞入 features 而失败，原始日志为 `abort-build-args-fail.log`、`abort-build-args-fail2.log`；调整参数顺序后成功，未修改项目构建逻辑。
3. 按项目要求仍需未实施改动的独立 subagent 审查完整 diff；当前会话无 subagent 工具，本轮未声称完成独立复核。
4. 大 A 语义：本批仅涉及 std panic 诊断与验证制品，不触及撮合、资金、股份、税费、交易日历或存档语义。
