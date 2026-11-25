# Codex 简报：致命路径彻底脱离继承 stderr（2026-11-25）

全部输出中文，专业名词与代码名保持英文。你是实施者，git 写操作由 Claude 做，不派生 subagent。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。

## 0. 背景

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读第四次复核 `agents/libos-server-decouple-20261122/codex-rereview4-native-pal-20261125.md`（1 项必须修、2 项建议修）与第四轮修复报告 `codex-report-fix4-native-pal-20261125.md`。证据在 `.tmp/rereview4-native-pal/`（`trace-certified-double-wake.*`、`trace-certified-registration.*`、`probe-summary.log`、`interpose.c`、`probe.rs`）。

**复核结论**：`退出标记定序`已修好，不要动。唯一阻塞：双通知失败与 key 登记失败的致命路径仍同步依赖继承的 stderr。`native.rs` 约 495–526、599–605、635–640 的诊断写入用 `send(MSG_DONTWAIT)` 与 `vmsplice(SPLICE_F_NONBLOCK)`；管道有剩余容量但读端持有 pipe mutex 时，`vmsplice` 仍会在检查空间前等锁，实测 >3 秒后才 `SIGABRT`，已入队 joiner 被留挂。

**L0 决定（采用复核建议）**：致命路径**不再向继承的 fd 写任何诊断**。顺序固定为：① 发布预分配的故障状态（已有的 `FAULT_WORD` 根因与槽，无分配、无锁、无阻塞系统调用），并唤醒已入队等待者；② 直接 `libc::abort()`。需要保留诊断信息时，只写进进程内预分配的静态缓冲区（例如固定大小的 `static` 诊断记录，含线程 ID、errno、失败操作的静态标识），由宿主的 core dump/调试器或测试观察者读取，**不得**向 fd 1/2 或任何可能阻塞的描述符写。**删除** `send`/`vmsplice`/fd 复制的整套诊断助手及其 `unsafe`，除非你能证明保留它的某个子集在"读端持锁"下也严格不阻塞（若如此请给证据，默认删除）。

## 1. 必须做（TDD：先红灯并保存日志，再实现，再绿灯）

1. 先把"读端持有 pipe mutex"的复核复现改写成仓库内有界用例（独立进程；用复核的 `interpose.c`/`probe.rs` 思路：让父进程或夹具持有 stderr 管道读端并制造持锁，或在子进程内用 `cfg(test)` 钩子模拟诊断写入卡住）：双通知失败与登记失败各一条，断言进程在 3 秒内 `SIGABRT` 且已入队的 `futex_waitv` 等待者被唤醒（不被留挂）。红灯日志保存。保留第四轮原有 8 例（普通管道、`/dev/full`、关闭 fd 2、满阻塞管道）并保证仍通过。
2. 实现上述致命路径改造。登记失败路径保持"恢复并释放未移交给 POSIX TSD 的 `Arc`、用户入口未运行"。
3. 若静态诊断记录被采用：写清它的内存序、线程安全（多线程同时致命时只保证首个完整）、容量上限与可观测方式；`cfg(test)` 之外不得引入测试钩子残留。
4. **建议项 1**（文档）：`ports.rs` 的 `join` 注释明确"先熔断后才比较退出标记；健康路径不返回 `WorldAborted`，仍等待物理回收"，并在 `native.rs` 完成槽注释登记"持有者被宿主暂停时 joiner 需等它释放锁，进展无墙钟上界"。只改注释，不改承诺。
5. **建议项 2**（登记，不改）：平台守卫 `scripts/libos-platform-boundary.test.mjs` 的超时缺陷本轮**不修改**，只在报告中复述复核给的证据与改进方向（分阶段采样、减少重复遍历、有界并发、case 超时对齐 10 s）。

## 2. 范围与禁止

只改 `packages/libos/src/pal/` 与 `agents/` 下报告。`clock.rs`、`generic_library_quality.rs`、`terminology_guard.rs` 的格式化噪声不要动，不要跑 `cargo fmt -p libos`（只对改动文件用 `rustfmt --edition 2024 <文件>`）。不改端口承诺（除建议项 1 的措辞澄清）、不弱化既有断言、musl 排除保持。每处接口/注释契约改动在报告中单列。

## 3. 验收（日志放 `.tmp/fix5-native-pal/`，不用 `/tmp`、`/dev/shm`）

- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，共享 300000ms deadline）
- `cargo clippy -j 16 -p libos --all-targets`，`src/pal/` 零告警
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`（不放宽预算；超时则保留进程状态与 `/proc/pressure/io` 并如实写）
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/fix5-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥300 轮（16 线程）与 ≥60 轮（64 线程），任何失败或超时保留逐轮日志。
- 开始与结束记录 `uptime` 与 `/proc/pressure/io`；机器不独占，勿占满。

## 4. 报告

写到 `agents/libos-server-decouple-20261122/codex-report-fix5-native-pal-20261125.md`：先结论（必须修 已修/部分/未修），红绿日志链接，验收表（未运行的写"未运行"与原因），接口/注释改动清单，遗留问题，完整 diff 路径。**不要自称"复核通过"**。尽早落盘，每完成一项追加结论。

## 5. 硬性规则

不静默吞错；不用 `nohup`、`setsid`、`&`；产物放 worktree 的 `.tmp/`；任一步 30 分钟无进展停下写清卡点；同一处连续失败两次即停并写报告。
