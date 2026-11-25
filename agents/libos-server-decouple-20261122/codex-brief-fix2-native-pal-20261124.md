# Codex 简报：修复 Native PAL 第二次复核的 3 项必须修（2026-11-24）

全部输出中文，专业名词与代码名保持英文。你是实施者，git 写操作由 Claude 做，不派生 subagent。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。

## 0. 背景

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读：
- 第二次复核 `agents/libos-server-decouple-20261122/codex-rereview-native-pal-20261124.md`（下称"复核"）
- 上一轮修复报告 `codex-report-fix-native-pal-20261124.md`
- 复核的复现产物 `.tmp/rereview-native-pal/`（`repro.rs`、`repro-completion-standalone.rs`、各 `repro-*.log`、`tryjoin-*.log`），可作为红灯用例的起点，复制进仓库测试时要改成合规的有界用例。

L0 已决定：
- **musl 先排除**：Native 后端限定 `target_os = "linux"` + 64 位 + `target_env = "gnu"`；musl 与其它 libc 走"未实现"（编译期明确拒绝或不编译该后端及其契约测试），写明依据（musl 1.2.5 `pthread_tryjoin_np` 在目标已进入 `SYS_exit` 但未退出时阻塞约 699 ms，`pthread_detach` 在退出竞态下可能走 join；glibc 2.43 实测 0 ms 返回 `EBUSY`）。
- **`join` 终态优先级：只改实现，不改 `ports.rs` 的端口语义与 Carbon §3.4**。端口注释若需澄清可补，但不得改变承诺。

## 1. 必须修（TDD：先写红灯并保存日志，再实现，再保存绿灯日志）

1. **musl 排除**。改 `mod.rs` 的后端条件与 `contract_tests` 条件，使 musl/其它 libc 不编译 Native 后端，并在注释登记"待补后端"。验证：glibc 目标全部用例仍通过；若本机已装 musl 目标则 `cargo check` 确认被排除且无 `todo!()` 进入；未装则如实写"未验证"。
2. **`join` 终态优先级**（实现层）。需满足：
   - 目标线程已完成（含 TLS 析构完成）时，`join` 返回其真实结果，不被后来的熔断覆盖；这一点现状已满足，保留。
   - 熔断发生在目标未退出期间：`join` 返回 `WorldAborted`，即使之后目标退出、joiner 才恢复运行。**用与端口"按熔断时宿主状态决定"一致的方式实现**：joiner 进入判定时，若熔断已锁存且目标尚未完成，则返回 `WorldAborted`，不得因"之后目标退出"回头改判为 `Ok(())`。给出你对"熔断时刻"的明确定义（例如以熔断字读到的时刻为准，并在 `join` 内只读一次快照再决定），并写入注释。
   - 目标已报告自己 panic 但仍在析构 payload：`join` 必须保留该**本地 panic**（返回 `Panicked`），不得被其它线程的 `WorldAborted` 覆盖。给本地终态与全局取消明确的发布与观察顺序（例如目标先发布"本地 panic"标志再做可能阻塞的析构，`join` 先看该标志）。
   - 测试：两种先后顺序（先熔断后目标退出、先目标退出后熔断）与后到 panic，各一条有界用例（独立进程，因为熔断是进程级锁存；每条 ≤10s）。
3. **完成通知 panic 不得报成功**。目标线程完成发布路径里 `FUTEX_WAKE_PRIVATE` 异常（受控注入 `EIO`）时：不得让 `join` 返回 `Ok(())`、`poll=None`。要求：保留 std 的真实线程结果（panic 要能被观察到），或把不可恢复的通知故障明确升级为可观测终态（`report` 为平台故障），并证明已睡眠的 waiter 能退场。注入方式用 `#[cfg(test)]` 钩子，不得进入非测试构建。测试用例同样有界、独立进程。

## 2. 建议修（能做的做，做不到写清）

- procfs 探测失败：先做能力探测，保留失败 errno，统一收尾路径（放行 gate、回收、报告），权限错误不得在放行前直接 panic。
- `is_finished` 文档区分"入口完成"与"宿主退出"；栈大小对齐后溢出被 PAL 拒绝的情形，诊断反映实际拒绝来源（不要标成 `HostRefused`，或明确说明）。
- 根因槽 512 KiB：**本轮不改**，只在报告里说明是否需要缩小及理由。

## 3. 范围与禁止

只改 `packages/libos/src/pal/` 与 `agents/` 下报告；`Cargo` 文件无需变动。`clock.rs`、`generic_library_quality.rs`、`terminology_guard.rs` 的格式化噪声不要动，也不要跑 `cargo fmt -p libos`（只对改动文件用 `rustfmt --edition 2024 <文件>`）。不改 `ports.rs` 的承诺。不弱化既有断言。

## 4. 验收（日志放 `.tmp/fix2-native-pal/`，不用 `/tmp`、`/dev/shm`）

- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，共享 300000ms deadline）
- `cargo clippy -j 16 -p libos --all-targets`，`src/pal/` 零告警
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/fix2-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥300 轮（`--test-threads=16`）与 60 轮（`--test-threads=64`），统计失败数。
- 记录开始时的 `uptime` 与 `/proc/pressure/io`；机器并非独占，勿占满。

## 5. 报告

写到 `agents/libos-server-decouple-20261122/codex-report-fix2-native-pal-20261124.md`：先结论（3 项逐项已修/部分/未修，红绿日志链接），再列接口与行为改动、遗留问题、完整 diff 路径。**不要自称"复核通过"**。

## 6. 硬性规则

不静默吞错；不用 `nohup`、`setsid`、`&`；产物放 worktree 的 `.tmp/`；任一步 30 分钟无进展停下写清卡点；同一处连续失败两次即停并写报告。尽早落盘报告，每完成一项就追加结论。
