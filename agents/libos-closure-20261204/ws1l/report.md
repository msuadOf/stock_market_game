# WS1l 实施报告（2026-12-04）

## 结论

WS1l 的 M1/M2 已实施并验证：`Payload<A>::as_str()` 覆盖限定为 `#[cfg(panic = "abort")]`，unwind 保留 `PanicPayload::as_str()` 默认实现；abort 与 unwind verification-harness 均由当前受控 sysroot、当前源码重建。当前 abort 六场景 **6/6 通过**，当前 unwind 无参数默认浏览器门禁 **exit 0**，patch/sysroot 测试 **7/7 通过**，PAL Node **20/20 通过**。

未修改 PAL 行为、engine、交易规则、AGENTS/ROLE/memory、WS2/WS3；未 commit/push/stash/checkout。独立复核见 `ws1l-review.md` 与 `ws1l-evidence-review.md`。

## M1：限定 as_str 覆盖到 abort

- `scripts/wasm-panic/patch-std.mjs`：只为 `Payload<A>::as_str()` 增加 `#[cfg(panic = "abort")]`。方法仍借用 `inner`，静态 `&'static str` 原串返回，`String` 使用 `String::as_str()`，未知类型和空 `inner` 返回 `None`；不调用 `take_box()`、`.take()`、`.clone()`，不构造 `Box`、不格式化或复制字符串。
- early hook 扩展到 unwind 是 **WS1f 的既存改动**，已经 WS1f/WS1 统一复核接受，不属于 WS1k 新增范围；本批没有改变该 early hook。
- `scripts/wasm-panic/patch-std.test.mjs`：断言方法带且仅带 abort cfg；移除该 cfg 方法后，Payload impl 与输入 fixture 完全一致，unwind 不出现方法覆盖；补入 `.take()`/`.clone()` 负控与精确 `None => None` 断言。
- `scripts/wasm-panic/prepare-sysroot.test.mjs`：同步断言生成源码的 abort cfg。
- `packages/libos/tools/prepare-pal-sysroot.mjs`：仅更新补丁产物 SHA-256 为 `6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482`，TLS 补丁与 PAL 行为不变。
- `implementation.diff` 是相对工作区起始状态（含 WS1k 既存改动）的完整四文件 diff；本批自身改动为上述 cfg、测试和摘要更新。

## 红绿证据

| 阶段 | 结果 | 证据 |
|---|---|---|
| 红测（实现前） | 4 pass / 3 fail，exit 1；cfg、unwind 无覆盖、sysroot cfg 三项按预期失败 | `red-gate.log` / `.exit` |
| 首次绿测 | 6 pass / 1 fail，exit 1；仅因新增 unwind 文本相等断言多匹配一个空行 | `green-attempt1.log` / `.exit` |
| 修正测试空白归一化后绿测 | **7/7，exit 0**；不改变语义断言 | `green-gate.log` / `.exit` |
| PAL Node | **20/20，exit 0** | `green-pal-node.log` / `.exit` |
| JS 语法与 scoped diff check | **exit 0** | `static-check.log` / `.exit` |

红绿验收命令：

```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 scripts/wasm-panic/patch-std.test.mjs scripts/wasm-panic/prepare-sysroot.test.mjs
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 packages/libos/tests/pal-browser/*.test.mjs
```

## M2：当前制品与门禁

工具链为 `nightly-2026-09-05`（锁定 commit `0ed41eb4142dda2df61eb1145a312c1a9d62eb56`），wasm-pack `0.13.1`，wasm-bindgen `0.2.122`。两类构建各自使用全新 sysroot/target，`CARGO_BUILD_JOBS=16`，完整 shared-memory/TLS/link exports，`--no-opt`、`verification-harness`，进程外 300000ms deadline；abort 仅将产品 `panic=unwind` flags 替换为 `panic=abort`，unwind 保持产品 flags。

