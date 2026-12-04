# WS1i 实施报告（2026-12-04）

## 结论

M3 诊断链与 M4 当前源码 PAL 全语义验收已完成实现和实测；**独立 subagent 复核仍未完成**，因此本报告不宣称通过项目最终复核门禁。

- 默认浏览器门禁：exit 0，六组 child-death、join lifecycle、world-stop、watchdog、deferred、primary/owner 全部通过。
- PAL 全语义：exit 0；55 个唯一 case、68 个 scenario，四 shard 全部 exit 0；性能 case 7/52 按派工排除。
- Node 合同门禁：46/46。
- Rust `libos --features verification-harness`：153/153。
- 未 commit/push/stash/checkout；未修改 AGENTS/ROLE/memory、engine 业务、交易规则或 WS1h 的 pal-pool M1/M2 行为。

## M3 根因与修复

### 根因

1. PAL pool 的 `Task` 只保存 thread id、完成状态和 join word，没有保存 panic payload；executor 最终回执只有 `done/error`、token、sequence。
2. Control 只能看到 token、任务状态和通用 `WASM_POOL_FATAL`，无法还原真实 executor worker/slot/gen、panic sentinel 或 payload。
3. 旧 tombstone 诊断面向已绑定 tombstone 的 primary/facade child，不能替代 pool Task 的 detached panic 诊断。
4. `run.mjs` 只断言通用 pool fatal 与 join 死亡分类，消息丢失或被替换时仍可能通过。

### 修复

- `packages/libos/src/pal/wasm_pool/thread.rs`：为每个 Task 增加有界 1024B panic 诊断字节、长度、截断和“消息不可用”状态；不分配、不加锁、不改变 owner 语义。新增只读 C 导出 `libos_pal_panic_message`、`libos_pal_panic_message_len`、`libos_pal_panic_message_truncated`。
- `packages/libos/src/wasm_tombstone.rs`：在既有早期 panic hook 中把真实 payload 字节交给 pool Task；仅新增诊断记录，不改变 DEAD 顺序。
- `packages/libos/src/pal/wasm_pool.rs`：仅新增两个诊断函数的 crate 内 re-export。
- unwind 的 `catch_unwind` 路径补取 `String`/`&str` payload，只替换早期 hook 的“消息不可用”占位；静态与动态 payload 均保留。
- `packages/libos/browser/pal-executor.mjs`：从共享 memory 复制诊断字节，并用非 shared 的 `Uint8Array.slice()` 后做严格 UTF-8 解码；随最终 `done` 或 `error` 回执发送 `panicMessage`/`panicMessageTruncated`。hard trap 无 panic 记录时不发送字段。
- `packages/libos/browser/pal-control.mjs`：detached fatal 保留 `executor worker/slot/gen/token`；panic 保留真实 payload，hard trap 明确写 `hard trap` 且不伪造 panic/tombstone。空闲 executor 故障保持原 fatal 路径，不伪造 detached 身份。
- `run.mjs`：提取 `assertChildDeathContract`，恢复真实 payload 与 executor 身份断言，并保留 DEAD 唤醒顺序和 hard trap 负断言。
- README：删除“consumer panic 无 WASM_POOL_FATAL 是阻塞”的失效描述，明确有 join owner 的 consumer panic 不升级整池 fatal，而 detached panic 必须升级并保留诊断。

### 红态

- `red-node.log` / `red-node.exit`：10 项中 5 项按预期失败，失败点分别是 executor 未发送诊断、Control 丢失身份/payload、hard trap 未明确分类。
- `red-browser.log` / `red-browser.exit`：旧 artifact + 新断言 exit 1，首个 mode 0 因缺少真实 executor worker/slot/gen 失败。

### 诊断负控

`child-death-contract.test.mjs` 明确拒绝：

- 最终消息退化为通用 `WASM_POOL_FATAL`；
- 真实 panic payload 被替换成其他错误；
- hard trap 伪造 panic 消息或 `panic tombstone`；
- hard trap 伪造 panic death wake。

