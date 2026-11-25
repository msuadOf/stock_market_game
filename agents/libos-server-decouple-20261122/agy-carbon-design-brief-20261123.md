# AGY Carbon 设计简报：LibOS 线程池与 pthread 形态 spawn（2026-11-23）

所有输出用中文，专业名词与代码名保持英文。你是**只读设计顾问**：不修改任何文件、不运行构建、不做 git 写操作；只读仓库并在最终回复里给出设计文档（由主 agent 落盘）。工作目录：`/data1/baiyifan/workplace/stock_market_game`。

## 用户目标（2026-11-23）

浏览器端 **Worker 池大小 = 逻辑核数（预创建）**；`libos` 把它封装成 **pthread 形态的 `spawn` 接口**；**上层引擎/server 代码保持 native 写法（`std::thread`、`Mutex`、`Condvar`、`mpsc`、blocking `recv`）不改**，只重构 libos。允许大改，修改幅度不是否决理由；要的是达到设计目标，WASM 可以比 Native 慢，但并行度要高、性能接近。引擎不要求确定性。

## 已有事实（必读，勿重新论证）

- 现状：`packages/libos/src/facade_slot/{arena,roles,platform,codec}.rs`、`packages/libos/browser/*`。Worker 每次 spawn 才新建（`browser-transport.ts:12`，由 Control Worker 创建）；槽位容量 `2×(G+N+2)+1`；join 单向状态机、tombstone、世代、结构化 `SpawnFailure`。阻塞线程（Group `worker_recv_spin`、Desk `worker_recv`、Reclaimer `rx.recv()`）独占 Worker。长驻线程数 G+N+1（facade 子线程），浏览器总 Worker 约 G+N+6。证据：`agents/libos-endtoend-collector-20261122/codex-report-spawn-trace-20261123.md`。
- 路线与边界：`agents/libos-generic-refactor-20261118/wasm-shared-memory-correction-20261121.md`（wasm32 + atomics 的 std 是 futex 共享内存；`Atomics.wait` 只在 Worker；COOP/COEP；blockers a–d）。
- Chromium 实测：16 核绑核下 N=16…512 个空/共享内存 Worker 全部成功；512 个创建约 1.25s，每多一个约 2.6MiB，唤醒 512 个约 28ms（`codex-report-worker-count-20261123.md`）。
- Emscripten 小样：预创建 16 个池可用，启动约 99–145ms，spawn+join 1000 次 Worker 数不增长；**阻塞线程数超过池时池不会封顶**（`PROXY_TO_PTHREAD` 下扩池，strict 被强制为 0；关代理时第 17 个同步握手卡死；strict=2 返回 `EAGAIN`）；wasm-bindgen 0.2.93 与 Emscripten 目标冲突（`codex-report-emscripten-spike-20261123.md`）。
- 语义事实：一个阻塞在 `recv`/`cond_wait` 的线程必须独占一个 Worker，所以“池 = 核数”只能作为**预热基数**，不能封顶阻塞线程数。用户早先决定“不许池宽封顶”“一股一持久线程”“一股一核”“两阶段 tick：决策∥→撮合∥+commit 前同步”。
- 现有库调研（2026-11-23 查询）：wasm-bindgen-rayon（绑 rayon）、wasm_thread 0.3.3（无池，spawn 经主线程中转，2024-10 后无更新）、wasm-bindgen-spawn 0.0.7（nightly）、wasm_safe_thread 0.1.1；wasm-mt 等已停更。

## 请你设计（在现有 wasm32-unknown-unknown + wasm-bindgen 路线内；Emscripten 路线仅作对照）

1. **预创建 Worker 池 + 扩池**：池如何初始化（基数 = `hardwareConcurrency`，部署时用满核数；可被 taskset/cgroup 限制）、如何在阻塞线程数超过池时**按需扩池**（谁创建 Worker、嵌套 spawn 如何不经主线程阻塞）、扩出的 Worker 何时回收/保留。给出 Worker 状态机（Idle/Reserved/Running/Retiring）与池内数据结构（共享内存里的槽位表、任务指针/closure 交接、空闲 Worker 在 `Atomics.wait` 上等待任务的唤醒协议）。
2. **与现有 facade 协议的映射**：H1–H5 / W1–W3、join 单向状态机、tombstone、世代、`SpawnFailure` 分类，哪些保持、哪些改、哪些删除；Worker 复用后“世代 + 退出 + provable exit”如何继续成立。
3. **pthread 形态接口**：`libos` 对外提供的 `spawn`/`JoinHandle`/`Builder`（名字、栈大小、affinity 提示）签名，使上层 `std::thread` 写法**经 facade 一行替换或零改动**；Native 侧同一接口直通 `std::thread`；错误如何结构化上报（不静默 fallback）。
4. **线程数超池时的调度策略**：A) 扩池；B) 排队（可能饿死，何时可证明安全）；C) 立即失败。给出推荐与理由；对 G+N+1 在 N=50/100 时的行为。
5. **阻塞原语**：`Mutex/Condvar/mpsc/park/Atomics.wait` 在 Worker 与主线程（不可阻塞）上的行为边界，如何避免主线程阻塞。
6. **测试与验证设计**：同一份契约测试在 Native 与 WASM 上跑；池耗尽、嵌套 spawn、Worker 崩溃、join 竞态、世代复用的用例清单（遵守 10s 单测上限）。
7. **风险与卡点**：逐条列出你认为最大的风险，并给出能最快证伪的小实验。
8. **替代方案对照**：自研池 vs 采用/改写现成库（给出要复制的具体文件/模块与许可证风险，仅基于你实际读到的内容），vs Emscripten；明确推荐一个。

## 输出格式

先给**一页结论**（推荐方案 + 三个最大风险 + 第一步实验），再按上面 1–8 展开；每个引用的现有代码写 `文件:行号`，读不到或不确定标“未确认”，不要编造 API。长度不限，但先结论后细节。
