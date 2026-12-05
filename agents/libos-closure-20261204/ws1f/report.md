# WS1f 实施报告（2026-12-04）

## 结论

- WS1f 的 primary tombstone 阻塞已修复：最终 unwind verification-harness 中，`engine` 与 `ingress` 两个 primary 场景均发布 `state: live`、`kind: panic`、`message: WASM_PRIMARY_TOMBSTONE_PROBE`，并观察到 `wake: ok / word: 1`。
- PAL executor 未抢占 DEAD：四个 child panic 场景均先出现 `failure-pending`（`WASM_POOL_FATAL`），再出现 `death-wake`；consumer panic 仍返回原生 payload，survivor 正常启动并 join。
- **默认 `run.mjs` 仍未全绿**：前述场景全部通过后，在既有 owner 场景失败。`fixtureNativeError` 没有 `message`，`run.mjs:143` 调用 `event.message.includes('unreachable')` 抛出 TypeError。该现象用 WS1e 旧制品单独复现，属于被 primary 失败遮蔽的既有 fixture/Chromium 错误事件可观测性问题，不是本次 PAL 改动引入。未放宽该断言，也未越界修改 owner fixture。
- 独立 subagent 复核未执行：当前会话没有可用的 subagent 派生工具。因此不宣称 WS1f 整体门禁完成。

## 根因

1. `scripts/wasm-panic/patch-std.mjs` 把整个 early hook 放在 `cfg(all(target_arch = "wasm32", panic = "abort"))` 中。验证包使用 `panic="unwind"`，所以 primary panic 完全不调用 `wasm_tombstone_early`，记录保持 `absent`。
2. 仅把 hook 扩展到 unwind 还不够：PAL executor 的 early hook 若直接调用原有 `early_panic()`，会在内层 `catch_unwind` 发布结果 packet 之前把任务字置为 `PANICKED`。最终回执随后转为 `PANICKED_FINISHED`，公共 join 只能返回 `WorkerDied`，吞掉可重抛的原生 panic payload。
3. PAL executor 与 primary/辅助 Worker 必须使用显式状态区分，不能按构建或线程名猜测。

## 最小修复

- `scripts/wasm-panic/patch-std.mjs`：early tombstone 调用覆盖全部 wasm32；仅 `panic="abort"` 追加 `intrinsics::abort()`，unwind 继续标准 unwind。
- `packages/libos/src/pal/wasm_pool/thread.rs`：新增只读 `is_pal_executor()`，通过现有 `CURRENT` TLS 显式判断；`early_panic()` 保持原调用时机和副作用。
- `packages/libos/src/pal/wasm_pool.rs`：仅重导出上述状态查询，供 tombstone 模块调用。
- `packages/libos/src/wasm_tombstone.rs`：early hook 只查询 PAL executor 身份；PAL executor 不在此处登记本地失败、不发布全局 DEAD，交给入口 `catch_unwind` 和 Control 后续回执；非 PAL 路径保持立即发布 DEAD。
- `packages/libos/tools/prepare-pal-sysroot.mjs`：同步更新私有 std 补丁产物的固定 SHA-256，否则受控 sysroot 完整性门禁会拒绝新补丁。
- 测试：`patch-std.test.mjs` 断言 abort/unwind gating；`wasm_tombstone_tests.rs` 覆盖 PAL/非 PAL 的 DEAD 延迟判定。

未修改 join lifecycle 实现、engine 业务、交易规则、AGENTS/ROLE/memory。诊断期间临时改动的 `apps/web-wasm/src/deferred_lifecycle_verification.rs` 与 `owner-worker.ts` 均已逐字节还原；它们不在最终改动中。

## 红绿证据

- `red-default-run.log` / `.exit`：修复前默认门禁退出 1，primary `state: absent`。
- `red-patch-std.log` / `.exit`：新增策略断言在旧实现上失败（退出 1）。
- `red-native-tombstone.log` / `.exit`：新增 DEAD 判定测试在实现缺失时编译失败（退出 101）。
- `diagnostic-deferred-lifecycle.log`：首次 unwind 扩展后捕获 `Join(WorkerDied(...))`，据此定位提前登记 `PANICKED` 吞 payload 的问题。
- `final-patch-std.log` / `.exit`：2/2 通过，退出 0。
- `final-native-tombstone.log` / `.exit`：11/11 通过，退出 0。
- `final-pal-tombstone.log` / `.exit`：11/11 通过，退出 0。
- `build-verification-final2.log`：最终源码重建成功；全新独立 target，`CARGO_BUILD_JOBS=8`，受控 nightly/sysroot，release + unwind。
- `final2-default-run.log` / `.exit`：最终默认门禁退出 1；join lifecycle、child-death、world-stop、watchdog、deferred-drop、deferred-lifecycle、primary/ingress 均通过，仅 owner 场景失败。
- `key-observations.json`：从最终日志提取的 PAL 事件顺序、consumer payload 与 primary tombstone 证据。
- `owner-error-baseline.log`：WS1e 旧制品同样观察到 owner `fixtureNativeError` 缺失 `message`。
- `git-status-delta.log`：工作区状态增量仅包含本派工实现/测试及两个必要的一行接线/摘要更新。

## 最终制品

目录：`.tmp/libos-closure-ws1f-verify/pkg`

- WASM SHA-256：`04030416bda788c9507dfaabcd48c71a218666871a842bb09eb89339423b05d3`
- JS SHA-256：`25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105`

## 未决问题

1. 默认 owner 场景要求 Worker `ErrorEvent.message` 包含 `unreachable`，当前 Chromium 对该 WASM unwind 失败提供的事件没有 `message`（临时诊断中 `event.error` 也为 undefined）。需要单独派工修复 owner 错误可观测性或其证据采集方式；不得通过删除/放宽断言关闭门禁。
2. 独立复核门禁待补。当前实施者不能替代未参与改动的独立 reviewer。
