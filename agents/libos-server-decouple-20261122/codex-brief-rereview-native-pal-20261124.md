# Codex 简报：Native PAL 修复后的第二次独立复核（2026-11-24）

全部输出中文，专业名词与代码名保持英文。**你是复核者，不是实施者，也不是上一轮复核者的下级**：只允许新建下面指定的报告和 `.tmp/rereview-native-pal/` 下的日志；不得修改源码、测试、Cargo 文件、文档。不派生 subagent。git 写操作由 Claude 做。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。**本任务不是只读沙箱**，必须真的写出报告和日志；若写入失败，立即停下并写明，不要把正文只留在对话里。

## 0. 对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读：
- 上一轮复核 `agents/libos-server-decouple-20261122/codex-review-native-pal-20261124.md`（5 项必须修、4 项建议修）
- 本轮修复报告 `agents/libos-server-decouple-20261122/codex-report-fix-native-pal-20261124.md`
- 修复简报 `codex-brief-fix-native-pal-20261124.md`
- 本轮 diff：`.tmp/fix-native-pal/implementation.diff`

范围：`packages/libos/src/pal/{mod,ports,native,wasm_pool,contract_tests}.rs`、`lib.rs`、`Cargo.toml`、两个 `Cargo.lock`。三个仅格式化的文件（`clock.rs`、`generic_library_quality.rs`、`terminology_guard.rs`）不属本批。

## 1. 必答问题（"是 / 否 / 不确定"加证据）

1. **上一轮 5 项必须修是否都真修好了**：逐项验证，不采信修复报告。对熔断打断 `sleep`/`join`、并发 `report` 窗口，**自己写反例**（落在 `.tmp/rereview-native-pal/` 的临时测试或脚本，不进仓库）再跑，附日志。
2. **新引入的复杂度是否合理**：本轮 `native.rs` 约 588 行，新增了 `futex_waitv`、`pthread_tryjoin_np`、512 KiB 静态根因槽、旧内核 ENOSYS 回退等。逐一判断：是否为满足熔断契约所必需？是否有更小的做法？这些是否引入新的不安全点（`unsafe` 的前置条件、与 std 内部结构耦合、对 glibc/musl/旧内核的假设）？每个 `unsafe` 块是否有成立的 SAFETY 论证？
3. **`pthread_tryjoin_np` 接管 std 句柄**：这是否依赖 std 未公开的内部布局或 `JoinHandle` 的私有表示？在 Rust 1.96.1 与 libc 0.2.186 下是否成立？musl 目标是否有该符号？若不成立，指出范围。
4. **接口改动的合理性**：`SleepFailure`、`RawJoinFailure::WorldAborted`、`fault_word` 被替换为 `wait_while_healthy`。这些改动与 Carbon §3.4 语义矩阵、与后续 WASM 端口（`Atomics.wait` 可等多个地址吗？）是否冲突？`wait_while_healthy` 在 WASM 上能否实现，还是把 Native 的 `futex_waitv` 能力错误地写进了端口契约？
5. **测试是否测到真目标**：新增的 `/proc/self/task/<tid>/syscall` 确认等待者入队的做法是否可靠、是否易碎（权限、内核配置、容器）？失败时能否清理？暂停点钩子是否只在 `cfg(test)` 下存在，非测试构建里是否有残留？既有断言是否被弱化（对照 `.tmp/step1-native-pal/*.before.*` 与上一轮报告）？
6. **大 A 语义与范围**：是否触及交易、撮合、结算、存档语义？是否有顺手加入的东西？
7. **遗留项是否诚实标注**：aarch64 未原生实跑、macOS/Windows/32 位 Linux/Browser 未覆盖、接线前问题清单，报告中是否准确。

## 2. 亲自运行并附原始日志（日志放 `.tmp/rereview-native-pal/`，不用 `/tmp`、`/dev/shm`）

- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（全量，长验收 300 s 总 deadline）
- `cargo clippy -j 16 -p libos --all-targets`，重点 `src/pal/`
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/rereview-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 **至少 300 轮**（`--test-threads=16`，另做一组 `--test-threads=64` 的过载轮次），统计失败数；有失败则保留日志并给复现办法。
- 对 `native.rs` 里依赖 `/proc` 的测试，在受限环境下检查行为：例如 `unshare`/受限权限不可用时就如实写"未能验证"，不要编造。
- 不要占满机器；本轮同时有别的任务在跑，记录开始时的 `uptime` 与 `/proc/pressure/io`。

## 3. 报告

写到 `agents/libos-server-decouple-20261122/codex-rereview-native-pal-20261124.md`。**先写结论**，分"必须修 / 建议修 / 可接受"三档，每条给文件、行号、失败场景、建议修法；没有发现就写"未发现"。最后给"可否合并"：可以 / 修完必须项后可以 / 不可以，附理由。

## 4. 硬性规则

不静默吞错，不确定处标"未确认"，不编造行号与结果；不用 `nohup`、`setsid`、`&`；任一步 30 分钟无进展停下写清卡点。
