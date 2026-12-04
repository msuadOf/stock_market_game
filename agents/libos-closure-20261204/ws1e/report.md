# WS1e 实施报告（2026-12-04）

## 结论

- 派工的两个问题已修复；最终重建制品的 `--deferred-lifecycle-contract` **通过**。
- 默认 `run.mjs` **未通过**：join lifecycle、child-death、world-stop 五个模式、watchdog、deferred-drop、deferred-lifecycle 均已通过，随后在既有 primary tombstone 场景失败。
- 该失败是本次验收新暴露的第三个阻塞：受控 sysroot 的 early panic hook 只在 `panic="abort"` 下编译，而验证包使用 `panic="unwind"`。修复需要扩展至 `scripts/wasm-panic/prepare-sysroot.mjs` 或等价构建链，超出本派工文件范围；未越界修改，也未放宽断言。

## 根因与最小改动

### 1. PAL executor panic 过早发布 DEAD

`wasm_tombstone_early()` 原先在 `wasm-pal-host` 下先调用 `early_panic()`，随后无条件写共享 DEAD 并 notify。无人接收的 executor panic 因此可能与 Control 的池故障竞争，令 supervisor 先观察 `WASM_WORKER_DEATH`。

修复：`signal_death()` 在 `wasm-pal-host` 构建中不再从该早期路径调用；非 PAL 构建保留原行为。tombstone 的 `try_claim()/publish()` 保持原样。PAL 无人接收 panic 仍由 Control → `pal-pool.mjs` 先排队 `WASM_POOL_FATAL`，再调用 `libos_pal_signal_death()`。

### 2. spawn-failure fixture 误判

`vite.config.mjs` 用 referer 推断 fixture，且在 referer 缺席时把所有 mode 4 都视为启动失败，导致 `world-stop` mode 4 被关闭真实提交端。

修复：`main.ts` 的 `poolAdapter` URL 显式携带 `fixture`；adapter 只按 `mode === '4' && fixture === 'deferred-lifecycle'` 关闭提交端，完全移除 referer 推断。README 同步说明。

## 红绿证据

- `red-deferred-lifecycle.log`：修复前 deferred lifecycle 非零退出；正常/关闭/panic 被提前 DEAD 干扰，出现 `实例已 dispose；强制清表不能证明真实 child exit`。
- `red-default-run.log`：修复前默认批次在 join lifecycle 因同一提前死亡问题失败。
- `green-deferred-lifecycle.log`：首次重建后 deferred lifecycle 通过。
- `green-default-run.log`、`green2-default-run.log`：默认批次推进到 primary tombstone 后失败，保留为中间证据。
- `final-deferred-lifecycle.log`：最终源码、最终制品，deferred lifecycle **退出 0**；四个模式全部通过，包含 `PoolNotInitialized` 启动失败负控与有 owner consumer panic。
- `final-default-run.log`：最终源码、最终制品，默认批次 **退出 1**；只失败在 primary tombstone 的 `state: absent`。
- `fixture-unit-tests.log`：13/13 通过，包含 fixture API 漂移守卫与 deferred lifecycle 证据验收器单测。
- `build-verification.log`：首次 `wasm-opt -O3` 因 Binaryen `unimplemented DCE control flow structure` 失败；未改构建配置迁就，验证构建改用 `--no-opt`。
- `build-verification-fresh-target.log`：发现复用 target 未感知 sysroot 切换后，改用全新独立 target 构建。
- `build-verification-final.log`：最终 `verification-harness` release 构建成功，`CARGO_BUILD_JOBS=8`，进程外 290000ms deadline。

## 最终制品

目录：`.tmp/libos-closure-ws1e-verify/pkg`

- WASM SHA-256：`2a0798d834c4f20eaefd1a10d640621241fe4e99008a4863203fdb208bdb80cc`
- JS SHA-256：`25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105`

## 未决阻塞

`primary-hook-blocker.txt` 保留了构建配置与受控 sysroot 的原始对照：

- `apps/web-wasm/.cargo/config.toml` 明确使用 `panic="unwind"`。
- 私有 std 的 `panic_with_hook()` 中，`wasm_tombstone_early` 调用位于 `#[cfg(all(target_arch = "wasm32", panic = "abort"))]`。
- 因此当前 unwind 验证包不会执行该 early hook；旧制品单独复测也得到相同 `state: absent`，不是本次 PAL 改动引入。

需要上游决定是否将 panic hook 修复扩展到 `scripts/wasm-panic/prepare-sysroot.mjs`（并补对应测试），或在构建/夹具契约中正式取代该 primary 观测。不得通过删除 primary 断言或伪造 tombstone 关闭门禁。

## 范围与协作

仅修改派工允许的四个文件；未修改 join lifecycle 实现、engine 业务、交易规则、AGENTS/ROLE/memory。未 commit、push、stash 或 checkout。工作区原有无关修改均保留。独立 subagent 复核门禁尚未执行，不能宣称 WS1e 整体完成。
