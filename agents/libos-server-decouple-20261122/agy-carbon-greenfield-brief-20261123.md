# AGY Carbon 简报：LibOS 重构式全新设计（2026-11-23）

所有输出用中文，专业名词与代码名保持英文。你是**只读设计顾问**：不修改任何文件、不运行构建、不做 git 写操作；最终回复即设计文档（由主 agent 落盘）。

## 心态要求（用户 2026-11-23 明确）

**以重构的心态做全新设计：不要根据现有代码状态，不要被现有代码束缚。** 请**不要阅读** `packages/libos`、`packages/engine`、`apps/` 下的现有实现来推导设计；只依据下面的目标、约束与已测事实，问自己"如果从零开始，怎样做到最好、怎样把平台差异彻底解耦"。允许推翻现有 facade_slot 协议、wait/wake_epoch/tombstone 等一切现有抽象；迁移路径只在最后一节简述即可。修改幅度不是否决理由。

## 产品与目标

- 项目：股票模拟游戏的服务端/引擎。同一份 Rust 业务代码要在 **Native（Linux x86_64，server 用 tokio/axum 做边缘）** 与 **浏览器 WASM（Chromium DedicatedWorker，`wasm32-unknown-unknown`，wasm-bindgen，共享内存 + atomics）** 两端运行。
- **核心目标**：所有平台差异只存在于一个名为 **LibOS** 的库里；上层引擎/server 代码保持 native 写法（`std::thread`、`Mutex`、`Condvar`、`mpsc`、blocking `recv`、时钟、等待/唤醒），在两端语义相同、性能相近（WASM 可以更慢，端到端差距目标 ≤30%；LibOS 包装自身开销 ≤5%）。
- **并行度**：Native 一个 World 内“一股一持久线程（Desk）+ 一个 Group 线程 + Reclaimer”，G+N+1 个长驻线程，N 可到 50/100；用户要求高并行度。引擎每个 tick 是两阶段：决策∥ → 撮合∥ + commit 前同步。不要求跨线程确定性。
- **浏览器线程要求（用户）**：**Worker 池大小 = 逻辑核数（预创建，部署时用满机器核数）；LibOS 封装成 pthread 形态的 `spawn` 接口，从池里分配；上层不改。** 已测事实：一个阻塞在 `recv`/`cond_wait` 的线程必须独占一个 Worker，因此池只能是**预热基数**，阻塞线程数超出基数时要能扩池（用户早先也要求“不许池宽封顶”）。
- 其他约束：无字符串热路径（标识数值化、错误结构化，字符串只留边界）；错误不得静默，必须结构化上报；允许大改，不要兼容旧版本；测试驱动，普通单测单条 ≤10s；同一份契约测试要能在两端各跑一遍；libos 之外禁止出现 `cfg(target_arch = "wasm32")`/平台分支（可被静态守卫检查）。

## 已测事实（可信，可直接用）

- Chromium 153 绑 16 核：空/共享内存 Worker 创建 16…512 个全部成功；512 个创建约 1.25s，每多一个约 2.6MiB RSS，唤醒 512 个约 28ms；Worker 内可 `Atomics.wait`，主线程不可。需 COOP/COEP。
- Emscripten pthread 小样：预创建 16 个池启动约 99–145ms；spawn+join 1000 次 Worker 数不增长；`PROXY_TO_PTHREAD` 下阻塞线程超池会扩池（strict 被强制为 0），关代理时第 17 个同步握手卡死，strict=2 返回 EAGAIN。Rust 在 nightly + `-Zbuild-std` + `+atomics,+bulk-memory` 下可跑纯 native 写法的线程原语。wasm-bindgen 现版本与 Emscripten 目标不兼容。
- wasm32+atomics 的 std：Mutex/Condvar/mpsc/park 基于 futex（`memory.atomic.wait/notify`）；`std::time::Instant::now()` 在 `wasm32-unknown-unknown` 默认不可用；`thread_local!` 析构在该目标不运行；panic=abort。
- 现有库调研：wasm-bindgen-rayon 绑 rayon；wasm_thread 无池、spawn 经主线程中转、2024-10 后停更；wasm-bindgen-spawn、wasm_safe_thread 很早期；Emscripten 是另一条宿主路线。

## 请你设计（全新、不受现有代码束缚）

1. **LibOS 的"端口（ports）"划分**：应当抽出哪些最小、正交的平台能力（如 thread、time、wait/wake、channel/mailbox、allocator/memory、deferred drop、storage、async runtime 边缘……）？每个 port 的**语义契约**（含不变量、错误模型、阻塞/非阻塞、可否在主线程调用），而不是实现。判断哪些 port 其实可以消除（直接用 std），哪些必须存在。
2. **分层与依赖方向**：engine → libos facade → platform backends（native / wasm-worker-pool 等）；如何让 engine **零 `cfg`**；backend 如何用 trait/泛型/条件编译选择而不引入运行时间接开销；crate 切分建议（几个 crate、各自职责、feature 设计）。
3. **线程子系统（重点）**：pthread 形态的 `spawn`/`JoinHandle`/`Builder`；Worker 池（预热基数 = 核数 + 按需扩池 + 回收）的**最佳架构**；池内任务交接与空闲唤醒协议；join/detach/panic/崩溃的语义；是否应该把线程子系统设计成"可替换后端"（共享内存池 / Emscripten / 将来协作式任务）；嵌套 spawn 与主线程不阻塞；wasm 线程栈与 TLS 生命周期问题的**根本解法**（而非补丁）。
4. **同步与等待原语**：Mutex/Condvar/channel 在两端是直接用 std 还是自带实现？tick 屏障/相位同步、spin-then-park 策略是否应作为 LibOS 一等公民？两端等待策略的差异如何用**配置**而非**分支**表达。
5. **时间与定时**：`Instant`、sleep、timeout 在 wasm 上怎么统一；确定性/可注入时钟用于测试。
6. **Server 与 tokio 的边界**：server 的 advance loop 如何放在 engine（同步优先），tokio/axum 只在 Native 边缘；浏览器端不需要 HTTP（page ↔ Worker 用 postMessage）；两端共享的"服务核心"应当是什么形状（命令/事件/快照）。
7. **契约测试体系**：怎样让"同一份契约测试在 Native 与 WASM 各跑一遍"成为一等机制；平台边界守卫；故障注入（Worker 崩溃、池耗尽、join 竞态）；性能预算（≤5% / ≤30%）如何被测。
8. **三个以上备选整体架构**对比（例如：A 共享内存预热池 + pthread 门面；B 协作式 task 池 + 异步化引擎；C Emscripten 宿主；D 其他你认为更好的），用同一组评价维度打分：解耦度、与目标契合度、性能上限、实现与验证成本、风险。**明确推荐一个**，并说明什么证据会让你改变推荐。
9. **演进路径**（最后一节、简述）：从当前状态迁移的大步骤，每步可独立验证；第一步最小可证伪实验。

## 输出格式

先给**一页结论**（推荐架构一张图 + 三条最重要的设计决策 + 三个最大风险 + 第一步实验），再按 1–9 展开。不确定处标“未确认”，不要编造 API、库源码细节或数字；引用已测事实时注明来自上面的“已测事实”。长度不限，先结论后细节。
