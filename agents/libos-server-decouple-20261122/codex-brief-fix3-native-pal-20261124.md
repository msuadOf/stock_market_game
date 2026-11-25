# Codex 简报：收口 `join` 的物理退出竞态并补齐验收（2026-11-24）

全部输出中文，专业名词与代码名保持英文。你是实施者，git 写操作由 Claude 做，不派生 subagent。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。

## 0. 背景

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读：
- 第二次复核 `agents/libos-server-decouple-20261122/codex-rereview-native-pal-20261124.md`（必须修 2）
- 上一轮修复报告 `codex-report-fix2-native-pal-20261124.md`（"部分修复"一栏与"接口与行为"第一条）
- 原始复现夹具 `.tmp/rereview-native-pal/repro.rs`（`abort_before_target_exit_during_join`，约第 181 行）与对应日志

**遗留缺口**：joiner 暂停在**首次**进入 `pthread_tryjoin_np` 之前，此时熔断（`report`）与目标线程的物理退出（含 TLS 析构）**都**发生在 joiner 恢复之前，恢复后 `join` 返回 `Ok(())`。端口承诺是"按熔断时宿主状态决定"：熔断发生时目标若尚未退出，应返回 `WorldAborted`。反向的窗口（已有 `EBUSY` 观测后，退出与熔断落在两个观测点之间）也无法还原先后。

L0 的约束：**只改实现，不改 `ports.rs` 的承诺与 Carbon §3.4**；只在 `packages/libos/src/pal/` 内改；复杂度要最小。

## 1. 目标

让 `join` 的结果由"熔断发布时刻目标是否已完成"这一**事实**决定，而不是由 joiner 何时被调度到探测点决定。方向（由你评估，择优并写明理由；不满意可另提）：

- **退出时打戳**：目标线程在"宿主已完成"这一最晚可控点（TLS 析构之后，若做不到就写明能做到的最晚点及与物理退出的差距）把一个单调序号写入自己的 `ExitState`，序号取自与熔断发布共用的全局单调计数（`report` 的 CAS 发布同时取同一计数的序号）。`join` 比较"目标退出序号"与"熔断序号"：目标序号更小（先退出）→ 返回真实结果；否则 → `WorldAborted`。要论证：序号读取与发布的内存序、两者共用计数的原子性、TLS 析构之后再打戳是否仍可行（std 线程入口之后无用户代码可运行时的替代办法，例如把打戳放进最后注册的 TLS 析构，需实测 glibc 的析构顺序）。
- 若打戳无法覆盖到物理退出本身，必须诚实写明剩余窗口大小与是否仍可观测，并给出一个"可证明的上界"版本的规格（例如以 TLS 析构完成为"已退出"，把此定义写进注释与报告）。**不得为了让测试变绿而把窗口说成不存在**。

## 2. 必须做（TDD：先红灯并保存日志，再实现，再绿灯）

1. 把 `.tmp/rereview-native-pal/repro.rs` 里复核复现的两个顺序改写成仓库内有界用例（独立进程，因为熔断是进程级锁存；每条 ≤10s，用 `#[cfg(test)]` 钩子在 joiner 首次进入 `tryjoin` 前暂停）：
   - A：joiner 暂停 → 熔断 → 目标退出 → 恢复 joiner，期望 `WorldAborted`（红灯：现为 `Ok(())`）。
   - B：joiner 暂停 → 目标退出 → 熔断 → 恢复 joiner，期望真实结果 `Ok(())`。
   - C：已有 `EBUSY` 观测之后，退出与熔断落在两个观测点之间的两种先后，各一条（用钩子卡在观测点之间）。
   原有 26 条用例全部保留，不弱化。
2. 钩子只在 `cfg(test)` 下存在，非测试构建零残留；新增原子计数不得引入热路径分配或阻塞。
3. 注释写明："已退出"的确切定义、序号的内存序、与端口承诺的对应关系、剩余窗口（若有）。

## 3. 补齐上一轮没跑的验收（日志放 `.tmp/fix3-native-pal/`，不用 `/tmp`、`/dev/shm`）

- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，共享 300000ms deadline）
- `cargo clippy -j 16 -p libos --all-targets`，`src/pal/` 零告警
- 平台守卫：`node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`。L0 实测它在当前高 I/O 负载下耗时约 22 秒（CPU 仅 0.5 秒，疑似等待文件系统），在 10s 预算下超时；之前轻载时 3/3 通过。**不得放宽 10s 预算**。请记录同时刻 `/proc/pressure/io`，必要时用 `strace -c`/`perf` 或计时日志定位它的时间花在哪个文件遍历上；若是该测试本身遍历范围过大，登记为独立问题，**本轮不改守卫**，只在报告写明证据。
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/fix3-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥300 轮（`--test-threads=16`）与 60 轮（`--test-threads=64`），统计失败数。
- 开始与结束各记录 `uptime` 与 `/proc/pressure/io`；机器并非独占，勿占满。

## 4. 范围与禁止

只改 `packages/libos/src/pal/` 与 `agents/` 下报告。`clock.rs`、`generic_library_quality.rs`、`terminology_guard.rs` 的格式化噪声不要动，也不要跑 `cargo fmt -p libos`（只对改动文件用 `rustfmt --edition 2024 <文件>`）。不改 `ports.rs` 的承诺、不弱化既有断言、musl 排除保持不变。

## 5. 报告

写到 `agents/libos-server-decouple-20261122/codex-report-fix3-native-pal-20261124.md`：先结论（竞态已关闭 / 部分关闭并写出剩余窗口 / 未能关闭），红绿日志链接，验收表（逐条给结果与退出码，没跑的写"未运行"与原因），接口与行为改动，遗留问题，完整 diff 路径。**不要自称"复核通过"**，独立复核由我另派。尽早落盘，每完成一项追加结论。

## 6. 硬性规则

不静默吞错；不用 `nohup`、`setsid`、`&`；产物放 worktree 的 `.tmp/`；任一步 30 分钟无进展停下写清卡点；同一处连续失败两次即停并写报告。
