# Codex 简报：去掉完成通知可恢复分支里的 stderr 输出（2026-11-25）

全部输出中文，专业名词与代码名保持英文。你是实施者，git 写操作由 Claude 做，不派生 subagent。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。

## 0. 背景

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读第五次复核草稿 `agents/libos-server-decouple-20261122/codex-rereview5-native-pal-20261125.md`（"必须修 1"，以及建议修 2–4；探针与日志在 `.tmp/rereview5-native-pal/`，`probe.rs`、`interpose.c`、`probe-single-*.log`）与第五轮报告 `codex-report-fix5-native-pal-20261125.md`。

## 1. 必须做（TDD：先红灯并保存日志，再实现，再绿灯）

1. **去掉 `packages/libos/src/pal/native.rs` 约第 648 行的 `eprintln!`**（完成通知的 `FUTEX_WAKE_PRIVATE` 单次失败、熔断唤醒成功的可恢复分支）。该分支不得再向 fd 1/2 或任何可能阻塞的描述符输出；改为：熔断已发布（根因含失败 errno 的结构化信息）、正常写入完成槽、线程正常退出。需要保留原始 errno 时，写进已有的结构化根因或进程内预分配的静态记录，由不在退场路径上的读取者消费。
2. 先写红灯用例（独立进程，`cfg(test)` 观察点；沿用复核的做法）：
   - stderr = `/dev/full`：旧实现下目标线程因 `eprintln!` 二次 panic、完成槽没写上；新实现要求目标线程正常写槽、物理退出、没有二次 panic。
   - stderr = 读端持有 pipe mutex 的管道（沿用 `fatal_tests.rs` 的持锁夹具）：旧实现下目标线程卡在 `write(2, …)`、TLS 析构与 POSIX key 退出标记被推迟；新实现要求目标线程不被 stderr 拖住、在 3 秒内完成退出回调并物理退出，两个已入队 joiner 仍返回同一 `WorldAborted`，detach 路径正常。
   - 保留并通过第五轮全部既有用例（含 8 条原退场用例与 2 条持锁用例）。
3. 全局检查 `native.rs` 在生产（非 `cfg(test)`）路径上是否还有其他 `eprintln!`/`println!`/`write` 到可能阻塞的描述符；有则一并移除并列入报告；无则在报告里附 `grep` 结果。

## 2. 建议修（做能做的，其余写明）

1. `FATAL_DIAGNOSTIC`（`native.rs` 约 27–29 行）注释：把"首个"改成"首个成功发布该槽的致命线程"，注明其顺序可与全局首因、实际发出 `SIGABRT` 的线程不同；写清解码约定（0 值缺席、TID 0 未知、唤醒 errno 0 表示初次成功、重试成功仍保留第一次唤醒的错误）与字节序/整字读取要求。
2. 平台门控（`mod.rs`）注释写明 `abort()` 不冲刷 stdio 依赖 glibc ≥ 2.27，登记最低 glibc 版本；若门控可用 `target_env`/特性做版本约束则不做，只登记。
3. `ports.rs` 的 `RawJoin::join` 注释把第 187–189 行合并为同一段"Native 专属说明"（物理回收、POSIX key、libc 收尾），不改承诺。
4. 新增持锁用例里较宽的 `sock/unix` 字符串判定，与 `splice` 的 syscall、fd 校验联合使用。

## 3. 范围与禁止

只改 `packages/libos/src/pal/` 与 `agents/` 下报告。`clock.rs`、`generic_library_quality.rs`、`terminology_guard.rs` 的格式化噪声不要动，不要跑 `cargo fmt -p libos`（只对改动文件用 `rustfmt --edition 2024 <文件>`）。不改端口承诺（除建议项 3 的措辞整理）、不弱化既有断言、musl 排除保持。平台守卫测试 `scripts/libos-platform-boundary.test.mjs` 不修改。

## 4. 验收（日志放 `.tmp/fix6-native-pal/`，不用 `/tmp`、`/dev/shm`）

- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，共享 300000ms deadline）
- `cargo clippy -j 16 -p libos --all-targets`，`src/pal/` 零告警
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`（不放宽预算；超时则保留进程状态与 `/proc/pressure/io` 并如实写）
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/fix6-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥300 轮（16 线程）与 ≥60 轮（64 线程）。**每一轮都要有可核对的通过记录**（逐轮日志，编号连续，含通过条数与退出码）；批次若触及共享时限，不要拼接，调小并发或分批并明确分批边界，保证一次批次内完成或各批次均完整。
- 开始与结束记录 `uptime` 与 `/proc/pressure/io`；机器不独占，勿占满。

## 5. 报告

写到 `agents/libos-server-decouple-20261122/codex-report-fix6-native-pal-20261125.md`：先结论（必须修 已修/部分/未修），红绿日志链接，验收表（未运行的写"未运行"与原因），接口/注释改动清单，遗留问题，完整 diff 路径。**不要自称"复核通过"**。尽早落盘，每完成一项追加结论。

## 6. 硬性规则

不静默吞错；不用 `nohup`、`setsid`、`&`；产物放 worktree 的 `.tmp/`；任一步 30 分钟无进展停下写清卡点；同一处连续失败两次即停并写报告。