| 模式 | WASM SHA-256 | JS SHA-256 | WASM 构建时间（+0800） |
|---|---|---|---|
| abort | `8b751464041e3d20a28397919acdfebb5c7f57b828a4910040fa9657d4507df4` | `24b01fb3b6da45c7eecc0f6489f97e0b9309cf1ca621b850d8be70d9b6dfd8dc` | 2026-12-05 03:35:38 |
| unwind | `c2d3f91d420a544b7e36b246f98a589bf03351569a4638509dd4c915ba00f6c7` | `25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105` | 2026-12-05 03:36:58 |

制品路径、sysroot 摘要、时间与源码新鲜度断言见 `artifacts.json`。当前 patch 时间 `2026-12-05 03:28:26 +0800`，本次扫描的最新 Rust 源码为 `packages/libos/src/pal/wasm_pool/thread.rs`（02:36:21 +0800，早于 patch）；两类 WASM 均晚于 patch 和该最新 Rust 源码。两类 sysroot 的实际 `panicking.rs` 均含 abort cfg，SHA 均为 `6ed8c1fe…48482`。

- abort 构建：`abort-build.log` / `.exit`，**exit 0**（4m07s，含 wasm-bindgen 安装）。
- abort 六场景：`abort-six-scenarios.log` / `.exit`，**6 pass / 0 fail，exit 0**。原始记录 `abort-six-scenarios.json`，摘要 `abort-six-summary.json`。mode 0/1/2 × pending false/true 全部通过；mode 1 两例均保留 `panic=动态 payload` 与真实 token，panic 场景先 `failure-pending` 后 DEAD wake，hard trap 保持 HARDTRAP、无伪造 panic/DEAD。
- unwind 构建：既有 `unwind-build.log` 只记录失败的 wasm-pack 尝试：Rust 编译在 4m21s 完成，但第三次 wasm-pack 在自动安装 wasm-bindgen 阶段触发 300000ms deadline，日志尾部明确为 `bounded command exited with 1`。成功包装由独立新增证据 `unwind-direct-bindgen.log` / `.exit` / `.json` 证明：使用同版本 `wasm-bindgen 0.2.122` 对已编译 unwind WASM 执行 `--target web --typescript --keep-lld-exports`，**exit 0**；输出 WASM/JS SHA 与 `artifacts.json` 中既有 unwind 制品完全一致，`web_wasm.d.ts` 与 `web_wasm_bg.wasm.d.ts` 也与既有 `ws1l-unwind-pkg2` 声明逐字节一致。既有 `unwind-build.log` 未修改；无业务源码修改。版本见 `unwind-bindgen-version.log`。
- 当前 unwind 默认浏览器门禁：`WASM_PKG=$PWD/apps/web-wasm/.tmp/ws1l-unwind-pkg2`，无参数运行 `node agents/wasm-tombstone-followup/browser-fixture/run.mjs`，进程外 300000ms deadline；`default-gate.log` / `.exit`：**exit 0**。join lifecycle、child-death 六场景、world-stop、watchdog、deferred、primary/ingress、owner 共 30 条 JSON 结果均完成。保留既有 Vite esbuild unresolved-import 警告、favicon 404 和 primary panic 的显式 shutdown timeout 诊断，未导致失败；fixture symlink 已清理。

构建与场景脚本：`build-artifact.mjs`、`collect-child-death.mjs`；最终工作区状态：`git-status-final.txt`。

## 未决问题

1. 独立复核已完成，见 `ws1l-review.md`；其提出的 unwind 证据归档 B1 已修复，并由 `ws1l-evidence-review.md` 复核通过。
2. 工作期间 `LICENSE` 由 WS1k 记录的空文件变为 1062 字节外部改动，非本批所为。首次构建被空文件保护显式中止，日志为 `*-build-license-guard.log`；第二次被 sysroot 已存在保护拒绝，日志为 `*-build-sysroot-eexist.log`。之后改用全新 `sysroot2/target2/pkg2` 成功构建，未修改 LICENSE。
3. 正式发布打包门禁本轮未重跑；本轮验收对象是 verification-harness 制品，不发布、不复制 LICENSE。
4. 大 A 语义无影响：仅修改 std panic 诊断补丁、摘要与验证证据，不触及撮合、资金、股份、税费、交易日历或存档语义。
