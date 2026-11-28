# Codex 简报：收窄 `join` 契约并修复失败退场路径（2026-11-25）

全部输出中文，专业名词与代码名保持英文。你是实施者，git 写操作由 Claude 做，不派生 subagent。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。

## 0. 背景与 L0/用户决定

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读：
- 第三次复核 `agents/libos-server-decouple-20261122/codex-rereview3-native-pal-20261125.md`（2 项必须修、3 项建议修；证据与探针在 `.tmp/rereview3-native-pal/`，含 `probe.rs`、`interpose-registration.c`、各 `probe-*.log`）
- 第三轮修复报告 `codex-report-fix3-native-pal-20261124.md`

**用户已批准（2026-11-25）**：把 `ports.rs` 中 `RawJoin::join` 的"已退出"明确收窄为"**目标的退出标记（exit marker）已发布，即逻辑完成**"，并在端口注释写清它与"物理回收（OS 线程已可 join）"的区别。理由：glibc 公开接口无法给出与熔断定序的物理退出事件；该口径与 Carbon §3.4 对 WASM Tcb 的"逻辑完成"一致，**Carbon 文档不改**。除这条收窄外，不得改变端口其它承诺。

## 1. 必须修

### 1.1 `join` 终态完全由"退出标记 vs 熔断"的定序决定
当前实现仍在两种探测时机给不同结果（`EBUSY` 分支遇熔断就取消，已可回收则按标记裁定）。目标语义（收窄后）：
- 目标的退出标记（POSIX key 析构里 `0→0` CAS 成功、排在首因之前）已发布 ⇒ 无论 joiner 何时恢复、物理线程是否已回收，`join` 都返回目标的真实结果（含已知本地 `Panicked`）。
- 退出标记未发布或排在首因之后 ⇒ 返回 `WorldAborted`（本地已发布的 panic 仍优先）。
- 结果不得依赖"joiner 恰好在何时探测到 `EBUSY`/已可回收"。需要时可在标记已前置于熔断而物理线程尚未可回收的情形下，**不阻塞等待物理回收**：返回结果，并把仍未回收的 pthread 句柄交给既有的 detach/回收路径（保证资源不泄漏、不二次回收）。你要论证：此时"join 成功则 TLS 析构已完成"这条不变量如何表述（Rust ELF TLS 析构先于 POSIX key 析构，已有证据；较晚 key 的析构与 libc 收尾属于标记之后，明确写入注释与端口文档）。
- 用 `.tmp/rereview3-native-pal/probe.rs` 里复核复现的时序改写为仓库内有界用例（独立进程，`cfg(test)` 钩子，每条 ≤10s）：熔断落在标记之后、物理退出之前，分别在"目标仍在较晚 key 析构中恢复 joiner""目标物理退出后恢复 joiner"两种时机，**结果必须一致**（均为真实结果）；熔断先于标记的对照两种时机均为 `WorldAborted`；后到本地 panic 的既有用例保留。

### 1.2 不可恢复失败的退场不得依赖 stderr
涉及位置：完成字与熔断字双通知失败分支、`pthread_setspecific` 登记失败分支（`native.rs` 约 524、553 行）。要求：
- 先 `eprintln!` 再 `abort()` 的做法改为：诊断写入只用不会 panic 的尽力而为方式（例如直接 `libc::write` 到 fd 2，忽略其错误并在注释写明"诊断为尽力而为，退场不依赖它"——这是唯一允许忽略错误的位置，须逐处注释），然后无条件 `libc::abort()`。stderr 指向 `/dev/full`、已关闭、阻塞管道时，进程都必须在 3 秒内退场且已入队的 `futex_waitv` 等待者不得被留挂。
- 登记失败路径：在终止进程之前，对未移交给 POSIX TSD 的 `Arc` 用 `Arc::from_raw` 恢复所有权并释放（或论证为何进程即将 abort 而无需释放，并写明）；用户入口不得已运行。
- 用复核的 `interpose-registration.c` 与双 `EIO` 注入思路改写成回归用例：正常 stderr 与 stderr→`/dev/full` 各一条，断言退出码与 3 秒内终止。注入只在 `cfg(test)` 或测试专用 LD_PRELOAD 夹具中，不进入非测试构建。

## 2. 建议修（做能做的，其余写明）

1. 只缓存**已成功创建**的 POSIX key；可恢复的初始化失败（如 `EAGAIN`）允许下次 spawn 重试，补一条"耗尽后释放一个 key 再 spawn 成功"的用例（参考 `probe-exhaustion.log`）。在注释登记：多线程 `fork` 后 PAL 状态只保证"直接 exec"的用法。
2. 把后置 POSIX key 析构、stderr 写失败、登记失败、等待字准确检查转为常规回归（见上）。
3. `libc` 依赖若仅供 PAL，可顺手收紧目标条件；改动面大就只登记，不做。
4. 压力超时与平台守卫波动：**不改守卫**，只在报告里复述复核给的登记结论。

## 3. 范围与禁止

只改 `packages/libos/src/pal/` 与 `agents/` 下报告；允许改 `ports.rs` 的 `join` 契约注释（仅上述收窄，其余承诺不动）。`clock.rs`、`generic_library_quality.rs`、`terminology_guard.rs` 的格式化噪声不要动，不要跑 `cargo fmt -p libos`（只对改动文件用 `rustfmt --edition 2024 <文件>`）。不弱化既有断言；musl 排除保持。每处接口/注释契约改动在报告中单列。

## 4. 验收（TDD：红灯日志先保存；日志放 `.tmp/fix4-native-pal/`，不用 `/tmp`、`/dev/shm`）

- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，共享 300000ms deadline）
- `cargo clippy -j 16 -p libos --all-targets`，`src/pal/` 零告警
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`（不放宽预算；超时则保留进程状态与 `/proc/pressure/io` 并如实写）
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/fix4-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥300 轮（16 线程）与 ≥60 轮（64 线程）；**任何一轮失败或超时都保留逐轮日志，不得只报汇总**。
- 开始与结束记录 `uptime` 与 `/proc/pressure/io`；机器不独占，勿占满。

## 5. 报告

写到 `agents/libos-server-decouple-20261122/codex-report-fix4-native-pal-20261125.md`：先结论（两项必须修逐项 已修/部分/未修，剩余窗口如有则写明大小与可观测性），红绿日志链接，验收表（未运行的写"未运行"与原因），接口/契约注释改动清单，遗留问题，完整 diff 路径。**不要自称"复核通过"**。尽早落盘，每完成一项追加结论。

## 6. 硬性规则

不静默吞错（上文 1.2 的尽力而为诊断写入是唯一例外且须注释）；不用 `nohup`、`setsid`、`&`；产物放 worktree 的 `.tmp/`；任一步 30 分钟无进展停下写清卡点；同一处连续失败两次即停并写报告。
