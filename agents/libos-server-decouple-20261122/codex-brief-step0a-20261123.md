# Codex 简报：LibOS Step 0a 机制小样（弹性 Worker 池 + pthread 门面，2026-11-23）

全部输出用中文，专业名词和代码名保留英文。你是**实施者**。git 写操作（commit、push、branch）一律由 Claude 来做，你不做。

## 0. 背景

用户已采纳 Carbon 全新设计方案 A，详见 `/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/agy-carbon-greenfield-20261123.md`（必读 §1.2、§3、§4.2、§5.1）。门禁见同目录的 `direction-carbon-greenfield-20261123.md`。

Step 0 拆成两段：0a 测机制，结论是"可行 / 不可行"；0b 测性能。**本简报只做 0a**。0b 在 0a 通过后另发。

本小样**零业务依赖**，不 import `packages/*` 或 `apps/*`，也不改它们。它的目的是判定 Carbon 设计里几项未确认的机制在现锁工具链上能否成立。

## 1. 工作位置与范围

- worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123`（分支 `spike/libos-step0-20261123`，你独占）。
- 代码只写在 `spikes/libos-step0/`，做成独立 crate（自带 `[workspace]`，不加入根 workspace）。
- 产物、日志、Chromium profile 一律放 `.tmp/libos-step0-20261123/`（位于 worktree 内）。**禁止用 `/tmp`、`/dev/shm`、内存盘**。Chromium 的 SingletonSocket 路径过长时，沿用 worker-count 实验的 `/proc/<pid>/fd/<fd>` 短路径办法。
- 只读参考：仓库其余部分，以及 `/data1/baiyifan/workplace/stock_market_game/.worktree/endtoend-smoke-20261122/.tmp/worker-count-20261123/`（`probe.mjs`、`chromium-taskset.sh`、`coordinator.js`、`verify-launch.mjs`）。

## 2. 工具链（硬约束，不得替换）

- WASM 端：`RUSTUP_TOOLCHAIN=nightly-2026-09-05`，`-Zbuild-std=core,std`，`wasm-bindgen = "=0.2.93"`，CLI 版本必须一致。rustflags 照抄 `/data1/baiyifan/workplace/stock_market_game/apps/web-wasm/.cargo/config.toml`：`+atomics,+bulk-memory,+mutable-globals`、`panic=abort`、`--import-memory --shared-memory --max-memory`，以及那一串 `--export=`。该文件的注释写明了 threads-xform 的产物语义：每个实例自动 malloc 独立的栈和 TLS，并设置 `__stack_pointer` 和 `__tls_base`。**先验证这一点，不要先自己写 `global_asm!` 引导**。只有实测发现踩栈时，才尝试裸入口，并记录 `global_asm!` 或 naked 函数在这条 nightly 上能否用。
- Native 端：stable 1.96.1（仓库 `rust-toolchain.toml`）。
- 浏览器：`$HOME/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`，用 Playwright 1.63.0 headless 启动，经 taskset wrapper 绑 16 个空闲逻辑核。选核方法、COOP/COEP 静态服务、`--disable-dev-shm-usage` 全部照 worker-count 实验的 `probe.mjs` 做。

## 3. 要实现的最小原型（约 500–900 LoC，Rust + 少量 JS 宿主）

按 Carbon §3 实现最小可用版本即可，不追求完整：

1. **`Tcb`**：每次 spawn 一个 `Arc<Tcb>`。`state: AtomicU32`（取值 `Queued→Running→Completed|Aborted`，同时作 join 的 futex 地址），另有 output 槽和 `id: NonZeroU64`（全局递增）。
2. **`WorkerSlot` 表**：放在共享内存里。字段有 `doorbell: AtomicU32`（`IdleSleeping/AssignedReady/Retiring/Poisoned`）、`direct_tcb`、`active_tcb`。另有 `IdleStack`（带 ABA 序号的 Treiber 栈，用 `AtomicU64`）和 `PendingQueue`，入队后做 Dekker 二次检查。
3. **JS `WorkerPoolHost`（主线程）**：启动时预热 C=16 个 Worker，每个都传同一个 module 和 memory。收到 Worker 经 `MessagePort` 发来的 `GrowTo(n)` 后补齐缺口。主线程**永不**调用 `Atomics.wait`。
4. **`spawn` / `join` / detach（drop handle）**，在 Worker 内调用。有空闲 Worker 就直传；没有就入 `PendingQueue`，并发 `GrowTo`，然后立即返回。
5. **`PhaseBarrier`**：协调者 `start_phase` 时 `wake_all`，最后完成的 worker `wake_one` 协调者。实现 `FAULT_BIT`。
6. **Fault 路径**：JS Worker 外层 `try/catch` 捕获 `WebAssembly.RuntimeError`，然后调用一个导出函数：置全局 fault 标志、把 `active_tcb` 置为 `Aborted`、对 Tcb 和屏障 `wake_all`，并把该 slot 标为 `Poisoned`、不再复用。记录这个恢复函数被调用时用的是哪块栈。
7. **栈 canary**：每个 Worker 栈底写入 64B 魔数，线程闭包退出时校验。

Native 端同一套 API 只需直通 `std::thread`，用来做语义对照。

## 4. 必过用例（每条 ≤10s；每条写成独立测试或独立页面场景；先写失败的断言再实现）

| # | 用例 | 判定 | 对应门禁 |
|---|---|---|---|
| A1 | 预热 16 个 → 1000 次 spawn+join（串行和 16 并发各一轮） | Worker 总数保持 16；1000 个 Tcb 全部 Completed；canary 零损坏；Tcb 释放计数 = 1000 | 基本复用 |
| A2 | 一个 Root Worker 连续 spawn 102 个阻塞线程（都 `wait` 在同一个屏障上），**spawn 完后不返回事件循环，立刻**阻塞在屏障上 | 102 个都到位，屏障放行；记录从第 17 个 spawn 到全部到位的耗时；Worker 总数 ≥103 | Emscripten 第 17 线程卡死问题 / G3 |
| A3 | 同 A2，但主线程在扩池期间跑 50ms、200ms 两档同步忙循环 | 记录扩池完成时间相对忙循环结束点的延迟；不得死锁 | G3 |
| A4 | **TLS 污染**：逻辑线程 A 故意弄脏 ① std `thread_local!` 的 Cell，② `std::thread::current()` 缓存（若可用），③ 一次被捕获的 panic 后 `std::thread::panicking()` 和 `Mutex` poison 相关的 panic count（在 panic=abort 下如果不可测，就如实写"不可测"及原因），④ 任一 wasm-bindgen 的 thread-local（如 externref 表 / `__wbindgen_malloc` 相关，能找到哪个就测哪个，找不到写明）。之后在**同一个 Worker** 上跑逻辑线程 B，检查 B 看到了什么 | 逐项列出"B 看到 A 的残留：是/否"。这是观测，不要求全否；但不允许跳过不写 | G2 |
| A5 | `libos` 自带的 `LocalKey` 挂在 Tcb 上，析构器注册在 TlsTable | 1000 次复用中析构执行 1000 次，逆序执行 | G2 |
| A6 | 引导栈：16 个 Worker 同时 instantiate，每个立刻在自己的栈上写入并校验 1MiB 图案 | 零交叉损坏；记录每个实例的 `__stack_pointer` 初值和 `__tls_base`，确认互不相同 | G4 |
| A7 | 故障扇出：102 个线程在屏障上，其中 1 个执行 `core::arch::wasm32::unreachable()` | 其余 101 个和协调者的 join 在 ≤100ms 内拿到结构化 Aborted；该 slot 是 Poisoned；池计数无泄漏 | Fault Port |
| A8 | 缩容：把溢出 Worker 的 TTL 设为 300ms，空闲后应回到 16 个；TTL 到期与新 spawn 竞态 1000 次 | 零任务丢失，零死锁 | 缩容 CAS |
| A9 | 主线程负向用例：在主线程调用 join 和 futex wait | 返回结构化错误，不抛未捕获的 `TypeError` | Futex Port |
| N1–N9 | Native 端用同一组 API 跑 A1/A2/A5/A7（Native 下的 trap 用 panic 和 `catch_unwind` 模拟）/A8 的语义对照 | 语义一致 | 契约对照 |

## 5. 验收命令与证据

- 一条总入口命令，例如 `node spikes/libos-step0/run-0a.mjs`，由进程外 deadline supervisor 包裹：每个 case 10000ms，整批共享 300000ms，末尾 1000ms 留作清理。单测部分另用 `cargo test`（Native），每条 ≤10s，多线程并行。
- 报告写到 `agents/libos-server-decouple-20261122/codex-report-step0a-20261123.md`（worktree 内）。**先写结论**：逐条列出 A1–A9 和 N 组的"通过 / 不通过 / 不可测"。再给每条的原始证据链接（`.tmp/libos-step0-20261123/` 下的日志、JSON）。最后专门写一节，逐项回答 G2、G3、G4 的观测结果。
- 实际用到的选核、Chromium argv、工具链版本（`rustc -V`、`wasm-bindgen -V`）都要落盘。

## 6. 硬性规则

- TDD：先写失败的用例，再写实现。不得为了通过而弱化断言。失败就如实写失败。
- 不静默吞错：JS 里不许有空 `catch`，所有错误都结构化上报。
- `cargo fmt`；不改 `spikes/libos-step0/` 以外的任何源码。
- 不要用 `nohup`、`setsid`、`&` 起后台进程。需要断连后继续的长实验，用 `/data1/baiyifan/workplace/isla-runner/scripts/run_detached.py`。
- 这是机制验证，**不要**报告性能结论；A2/A3 的耗时只作观测记录，标"非正式"。
- 不派生任何 subagent。worktree 内 AGENTS.md 的模型条款是旧提交版本，与本任务无关，忽略即可。
- 任意一步 30 分钟没有进展，就停下，把卡点写进报告，然后结束回合。遇到工具链硬阻塞（例如 0.2.93 无法生成多实例 Worker），这本身就是一个有效结论，写清楚最小复现后结束回合，不要换工具链绕过去。