`control-diagnostic.test.mjs` 另覆盖 done panic、abort error panic、hard trap、空闲 executor 故障；`executor-diagnostic.test.mjs` 使用 shared memory，覆盖成功/error 回执和 hard trap 无诊断。

## M4 根因与验收

### 根因

既有 `.tmp` PAL artifact 的时间早于当前 `thread.rs`/`pal-control.mjs`，不能作为当前实现证据；且没有当前源码的 PAL 全语义重跑记录。

### 构建与参数

- 固定工具链：`nightly-2026-09-05`。
- 受控 sysroot：`.tmp/ws1h-sysroot`；PAL 构建另由 `build.sh` 创建独立受控 sysroot。
- `CARGO_BUILD_JOBS=16`；PAL 最终构建 `pal-build4.log` exit 0。
- verification-harness 最终构建 `verify-build4.log` exit 0；使用 `--no-opt`。早期 wasm-opt 尝试触发 Binaryen `unimplemented DCE control flow structure`，失败日志保留，未冒充通过。
- Chromium：`157.0.8103.38`（`/snap/bin/chromium`）。
- PAL artifact SHA-256：`1f5057f09baa9096f509269aac4e95fcd7d772498e4b04a80d233c3cfc346bf8`。
- PAL JS SHA-256：`2cb37328f857224b5a4d8051c910e764bae213c4bc00c986cbe3add3e3f42f84`。
- verification WASM SHA-256：`03323ec3d74e38e6feeffb1c146b429c539a56f583603d6c12c3aaca19872ce6`。
- verification JS SHA-256：`25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105`。

### PAL 全语义

- 命令入口：`run-pal-semantics.sh`，外层 `scripts/run-long-validation.mjs 300000`。
- 四 shard 并发，CPU 亲和集分别为 `0,1`、`2,3`、`4,5`、`6,7`。
- 执行 55 个唯一 case、68 个 scenario；case 41/42/43 的全部 sink 变体均包含。
- **排除性能 case 7/52**；除此之外默认语义 case 全执行。
- 四 shard exit codes：`0,0,0,0`；supervisor exit 0。
- 机器可读结果：`pal-semantics-summary-final.json`；原始日志：`pal-semantics-shard-{0..3}.log`。

### 默认浏览器门禁

- 最终日志：`default-gate-final.log`，exit 0。
- child-death 六组结果：`default-gate-final-summary.jsonl`。
- mode 0/1（pending=false/true）均保留 `真实 Worker panic 消息`/`动态 payload` 和真实 executor 身份，join 为 `FACADE_DEAD_PANIC`，DEAD wake 为 `ok`。
- mode 2（pending=false/true）明确为 `hard trap=RuntimeError: unreachable`，join 为 `FACADE_DEAD_HARDTRAP`，无 panic wake。
- join lifecycle、world-stop、watchdog、deferred lifecycle（含 consumer panic 原生 payload 与 survivor）、primary engine/ingress tombstone、owner 终态均通过。

### 其他验证

- `green-node-final.log`：46/46，exit 0。
- `cargo-test.log`：153/153，exit 0；`--test-threads=8`，`CARGO_BUILD_JOBS=16`。
- `diff-check-final.exit`：0。

## 未决问题

1. **独立复核门禁未完成**：当前会话没有可用的 subagent 工具；按用户约束又不能创建 worktree/checkout 来跑受限 Codex reviewer。需要由未实施本改动的 `step/step-5` subagent 审查 `ws1i-full.diff`，重点检查 panic 诊断 ABI、hard trap 分类、消息丢失负控及 M1/M2 行为是否保持不变。
2. `rustfmt --check` 对两个 Rust 文件报告了多处既有格式差异；未做全文件格式化，避免混入无关改动。新增代码沿用该文件现有紧凑风格，编译和测试通过。
3. Vite 既有 `esbuild` unresolved-import 警告与 favicon 404 仍存在，最终门禁不受影响。
4. 最终 owner 实测保留了一个 subsequent `WASM_CONTROL_WORKER_FAILURE`（共享关停期限届满、缺少 quiescence/drain），但首个根因、terminal unknown 和 owner 合同均通过，命令 exit 0；该时序现象未在 WS1i 修改。
