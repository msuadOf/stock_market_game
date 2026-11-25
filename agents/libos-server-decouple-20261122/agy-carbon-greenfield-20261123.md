> **来源与状态（L0 登记，2026-11-23）**：本文为 AGY CLI（`gemini-4-carbon-high`，只读 plan 模式）按 [简报](agy-carbon-greenfield-brief-20261123.md) 产出的"不看现有代码"全新设计原文，未改动。模型为用户指定的例外。**未经独立复核**；评分表为其自评，不是实测；工具链相关断言（如 `__stack_pointer` 踩踏、自写 Mutex/Condvar 的性能影响）均未验证。

# LibOS 全新架构设计方案：跨 Native 与 Browser WASM 的零泄漏平台抽象层

> **文档性质**：Clean-room 重构式全新设计（未读取现有 `packages/libos`、`packages/engine`、`apps/` 实现代码；严格基于第一性原理、项目宪章与简报中的「已测事实」推导）。
> **核心目标**：将 Linux `x86_64` 与 Chromium `wasm32-unknown-unknown`（`DedicatedWorker` + `SharedArrayBuffer` + `atomics`）的全部平台差异收敛进单一 `libos` 边界；上层 `engine` 保持 100% 同步 Native Rust 写法与**零 `cfg`**，满足 LibOS 包装自身开销 **$\le 5\%$**、WASM 端到端差距 **$\le 30\%$**。

---

## 一页结论（Executive Summary）

### 1. 推荐架构全景图（架构 A：弹性共享内存 Worker 池 + 零开销 Pthread 门面）

```mermaid
flowchart TB
    subgraph Edges["外壳边缘层 (Platform Edges — 唯一允许宿主 I/O 的层)"]
        NativeEdge["edge-native (Binary/Adapter)\ntokio + axum HTTP/WS\n仅做协议编解码与异步边缘转发"]
        WasmEdge["edge-wasm (Browser Host)\nUI Main Thread (绝不阻塞):\n1. postMessage 命令/事件桥\n2. WorkerPoolHost 弹性扩缩池监控器"]
    end

    subgraph Core["共享业务与服务核心层 (crates/engine — 100% 同步 Rust, 零 cfg, 零 tokio/wasm 依赖)"]
        ServiceCore["ServiceCore (运行于 Coordinator 线程 / Root Worker #0)\nCommandIngress -> 同步 Advance Loop -> EventEgress / PublishedSnapshot"]
        World["World 并发拓扑 (G + N + 1 长驻线程, N=50..100)\nGroup 线程 + N 个持久 Desk 线程 + Reclaimer 线程\n两阶段 Tick: 决策并行 -> PhaseBarrier -> 撮合并行 -> PhaseBarrier -> Commit"]
        ServiceCore --> World
    end

    subgraph LibOS["平台抽象层 (crates/libos)"]
        Facade["可移植零 cfg 门面与原语层 (libos::{thread, sync, time, fault})\nMutex / Condvar / mpsc / PhaseBarrier / WaitPolicy / Tcb / TlsTable"]
        Ports["4 个最小正交内部 Port Trait (编译期单态化静态分发)\nRawFutex | RawClock | RawThreadBackend | RawFaultSink"]
        PalNative["pal::native (Linux x86_64)\nfutex syscall | CLOCK_MONOTONIC vDSO\npthread 1:1 | panic_unwind/hook"]
        PalWasm["pal::wasm_pool (wasm32 + atomics)\nmemory.atomic.wait32/notify | performance.now + timeOrigin 对齐\n预热 C 核 Worker 池 + 无锁直传 + 超基数异步扩池 + 哨兵影子栈"]

        Facade --> Ports
        Ports -. "cfg(not(wasm32))" .-> PalNative
        Ports -. "cfg(wasm32)" .-> PalWasm
    end

    NativeEdge -->|"CommandEnvelope / RequestId"| ServiceCore
    WasmEdge -->|"postMessage / Shared Ring"| ServiceCore
    World --> Facade
    ServiceCore --> Facade
    PalWasm <-->|"非阻塞扩容信号 (MessagePort)"| WasmEdge
```

### 2. 三条最重要的设计决策

1. **彻底解耦逻辑线程控制块 `Arc<Tcb>` 与物理执行载体 `WorkerSlot`，根除墓碑（Tombstone）与 ABA 纪元复杂度**
   每次 `libos::thread::spawn` 分配一个独立的引用计数 `Arc<Tcb>`（由 `JoinHandle` 与执行 `Worker` 各持 1 份引用，状态机严格单向推进：`Queued -> Running -> Completed | Aborted`），而 `DedicatedWorker` 仅作为无状态的栈与执行宿主（`WorkerSlot`）在空闲栈中复用。`join`、`detach`（直接 `drop(JoinHandle)`）与 Worker 池回收在物理上完全正交，**零墓碑槽位泄漏、零 `facade_slot` 复用竞态**；WASM 的 `ThreadLocal` 析构表绑定在 `Tcb` 而非 `Worker` 上，从根源解决线程退出后 TLS 污染与析构缺失。
2. **严守奥卡姆剃刀：只保留 4 个不可约简的底层 Port，所有高级同步原语在 Port 之上只写一份可移植 Rust 代码**
   真正存在宿主差异的只有 **`FutexPort`、`ClockPort`、`ThreadPort`、`FaultPort`**（WASM 端约 700~800 LoC，Native 端约 300 LoC）。`Mutex`、`Condvar`（含 `wait_timeout`）、`mpsc`、一等公民 `PhaseBarrier` 以及 `WaitPolicy`（自旋/挂起策略）**全部消除平台分支**，构建于 `FutexPort + ClockPort` 之上，通过默认泛型参数在编译期单态化（零虚表开销），并用纯数据配置 `WaitPolicy` 表达核数与超额订阅差异。
3. **同步优先的 `ServiceCore` 下沉进 `engine`，Browser 主线程仅做“非阻塞事件循环 + 异步扩池宿主”**
   `ServiceCore`（命令邮箱、同步 `advance_loop`、两阶段 Tick 驱动、无锁快照发布）在 Native 运行于独立 OS 协调线程（与 `tokio` 工作池隔离），在 WASM 运行于 **Root `DedicatedWorker` #0**（允许合法调用 `Atomics.wait`）。Browser 主线程**绝不执行任何阻塞调用**，专职承载 UI 桥接与 `WorkerPoolHost`：启动时按 `hardwareConcurrency` 预热 $C$ 个 Worker，当持久阻塞线程（如 $G+N+1=102 > 16$）超出预热基数时，由主线程事件循环接收非阻塞扩容信号并即时拉起新 Worker，彻底避免 Emscripten 无代理模式下的第 17 线程同步握手死锁（引用「来自简报已测事实」）。

### 3. 三个最大风险与应对

1. **风险 1（最高优先级，物理调度风险）：$N=100$ 个持久 `Desk` 线程在 16 核机器上每 Tick 两次全量唤醒的调度抖动**
   - *依据*：「来自简报已测事实」显示 Chromium 153 绑 16 核唤醒 512 个 Worker 约 28ms（折算唤醒 100 个约 ~5.5ms/次，两阶段合计可达 ~11ms/Tick 纯唤醒开销）。若单 Tick 纯业务计算仅数毫秒，WASM 唤醒固定开销可能挤压 $\le 30\%$ 端到端预算。
   - *缓解*：① 引入零锁争用的 `PhaseBarrier`（消除 `Mutex+Condvar` 惊群锁护航）；② 当 `active_threads > logical_cores` 时 `WaitPolicy` 自动关闭自旋（`max_spin_rounds = 0`）防止自旋饿死未调度 Worker；③ 在第一步最小实验中直接实测 $N \in \{16, 50, 100\}$ 的唤醒占比，若 OS/V8 唤醒物理下限超标，备有不破坏 LibOS 架构的 `Desk` 分片配置退路（见第 8 节）。
2. **风险 2（内存安全与工具链风险）：`wasm-bindgen` 并发实例化 Worker 时的默认影子栈（`__stack_pointer`）踩踏与无 MMU 栈溢出**
   - *依据*：WASM 共享线性内存无硬件 Guard Page，且新 `WebAssembly.Instance` 的 `__stack_pointer` 默认指向主线程静态栈顶；`-O0` 下任何普通 Rust 函数序言都会立即写栈。
   - *缓解*：栈与 TLS 内存由宿主在唤醒/创建前预分配；Worker 入口在进入任何常规 Rust 栈帧前先完成 `__stack_pointer` 切换与 `__wasm_init_tls`；栈底固定写入 64 字节魔数 Canary，每次线程退出与故障钩子强制校验，栈溢出立即转为结构化 `FaultCode::StackOverflow` 显式崩溃。
3. **风险 3（死锁风险）：WASM `panic=abort` 下单个 Worker 触发 `unreachable` 导致其余 Worker 永久卡死在 `Barrier`/`join`**
   - *依据*：「来自简报已测事实」指明 `wasm32` 下 `panic=abort`；浏览器中 `WebAssembly.RuntimeError` 仅终止当前 Worker 调用栈，不会自动终止共享内存中的其他 Worker。
   - *缓解*：每个 Worker 外层 JS 入口包覆 `try/catch` 陷阱捕获器 + 独立 4KiB 紧急恢复栈，捕获 `panic` 或 WASM trap 后原子置位全局 `WorldFaultFlag`、将当前 `Tcb` 置为 `Aborted` 并广播唤醒 `join_futex` 与活跃 `PhaseBarrier`，淘汰中毒 Worker，保证上层在毫秒级收到结构化崩溃报告而非静默死锁。

### 4. 第一步最小可证伪实验（Step 0 Spike）

在不触碰现有业务代码的前提下，用 1~2 天构建一个 ~500 LoC 的独立最小验证程序（Native + Chromium 153 Headless，绑同一组 16 逻辑核）：
1. 验证 `wasm32-unknown-unknown`（`+atomics,+bulk-memory,+mutable-globals`, `-Zbuild-std=std,panic_abort`）+ `wasm-bindgen` 下：**16 核预热池启动 → 弹性扩池至 102 个并发阻塞 Worker → 连续 1,000 次 `spawn+join` 复用（验证 Worker 数零增长、Canary 零踩踏、TLS 析构 100% 执行） → 注入 1 次 Worker `unreachable` 验证 `PhaseBarrier` 与 `join` 在 100ms 内显式报错退出**。
2. 测量三组硬指标以证伪架构假设：
   - `LibOS-Native` 对比 `Raw-std-Native` 两阶段 Tick 循环开销是否 **$\le 5\%$**；
   - $N \in \{16, 50, 100\}$ 下 `LibOS-WASM` 对比 `LibOS-Native` 的单 Tick `p50`/`p95` 耗时差距是否 **$\le 30\%$**（拆分纯 `PhaseBarrier` 空载唤醒耗时与带模拟订单簿负载耗时）。

---

## 1. LibOS 的“端口（Ports）”划分与语义契约

### 1.1 端口留存与消除判定总表

遵循最小正交原则：**只有当底层宿主（Linux 内核 vs 浏览器 WASM VM + Worker 宿主）存在不可用纯 Rust 消除的原语差异时，才设立 Port**；凡是可在基础 Port 之上用一份纯 Rust 代码实现，或本身属于业务/外壳职责的能力，一律从平台后端 Port 中剔除。

| 候选能力 | 判定结论 | 归属位置 | 判定依据 |
| :--- | :--- | :--- | :--- |
| **`Futex`（等待/唤醒原语）** | **必须保留（Port #1）** | `libos::pal::RawFutex` | `libstd` 内部 `futex` 不对外公开；Linux 走 `SYS_futex`，WASM 走 `memory.atomic.wait32/notify` 指令；抽出后所有上层同步器可实现零平台分支共享。 |
| **`Clock`（单调时钟与休眠）** | **必须保留（Port #2）** | `libos::pal::RawClock` | 「来自简报已测事实」：`wasm32-unknown-unknown` 默认不支持 `std::time::Instant::now()`（直接 panic）；且单测要求确定性可注入时钟 `ManualClock`。 |
| **`Thread`（线程与执行池）** | **必须保留（Port #3）** | `libos::pal::RawThread` | `wasm32` 的 `std::thread::spawn` 无实现；WASM 需管理 `DedicatedWorker` 预热池、异步弹性扩容、影子栈分配与 `Tcb` 生命周期。 |
| **`Fault`（故障/崩溃/陷阱边界）** | **必须保留（Port #4）** | `libos::pal::RawFault` | 「来自简报已测事实」：`wasm32` 为 `panic=abort`；WASM Worker trap 仅杀死单实例而非整进程，必须由平台层捕获并广播唤醒等待者，防止静默死锁。 |
| **`Mutex` / `RwLock` / `Condvar`** | **消除平台 Port（上移为共享可移植层）** | `libos::sync`（零 `cfg`） | 注意：`std::sync::Condvar::wait_timeout` 在 `wasm32` 上会因内部调用 `std::time::Instant::now()` 而崩溃！故不能直接裸露 `std::sync::Condvar`，但**不需要写两套后端**——在 `FutexPort + ClockPort` 之上写**唯一一份**可移植实现即可两端通用。 |
| **`channel` / `mailbox`（`mpsc`/`spsc`）** | **消除平台 Port（上移为共享可移植层）** | `libos::sync::mpsc`（零 `cfg`） | 进程内线程通信在两端均基于共享线性内存与原子操作；同样因 `std::sync::mpsc::recv_timeout` 依赖 `Instant::now()` 且触碰 `std` 内部 TLS，在 `FutexPort + ClockPort` 之上提供唯一一份可移植实现即可。 |
| **`PhaseBarrier` / `WaitPolicy`** | **消除平台 Port（一等公民可移植层）** | `libos::sync::barrier`（零 `cfg`） | 引擎两阶段 Tick 核心同步器，基于 `FutexPort` 单份代码实现，差异仅通过 `WaitPolicy` 参数注入。 |
| **`allocator` / `memory`** | **消除 API Port（编译链接期封装）** | `libos` 内部 `#[global_allocator]` | 不向 `engine` 暴露 `Allocator` 泛型（避免污染 `Vec`/`Box` 保持 native 写法）；WASM 端在 `libos` 内替换全局分配器以规避默认 `dlmalloc` 全局单锁争用。 |
| **`deferred drop`（延迟析构）** | **彻底移出 LibOS** | 留在 `engine`（`Reclaimer` 线程） | 延迟回收纯属基于 `thread + mpsc` 的平台无关并发模式，留在 LibOS 会造成业务概念向下泄漏。 |
| **`storage`（持久化）** | **移出核心并发 LibOS** | 外壳边缘层（`edge-native` / `edge-wasm`） | `engine` 只产出/消费规范化快照字节流（`SnapshotCodec`）；文件/DB/IndexedDB 属于边缘外壳职责。 |
| **`async runtime`（`tokio`）** | **彻底移出 LibOS 与 Engine** | 仅限 `edge-native` | 浏览器端无需 HTTP 与 `tokio`；将 `async` 引入 LibOS 会传染整个调用栈，违背同步优先目标。 |

---

### 1.2 四个核心 Port 的精确语义契约

> **全局约束（无字符串热路径 & 显式结构化错误）**：所有 Port 的热路径参数、线程标识、错误码全部使用定长数值/枚举类型（`ThreadId(NonZeroU64)`、`ThreadTag(u32)`、`FaultCode(u16)`），禁止在热路径分配 `String` 或格式化文本；可读诊断字符串仅在冷路径边界（启动配置、崩溃导出、UI 展示）按表映射生成。

#### Port 1：`FutexPort`（32 位原子驻留与唤醒）

- **职责**：提供基于 32 位共享内存地址的原子比较等待与唤醒能力。
- **操作签名（概念契约）**：
  - `can_block_current_thread() -> bool`（非阻塞）
  - `wait32(atom: &AtomicU32, expected: u32, timeout: Option<Duration>) -> Result<FutexWaitOutcome, WaitError>`（**阻塞**，`FutexWaitOutcome = Woken | ValueMismatch | TimedOut`）
  - `wake_one(atom: &AtomicU32) -> u32`（非阻塞）
  - `wake_all(atom: &AtomicU32) -> u32`（非阻塞）
- **核心不变量**：
  1. **原子预检性**：若调用瞬间 `atom.load(SeqCst/Acquire) != expected`，绝不挂起，立即返回 `Ok(ValueMismatch)`（消除 lost-wakeup 窗口）。
  2. **允许虚假唤醒（Spurious Wakeup）**：`Ok(Woken)` 不保证业务谓词成立，上层同步器必须在循环中重验状态字。
  3. **相对超时单调性**：`timeout = Some(d)` 按单调时钟度量，不受系统墙钟跳变影响；`d == Duration::ZERO` 执行纯比较不休眠。
- **错误模型**：`WaitError::BlockingForbiddenOnHostMainThread`（在浏览器主线程调用 `wait32` 时显式返回，绝不抛出未捕获 JS `TypeError`）、`WaitError::InvalidDuration`。
- **主线程可调用性**：`wake_one`、`wake_all`、`can_block_current_thread` **可在浏览器主线程调用**；`wait32` **严禁在浏览器主线程调用**（「来自简报已测事实」：Worker 内可 `Atomics.wait`，主线程不可）。

#### Port 2：`ClockPort`（单调纳秒时钟与休眠）

- **职责**：提供跨线程一致的单调递增纳秒时间戳 `Instant(u64)` 与线程休眠。
- **操作签名（概念契约）**：
  - `now() -> Instant`（非阻塞）
  - `sleep(duration: Duration) -> Result<(), TimeError>`（**阻塞**）
- **核心不变量**：
  1. **跨线程因果单调性（Happens-Before Monotonicity）**：若线程 A 记录 `t1 = now()` 并通过原子 Release/Acquire 同步传递给任意线程 B（包括稍后扩容拉起的新 Worker），线程 B 观测到的 `t2 = now()` 必须满足 **`t2 >= t1`**。
  2. **零墙钟耦合**：不受 NTP 回拨或时区变更影响。
  3. **可替换确定性**：在测试注入 `ManualClock` 时，时间仅随显式 `advance(delta)` 推进，不随物理时间流逝。
- **错误模型**：`TimeError::BlockingForbiddenOnHostMainThread`（主线程调用 `sleep` 时返回）、`TimeError::WorldAborted(FaultCode)`。
- **主线程可调用性**：`now()` **可在主线程与任意 Worker 调用**；`sleep()` **仅限 Worker / Native 线程调用**。

#### Port 3：`ThreadPort`（Pthread 形态线程生命周期与池调度）

- **职责**：创建、调度、汇合独立执行流，管理每线程栈与 `TlsTable` 析构生命周期。
- **操作签名（概念契约）**：
  - `available_parallelism() -> NonZeroUsize`（非阻塞；Native 返回 `sched_getaffinity` 可用逻辑核数，WASM 返回预热基数 `hardwareConcurrency`）
  - `spawn(config: ThreadConfig, entry: Box<dyn FnOnce() + Send + 'static>) -> Result<RawThreadHandle, SpawnError>`（**非阻塞返回句柄**）
  - `current() -> Option<ThreadContext>`（非阻塞，返回当前 `ThreadId` 与 `ThreadTag`；浏览器主线程不在 `Tcb` 内时返回 `None`）
  - `yield_now()`（非阻塞）
- **核心不变量**：
  1. **1:1 阻塞进展保证（Blocking Progress Guarantee）**：任意通过 `spawn` 启动且处于阻塞状态（`Futex::wait32`）的线程独占一个宿主执行流（OS 线程或 `DedicatedWorker`），**绝不阻碍后续新 `spawn` 线程获得执行载体并推进**（当活跃线程超过预热池基数 $C$ 时自动触发非阻塞扩池，直到显式配置的软/硬安全上限）。
  2. **全局唯一单调标识**：`ThreadId(NonZeroU64)` 在整个进程/页面生命周期严格递增，绝不因 Worker 池槽位复用而回绕重用。
  3. **确定性退出钩子**：无论线程被 `join` 还是 `detach`，只要线程闭包正常返回，`TlsTable` 中注册的析构器必须在 `join` 观察到完成状态之前逆序执行完毕。
- **错误模型**：`SpawnError::PoolNotInitialized`、`SpawnError::HardLimitExceeded { limit: u32 }`、`SpawnError::InvalidStackSize { requested: usize }`、`SpawnError::WorldAborted(FaultCode)`；`JoinError::PanickedOrTrapped(FaultRecord)`、`JoinError::SelfJoinDeadlock`、`JoinError::BlockingForbiddenOnHostMainThread`。
- **主线程可调用性**：`available_parallelism()`、启动根线程的非阻塞 `spawn()` 可在宿主边界调用；**`join()` 严禁在浏览器主线程调用**。

#### Port 4：`FaultPort`（结构化故障记录与全员熔断）

- **职责**：捕获 `panic` 与 WASM 运行时陷阱（`unreachable` / 越界 / 栈哨兵损坏），写入共享无锁 `FaultTable` 并唤醒所有同步等待原语。
- **操作签名（概念契约）**：
  - `report_fault(record: FaultRecord)`（非阻塞，信号/陷阱安全）
  - `poll_fault() -> Option<FaultRecord>`（非阻塞，单次 `AtomicU32::load(Relaxed)` 热路径极轻量检查）
  - `subscribe_fault_futex() -> &AtomicU32`（供协调线程与屏障监听全局熔断）
- **核心不变量**：
  1. **零静默吞错**：任何受管线程异常终止必须将 `WorldFaultFlag` 置为非零并记录首个根因（First-Fault-Wins + 后续级联计数）。
  2. **无死锁退场**：中毒的 WASM Worker 绝不放回空闲池复用，且其持有的 `Tcb` 必须立即转换至 `Aborted` 并唤醒 `join` 等待者。

---

## 2. 分层、依赖方向、零开销后端选择与 Crate 切分

### 2.1 严格单向依赖与零 `cfg` 隔离墙

```mermaid
flowchart LR
    EdgeNative["crates/edge-native\n(tokio / axum)"] --> Engine["crates/engine\n(零 cfg / 零平台依赖)"]
    EdgeWasm["crates/edge-wasm\n(wasm-bindgen 宿主胶水)"] --> Engine
    EdgeNative --> LibOS["crates/libos"]
    EdgeWasm --> LibOS
    Engine --> LibOS
    ContractTests["crates/libos-contract-tests\n(双端同源契约测试)"] --> Engine
    ContractTests --> LibOS

    subgraph InsideLibOS["crates/libos 内部模块边界"]
        Api["thread / sync / time / fault\n(100% 零 cfg 可移植实现)"] --> PalMod["pal/mod.rs\n(唯一条件编译选择点)"]
        PalMod --> PalNative2["pal/native/"]
        PalMod --> PalWasm2["pal/wasm_pool/"]
    end
```

### 2.2 编译期零开销后端选择机制（无虚表、无泛型传染）

为同时满足 **「`engine` 零 `cfg`、零泛型传染（保持 `Mutex<T>` / `thread::spawn` 原生人体工学）」** 与 **「LibOS 包装开销 $\le 5\%$（实际热路径趋近 0%）+ 可注入测试替身」**，采用 **“内部泛型默认关联到平台单态类型（Default Type Parameter Monomorphization）”**：

```rust
// crates/libos/src/pal/mod.rs —— 整个仓库唯一允许出现 target_arch 分支的目录
#[cfg(not(target_arch = "wasm32"))]
pub(crate) type PlatformBackend = crate::pal::native::NativePal;

#[cfg(target_arch = "wasm32")]
pub(crate) type PlatformBackend = crate::pal::wasm_pool::WasmPoolPal;

// crates/libos/src/sync/mutex.rs —— 零 cfg 可移植实现
pub struct Mutex<T: ?Sized, P: RawPal = PlatformBackend> {
    state: AtomicU32,
    policy: WaitPolicy,
    _pal: PhantomData<fn() -> P>,
    data: UnsafeCell<T>,
}
```

- **对 `engine` 的效果**：上层直接写 `libos::sync::Mutex<OrderBook>`、`libos::sync::PhaseBarrier`、`libos::thread::spawn(...)`。编译器在编译期将 `P = PlatformBackend` 单态化内联：未竞争 `Mutex::lock` 退化为单条 `lock cmpxchg` / `i32.atomic.rmw.cmpxchg`，`Instant::now()` 直接内联 vDSO 或 JS import，**零 `dyn Trait` 虚表跳转、零堆分配、零 `engine` 侧类型参数污染**。
- **对契约与故障测试的效果**：测试套件可显式实例化 `Mutex<T, FaultInjectingPal<ManualClock>>` 或在 `ServiceCore<C: Clock = SystemClock>` 顶层驱动入口注入 `ManualClock`，无需重新编译或侵入业务数据结构。

### 2.3 Crate 切分与 Feature 设计建议

建议保持克制、清晰的 **5 个 Crate** 切分（拒绝碎片化微型 Crate）：

| Crate 名称 | 职责边界 | 允许的外部/平台依赖 | Feature 设计（严禁改变业务语义） |
| :--- | :--- | :--- | :--- |
| **`crates/libos`** | 唯一平台抽象库：对外暴露 `thread`、`sync`、`time`、`fault`；内部 `src/pal/` 封装 Native 与 WASM Worker 池后端 | Native: `libc`；WASM: `wasm-bindgen`, `js-sys`（仅限 `src/pal/wasm_pool`） | 默认空 Feature（按目标三元组自动选后端）；`fault-injection`（开启确定性故障注入点）；`telemetry`（开启等待/自旋原子计数器） |
| **`crates/engine`** | 市场模拟核心（`World`, `Desk`, `Group`, `Reclaimer`）+ 同步服务核心 `ServiceCore`（`Command`/`Event`/`Snapshot` + `advance_loop`） | **仅 `libos`** + 纯逻辑库（如序列化/定点数）；**严禁 `tokio`, `wasm-bindgen`, `libc`, `std::thread`, `std::time::Instant`** | 无平台 Feature |
| **`crates/edge-native`** | Linux 服务端外壳：启动 `tokio`/`axum` HTTP/WS 路由，通过有界通道桥接独立 OS 线程上的 `engine::ServiceCore` | `engine`, `libos`, `tokio`, `axum` | 仅服务端部署配置类 Feature |
| **`crates/edge-wasm`** | 浏览器 WASM `cdylib` 外壳：导出 `WorkerPoolHost` 初始化协议、Worker 引导入口与 `postMessage` 桥接器 | `engine`, `libos`, `wasm-bindgen` | 无 |
| **`crates/libos-contract-tests`** | 双端同源契约测试、故障注入测试与性能预算基准套件 | `libos`（启用 `fault-injection`）, `engine` | 无 |

---

## 3. 线程子系统深度设计（重点）

### 3.1 Pthread 形态的对外 API

对 `engine` 暴露与 `std::thread` 同构但错误显式结构化的接口（无未受控 panic 隐式崩溃）：

```rust
pub mod thread {
    #[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
    pub struct ThreadId(NonZeroU64);

    /// 热路径零字符串的数值化角色标签（如 GROUP=1, RECLAIMER=2, DESK_BASE + stock_idx）
    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    pub struct ThreadTag(pub u32);

    pub struct Builder {
        tag: ThreadTag,
        debug_label: Option<&'static str>, // 仅冷路径诊断展示，绝不动态分配 String
        stack_size: Option<usize>,
    }

    impl Builder {
        pub const fn new(tag: ThreadTag) -> Self;
        pub const fn debug_label(self, label: &'static str) -> Self;
        pub const fn stack_size(self, bytes: usize) -> Self;
        pub fn spawn<F, T>(self, f: F) -> Result<JoinHandle<T>, SpawnError>
        where
            F: FnOnce() -> T + Send + 'static,
            T: Send + 'static;
    }

    pub fn spawn<F, T>(f: F) -> Result<JoinHandle<T>, SpawnError>
    where
        F: FnOnce() -> T + Send + 'static,
        T: Send + 'static;

    pub struct JoinHandle<T> { /* 内部仅持有 Arc<Tcb<T>> */ }
    impl<T> JoinHandle<T> {
        pub fn thread_id(&self) -> ThreadId;
        pub fn is_finished(&self) -> bool;
        pub fn join(self) -> Result<T, JoinError>;
    }
}
```

> **关于 `std::thread::scope` 形态的支持**：可在 `Builder::spawn` 之上额外提供零 `cfg` 的 `libos::thread::scope(|s| ...)`（退出 `scope` 块前自动汇合所有子线程；若任一子线程 `Aborted`，`scope` 等待其余可汇合线程收敛或触发熔断后显式返回 `Err(FaultRecord)`，绝不在悬垂借用未结束前释放父栈帧）。

---

### 3.2 核心洞察：将 `Arc<Tcb>` 与 `WorkerSlot` 彻底分离

旧式线程池门面常见的复杂性根源，是试图在固定数组槽位上同时追踪“Worker 空闲状态”和“上层 `JoinHandle` 的等待/回收状态”，从而被迫引入复杂的 `wait_epoch` / `wake_epoch` / `tombstone` 协议。

从零设计时，我们将两个正交生命周期彻底拆开：

1. **逻辑线程控制块 `Arc<Tcb>`（每次 `spawn` 堆分配 1 个，生命周期 = `max(线程执行期, JoinHandle 存活期)`）**
   - `id: ThreadId(NonZeroU64)`（全局 `AtomicU64::fetch_add(1)`，永不重用）
   - `state: AtomicU32`（严格单向无环转换：`0: Queued -> 1: Running -> 2: Completed | 3: Aborted`，同时直接作为 `join` 的 futex 地址！）
   - `stage: UnsafeCell<Stage<T>>`（`Pending(F)` / `Running` / `Output(T)` / `Fault(FaultRecord)`）
   - `tls: UnsafeCell<TlsTable>`（每逻辑线程独立的析构表）
   - `parker: FutexParker`（每逻辑线程独立的 `park/unpark` 字，绝不因 Worker 复用而串扰）
   - `next_pending: AtomicUsize`（侵入式等待队列指针，使冷路径入队**零额外堆分配**）

2. **物理 Worker 槽位 `WorkerSlot`（每个存活 `DedicatedWorker` 对应 1 个，生命周期 = 宿主 Worker 存活期）**
   - `slot_id: u32`（支持分页槽表 `PagedSlotTable`，块大小 64，无固定硬上限数组封顶）
   - `doorbell: AtomicU32`（`0: IdleSleeping`, `1: AssignedDirect`, `2: AssignedReady`, `3: Retiring`, `4: Poisoned`）
   - `direct_tcb: AtomicUsize`（快路径直接交接的 `ErasedTcbPtr`）
   - `active_tcb: AtomicUsize`（执行期登记当前 `Tcb`，专供 WASM trap 异常崩溃归因）
   - `stack: StackSegment`（含两端 64B 魔数 Canary 的复用影子栈）
   - `emergency_trap_stack: [u8; 4096]`（16B 对齐，专供 WASM trap 恢复函数使用）
   - `worker_clock_offset_ns: i64`（启动时一次性校准的 `timeOrigin` 纳秒偏移）

---

### 3.3 WASM 弹性 Worker 池架构（预热基数 + 按需无封顶扩池 + 空闲缩容）

```mermaid
sequenceDiagram
    participant UI as "UI Main Thread (WorkerPoolHost)"
    participant W0 as "Caller Worker (如 Root Worker #0)"
    participant Idle as "Shared Memory: IdleStack & PendingQueue"
    participant W1 as "Pre-warmed Worker #k (1..C)"
    participant WNew as "Elastic Worker #m (m > C)"

    Note over UI,W1: 部署启动阶段：预创建 C = hardwareConcurrency 个 Worker，用满逻辑核数
    UI->>W1: new Worker() + postMessage(Module, SharedMemory, slot_id, stack_top, offset_ns)
    W1->>Idle: 压入 IdleStack，阻塞于 memory.atomic.wait32(&doorbell, IdleSleeping)

    rect rgb(235, 248, 240)
    Note over W0,W1: 热路径 (99.9% 场景)：池内有空闲 Worker — 纯共享内存微秒级直传，零主线程参与
    W0->>Idle: pop IdleStack -> 获得 slot #k，CAS doorbell(Idle -> AssignedDirect)
    W0->>W1: 写入 direct_tcb，置 AssignedReady + memory.atomic.notify(&doorbell, 1)
    W1->>W1: 唤醒 -> 执行 Tcb 闭包 -> 逆序运行 TlsTable 析构 -> 校验栈 Canary -> 唤醒 join_futex
    W1->>Idle: 重新压入 IdleStack 休眠复用（Worker 数零增长）
    end

    rect rgb(252, 242, 232)
    Note over W0,WNew: 冷路径（阻塞线程数 > C，如拉起 100 个持久 Desk）：异步无死锁弹性扩池
    W0->>Idle: IdleStack 为空 -> 将 Tcb 压入侵入式 PendingQueue（并做二次 Dekker 检查防漏唤醒）
    W0->>UI: MessagePort.postMessage({ GrowTo: target })（非阻塞立即发出，W0 无需让出事件循环！）
    W0-->>W0: spawn() 立即返回 Ok(JoinHandle)，即使 W0 随后立刻调 Barrier::wait 阻塞也绝不死锁
    UI->>WNew: 主线程事件循环创建差额 DedicatedWorker(Module, SharedMemory, ...)
    WNew->>Idle: 启动后优先排空 PendingQueue，认领挂起的 Desk Tcb 立即执行
    end
```

#### 池内交接、扩池与缩容的无锁不变量设计

1. **快路径直传（Direct Handoff，零队列争用）**：
   - `IdleStack` 采用 64 位带 ABA 版本号的 Treiber Stack（`wasm32+atomics` 原生支持 `AtomicU64` CAS：`high 32b = aba_seq, low 32b = slot_id`）。
   - `spawn` 弹出 `slot_id` 后执行 `slot.doorbell.compare_exchange(IdleSleeping, AssignedDirect, AcqRel, Acquire)`：
     - 若成功：写入 `direct_tcb`，置 `doorbell = AssignedReady` 并 `wake_one(&slot.doorbell)`。
     - 若失败（恰逢溢出 Worker 闲置超时进入 `Retiring`）：跳过该 `slot_id` 继续弹出下一个空闲槽。
2. **慢路径防丢唤醒（Dekker 双检协议）**：
   - 当 `IdleStack` 为空时，`spawn` 将 `Tcb` 压入 `PendingQueue`（`SeqCst` 栅栏），随后**再次检查一次 `IdleStack`**：若此刻恰好有 Worker 刚入栈休眠，立即弹出并唤醒它去消费 `PendingQueue`，彻底杜绝“任务入队与 Worker 入睡交错导致任务无人认领”的经典竞态。
   - 若确认无空闲 Worker，按批量滞回策略（如每次按需补齐缺口并预留小幅余量，避免循环 `spawn` 100 个 `Desk` 时发送 84 次单条消息）通过当前 Worker 绑定的 `MessagePort` 向主线程 `WorkerPoolHost` 发送非阻塞 `GrowTo(target_workers)` 消息。
   - **为什么不会重现 Emscripten 关代理时第 17 个线程卡死？**（「来自简报已测事实」）：在浏览器中，`DedicatedWorker` 同步调用 `MessagePort.postMessage` 会由底层 Blink/Mojo 通道立即投递至主线程事件队列，**不需要发送方 Worker 退出当前同步 WASM 调用栈**；而接收方是**永不调用 `Atomics.wait` 的主线程 `WorkerPoolHost`**，因此即便 Worker #0 在 `spawn` 100 个 `Desk` 后下一行就调用 `PhaseBarrier::wait()` 阻塞在 `Atomics.wait`，主线程依然畅通无阻地实例化第 17..102 个 Worker！
   - **嵌套 `spawn` 支持**：任意子 Worker（无论预热还是扩容出的第 50 号 Worker）都持有直通 `WorkerPoolHost` 的 `MessagePort`（或 `BroadcastChannel`/端口克隆），子线程再 `spawn` 孙线程与根线程完全同构，全程不阻塞主线程。
3. **弹性缩容（Scale-Down，防止 2.6MiB/Worker 永久驻留）**：
   - 基数槽（`slot_id < baseline_cores`）永久保活（`timeout = None`）。
   - 溢出槽（`slot_id >= baseline_cores`）在 `World` 运行期被持久 `Desk` 占用，零抖动；当 `World` 销毁、线程退出后，溢出 Worker 以 `overflow_idle_ttl`（默认如 `30s`，可配）调用 `wait32(&doorbell, IdleSleeping, Some(ttl))`。
   - 超时醒来后尝试 `doorbell.compare_exchange(IdleSleeping, Retiring, AcqRel, Acquire)`：
     - 若 CAS 失败（说明并发 `spawn` 刚刚塞入了新任务）：取消缩容，照常执行新任务！
     - 若 CAS 成功：释放该槽的 `StackSegment` 与 TLS 内存，通知 `WorkerPoolHost` 注销句柄，调用 `self.close()` 归还约 2.6MiB RSS（「来自简报已测事实」）。

---

### 3.4 `join` / `detach` / `panic` / 崩溃的全竞态语义矩阵

由于 `JoinHandle` 与执行 Worker 各自独立持有 `Arc<Tcb>`（初始强引用计数 = 2），所有时序交错均无锁闭环：

| 竞态场景 | 状态与引用计数演进 | 语义保证 |
| :--- | :--- | :--- |
| **`join()` 先于线程启动/完成** | 调用方见 `state < Completed`，阻塞于 `Futex::wait32(&tcb.state, cur, None)`；Worker 完成后置 `Completed` 并 `wake_one`，丢弃 Worker 侧 `Arc`（`2->1`）；调用方醒来取走 `Output(T)`，丢弃句柄 `Arc`（`1->0` 释放 `Tcb`）。 | 精确唤醒，零忙等。 |
| **线程完成先于 `join()`** | Worker 写入 `Output(T)`，置 `Completed`，丢弃 Worker 侧 `Arc`（`2->1`）并立即回池接新活；稍后 `join()` 见 `state == Completed`，零系统调用直接取走 `Output(T)` 并释放 `Tcb`（`1->0`）。 | Worker 无需等待 `join` 即可立刻复用！ |
| **`detach`（`drop(JoinHandle)`）先于线程完成** | `Drop for JoinHandle` 仅递减 `Arc`（`2->1`），完全非阻塞；Worker 完成后自动析构 `Stage::Output(T)` 并释放最后一个 `Arc`（`1->0`）。 | 零僵尸槽位、零墓碑表。 |
| **线程内部 `panic!` 或触发 WASM Trap（`unreachable`）** | WASM：panic hook 记录详情 → 触发 trap → 外层 JS `catch` 切换至 `emergency_trap_stack` 调用 `wasm_on_worker_trap(slot_id)` → 将 `active_tcb` 置为 `Stage::Fault` + `state = Aborted` + `wake_all(&tcb.state)` → 递减 Worker 侧 `Arc` → 置位全局 `WorldFaultFlag` 唤醒所有屏障 → 销毁中毒 Worker。Native：`catch_unwind`（或 abort hook）写入同构 `Stage::Fault` + `Aborted`。 | `join()` 立即收到 `Err(JoinError::PanickedOrTrapped(FaultRecord))`；绝不静默挂死。 |
| **线程尝试 `join` 自身** | 比较 `current().id == self.thread_id()`，立即返回 `Err(JoinError::SelfJoinDeadlock)`。 | 显式防御式报错（对齐 POSIX `EDEADLK`）。 |

---

### 3.5 WASM 影子栈与 TLS 生命周期的根本解法（而非补丁）

#### 问题根源剖析
在 `wasm32-unknown-unknown + atomics` 下存在三个结构性陷阱：
1. **默认主栈踩踏**：每个新 `WebAssembly.Instance` 的可变全局变量 `__stack_pointer` 初始值与主实例相同；若在切换栈指针前执行任何带栈帧的 Rust 初始化代码（尤其 `-O0` 模式），多 Worker 会并发覆写同一块静态主栈。
2. **无硬件 Guard Page**：`SharedArrayBuffer` 内部无法调用 `mprotect(PROT_NONE)` 设缺页保护页，栈向下增长越界会静默破坏相邻堆内存。
3. **Worker 级 `__tls_base` 与逻辑线程生命周期错配**：「来自简报已测事实」指明 `wasm32` 下 `thread_local!` 析构不运行；且若 `Worker` 复用同一个 `__tls_base`，前一个线程遗留的 TLS 脏状态会泄漏给下一个线程。

#### 四步根本解法

1. **宿主预分配 + 零栈帧汇编引导（Zero-Prologue Stack Bootstrap）**：
   - `StackSegment`（默认 1MiB，16 字节对齐，支持 `Builder::stack_size` 覆盖）与原生 `.tdata/.tbss` 块在**父线程或已初始化管理上下文**中提前从共享内存分配完毕，并将 `stack_top` 与 `tls_base` 作为数字参数传给新 Worker。
   - Worker 实例化 WASM 后调用的第一个入口是使用 `core::arch::global_asm!` / 无栈帧裸入口编写的 `libos_wasm_worker_bootstrap(slot_id, stack_top, tls_base)`：第一条指令即执行 `global.set __stack_pointer` 与 `__wasm_init_tls(tls_base)`，**随后**才进入常规 Rust 函数 `worker_loop(slot_id)`。
   - *注（诚实标注「未确认」项）*：现行版本 `wasm-bindgen` 生成的 `initSync({ module, memory })` 是否会在内部自动触发一段使用默认 `__stack_pointer` 的 `__wbindgen_start` 胶水，受具体 `wasm-bindgen` 版本与构建参数影响（**未确认**，已列为第一步最小实验核验点；若存在，可通过 `wasm-ld` 导出 `__stack_pointer` 并在 JS 调用 start 前置改写，或子 Worker 直接使用最小 `WebAssembly.Instance` 导入表绕过重入初始化）。
2. **双向魔数哨兵（Stack Canary Guard）与栈平衡校验**：
   - 在 `[stack_base .. stack_base + 64]` 写入与 `slot_id` 异或的 8 个 `u64` 魔数（如 `0xC0DE_DEAD_BEEF_CAFE ^ slot_id`）。
   - 每次逻辑线程闭包返回时（以及 Debug 模式下每次 `PhaseBarrier` 汇合时），强制断言：① 当前 `__stack_pointer == stack_top`；② 栈底 64B Canary 完好无损。一旦损坏，立即触发 `FaultCode::StackOverflow` 熔断报错。
3. **逻辑线程级 `libos::tls::LocalKey<T>` 取代裸 `std::thread_local!`**：
   - 静态守卫禁止 `engine` 直接使用 `std::thread_local!`。
   - `libos` 将当前运行中的 `*const Tcb` 保存在 Worker 槽位（及一个仅存裸指针、零堆分配的底层 `#[thread_local] static CURRENT_TCB: Cell<usize>`，进入 `Tcb` 时置位，退出时清零）。
   - `libos::tls::LocalKey<T>` 的数据与 `drop_fn: unsafe fn(*mut u8)` 存储在 **`Tcb.tls` 表**中！当逻辑线程闭包退出时，`Tcb::run_tls_destructors()` 参照 POSIX `PTHREAD_DESTRUCTOR_ITERATIONS`（最多 4 轮）逆序完整调用所有 `Drop`，**在 Native 与 WASM 上达成 100% 一致的确定性析构与零跨线程污染**！
4. **消除对 `std` 内部 TLS 的隐式依赖**：
   - 因 `libos::sync::{Mutex, Condvar, mpsc, PhaseBarrier}` 与 `libos::thread::{current, park, unpark}` 全部基于 `Tcb` 与 `FutexPort` 构建，`engine` 热路径完全不触发 `std::thread::current()` 的懒加载 TLS 分配。

---

### 3.6 线程子系统是否应设计为“可替换后端”？

- **在 1:1 独立栈模型族内（`NativePthread` / `WasmWorkerPool` / `EmscriptenPthread` / `FaultInjectingMock`）：应当且天然支持可替换！** 它们都满足 `RawThreadBackend` 的同一契约（允许闭包在任意调用深度同步调用 `Futex::wait32` 阻塞），切换成本为零。
- **能否在 `pthread` 门面之下无缝替换为“无栈切换的协作式 M:N Task 池”？必须诚实回答：不能！**
  在标准 `wasm32-unknown-unknown` 上，WASM 虚拟机调用栈不可由用户态保存与切换；只要上层闭包在普通同步栈帧内执行阻塞 `recv()` 或 `Condvar::wait()`，底层 `DedicatedWorker` 就必然被挂起。若未来因股票数扩展至 $N=1,000+$ 需要 M:N 调度，正确边界是在 `engine` 调度层使用显式分片执行器（或等待未来浏览器标准化的 Wasm Stack Switching），**绝不在 `RawThreadBackend` 层伪造语义不全的“假 pthread”**。

---

## 4. 同步与等待原语

### 4.1 `Mutex` / `Condvar` / `channel`：为何采用“基于 `FutexPort` 的单份可移植实现”而非裸用 `std`

「来自简报已测事实」指出：`wasm32+atomics` 的 `std` 中 `Mutex`/`Condvar`/`mpsc` 虽基于 futex，但 **`std::time::Instant::now()` 在 `wasm32-unknown-unknown` 默认不可用**。这带来一个致命连锁反应：
- 调用 `std::sync::Condvar::wait_timeout` 在 WASM 上会**直接触发 `unreachable` 崩溃**；
- 调用 `std::sync::mpsc::Receiver::recv_timeout` 在 WASM 上同样会**直接崩溃**；
- 裸用 `std` 无法接入测试用确定性时钟 `ManualClock`，也无法在某个 Worker 崩溃时广播熔断唤醒。

因此最佳工程解是：**不在平台层重复造两套轮子，而是在 `libos::sync` 中基于 `FutexPort + ClockPort` 编写唯一一份 ~400 LoC 的零 `cfg` 可移植实现**：
- **`libos::sync::Mutex<T>`**：32 位状态字（`0: Unlocked`, `1: LockedUncontended`, `2: LockedContended`）。无竞争路径仅 1 次 `compare_exchange`（与 `std` 汇编级等价，开销 0%）；竞争路径读取 `WaitPolicy` 执行有界自旋后调用 `FutexPort::wait32`。
- **`libos::sync::Condvar`**：单调序列号 `seq: AtomicU32`，完整支持 `wait`、`wait_timeout(guard, dur)`、`wait_until(guard, deadline)`，两端及 `ManualClock` 语义完全一致。
- **`libos::sync::mpsc`（及高频 1:1 可选 `spsc`）**：无锁快路径 + 空队列 `FutexPort::wait32` 挂起，支持 `recv`、`try_recv`、`recv_timeout`，零 `std::thread::current()` TLS 触碰，关闭/熔断时显式返回 `RecvError::Disconnected | WorldAborted(FaultCode)`。

### 4.2 一等公民 `PhaseBarrier`（两阶段 Tick 相位同步器）

针对引擎「决策∥ → 撮合∥ + commit 前同步」的核心拓扑，`libos::sync::PhaseBarrier` 必须作为 **LibOS 一等公民**提供（避免上层用 `Mutex + Condvar` 拼凑出唤醒 100 线程抢同一把锁的锁护航灾难）：

- **协调者-工作组分离拓扑（Split-Phase Coordinator/Worker Barrier）**：
  - `CoordinatorBarrierHandle::start_phase_and_wait(&self) -> Result<PhaseToken, BarrierError>`：
    1. 将 `pending_workers` 置为 $N$；
    2. 递增 `phase_seq: AtomicU32`（低 30 位为相位号，最高位 `FAULT_BIT` 为熔断位，次高位 `SHUTDOWN_BIT` 为优雅停机位），调用一次 `FutexPort::wake_all(&phase_seq)`——**$N$ 个 `Desk` 唤醒后零写争用立即并行开跑**！
    3. 协调者按 `WaitPolicy.coordinator_spin_rounds` 短自旋观察 `done_seq`，未完成则 `FutexPort::wait32(&done_seq, ...)`。
  - `WorkerBarrierHandle::wait_next_phase(&self)` / `complete_phase(&self)`：
    1. 完成当前阶段时仅执行一次 `pending_workers.fetch_sub(1, AcqRel)`；**只有最后一个完成的 `Desk`（返回值 == 1）** 递增 `done_seq` 并调用 `FutexPort::wake_one(&done_seq)` 唤醒协调者（将 $N$ 次系统调用压缩为 **1 次**！）。
    2. 随后 `Desk` 直接等待下一个 `phase_seq` 推进。
  - **熔断联动**：任一 Worker 崩溃时，`FaultPort` 置位 `phase_seq |= FAULT_BIT` 并 `wake_all`，所有卡在屏障上的线程在微秒内全部收到 `Err(BarrierError::Aborted(FaultRecord))` 安全退出。

### 4.3 用纯数据配置 `WaitPolicy`（而非代码分支）表达两端与负载差异

所有等待原语只接收同一个纯数据结构 `WaitPolicy`，内部代码**零平台 `if/cfg`**：

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WaitPolicy {
    /// 普通工作线程进入 futex 前的最大自旋轮数（超额订阅时必须为 0）
    pub worker_spin_rounds: u32,
    /// 协调线程等待相位收敛时的最大自旋轮数
    pub coordinator_spin_rounds: u32,
    /// 指数退避上限（每次自旋执行 1 << min(step, backoff_cap) 次 core::hint::spin_loop()）
    pub backoff_shift_cap: u8,
    /// 自旋未果、即将进入 futex 前是否执行一次 yield_now
    pub yield_before_park: bool,
}
```

在 `World` 初始化时，由纯函数 `WaitPolicy::derive(hw: HardwareFacts, active_threads: usize)` 计算默认配置（并允许基准测试显式覆盖注入）：
- **非超额订阅态（`active_threads <= hw.logical_cores`，如 16 核跑 $\le 16$ 线程）**：`worker_spin_rounds = 128`, `coordinator_spin_rounds = 512`。微秒级相位差直接在用户态寄存器自旋消化，规避内核 `futex` 或 V8 `Atomics.wait` 上下文切换成本。
- **超额订阅态（`active_threads > hw.logical_cores`，如 16 核跑 $G+N+1=102$ 线程）**：**自动将 `worker_spin_rounds` 与 `coordinator_spin_rounds` 降为 `0`！** 因为在 102 个线程争抢 16 个物理核时，前 16 个到达屏障的线程每自旋 1 微秒，都在直接剥夺尚未被 OS 调度上核的后 86 个 `Desk` 线程的 CPU 时间！用一套物理自洽的参数表，同时治好 Native 与 WASM 的超额订阅尾延迟。

---

## 5. 时间与定时

### 5.1 WASM 跨 Worker 单调 `Instant` 统一方案（解决 `timeOrigin` 偏移陷阱）

在浏览器中，直接使用各 Worker 内的 `self.performance.now()` 存在两个隐蔽陷阱：
1. **起点不一致**：W3C 规范中每个 `DedicatedWorker` 的 `performance.now()` 是相对于**该 Worker 自身创建时刻** `self.performance.timeOrigin` 起算的！第 17 号扩容 Worker 比第 1 号预热 Worker 晚创建 500ms，其裸 `performance.now()` 就会比第 1 号小 500ms，跨线程传递 `Instant` 会算出负耗时！
2. **`f64` 尾数精度损失**：若在 JS 中直接计算 `(performance.timeOrigin + performance.now()) * 1e6`，由于 Unix 纪元毫秒数约 $1.79 \times 10^{12}$，IEEE-754 `f64`（53 位有效尾数）在乘以 $10^6$ 前后仅剩约 $0.2\mu\text{s}$ 最低位精度，易产生舍入抖动。

**精确统一解法**：
1. 在 COOP/COEP 已启用环境下（「来自简报已测事实」需 COOP/COEP），Chromium 提供 $5\mu\text{s}$ 级高精度 `performance.now()`。
2. `WorkerPoolHost` 初始化时记录一次基准 `rootTimeOriginMs = performance.timeOrigin`。
3. 每个 Worker 创建时，在 JS 侧用小差值计算一次精确整数偏移：
   `workerOffsetNs = BigInt(Math.round((self.performance.timeOrigin - rootTimeOriginMs) * 1_000_000))`
   写入该 `WorkerSlot.clock_offset_ns`（小差值完全落在 `f64` 高精度区间，无大数吞小数问题）。
4. 运行期 `ClockPort::now()` 计算 `candidate = slot.clock_offset_ns + (js_perf_now() * 1_000_000.0) as u64`，并通过全局单调锚点 `GLOBAL_MAX_NS.fetch_max(candidate, Relaxed)` 夹紧返回 `Instant(candidate.max(prev))`，保证全池任意两线程间严格满足因果单调不减。
5. **Native 端**：调用 `clock_gettime(CLOCK_MONOTONIC)`（Linux `x86_64` 走 vDSO 用户态页读取，耗时约 15~20ns），减去进程启动锚点得到同构 `Instant(u64)`。

### 5.2 `sleep` 与 `timeout` 的统一语义

- **所有对外带时限 API 统一内部转换为绝对单调截止点 `deadline = clock.now() + timeout`**：
  - 每次 `FutexPort::wait32(atom, expected, Some(remaining))` 被虚假唤醒时，重算 `remaining = deadline.saturating_duration_since(clock.now())`；若为 0 且条件仍未满足，确定性返回 `TimedOut`，绝不因虚假唤醒无限延长等待。
- **WASM `sleep(duration)`**：在静态常量零值 `static NEVER_WOKEN: AtomicU32 = AtomicU32::new(0)`（或绑定 `WorldFaultFlag` 以支持熔断打断休眠！）上执行 `memory.atomic.wait32(&WORLD_FAULT_FLAG, 0, duration_ns)`——既实现了零 `setTimeout` 轮询的高精度休眠，又附带了“一旦全局崩溃可立即提前打断 `sleep` 退出”的优雅性质！

### 5.3 确定性可注入时钟 `ManualClock`（测试专用）

- 定义轻量 `Clock` 句柄（生产态 `SystemClock` 为零大小类型 ZST；测试态 `ManualClock` 内部维护 `now_ns: AtomicU64` 与按 `deadline` 排序的最小堆等待表 `Mutex<BinaryHeap<ScheduledWake>>`）。
- 当被测代码在子线程调用 `clock.sleep(10s)` 或 `condvar.wait_timeout_with(&clock, guard, 10s)` 时：
  1. 在 `ManualClock` 堆中注册 `{ deadline, waiter_futex }` 并递增 `parked_timers` 计数；
  2. 在 `waiter_futex` 上挂起（附带物理 5,000ms 看门狗上限，确保即便测试写错也绝不突破仓库 10s 单测红线）。
- 测试主控线程调用 `clock.advance_after_parked(expected_waiters, Duration::from_secs(10))`：原子推进虚拟时间并逐一 `wake_all` 到期 `waiter_futex`。**模拟数小时的超时与撮合节拍在 Native 与 WASM 单测中均可在数毫秒内确定性跑完。**

---

## 6. Server 与 `tokio` 的边界及共享 `ServiceCore`

### 6.1 边界切分原则：同步内核居中，异步/消息外壳贴边

- **`engine` 绝不知道 HTTP、WebSocket、`tokio`、`axum` 或浏览器 `postMessage` 的存在**。
- **为什么 `advance_loop` 必须在 `engine` 内以同步线程运行？**
  `World::step_tick()` 每 Tick 要通过 `PhaseBarrier` 驱动 $N$ 个同步 `Desk` 线程并阻塞等待提交完成。将其放在独立同步协调线程（Native 独立 OS 线程 / WASM Root `DedicatedWorker` #0）中：
  1. Native 端**绝不阻塞 `tokio` 异步工作线程**，也无需每 Tick 做 `tokio::task::spawn_blocking` 跨池投递；
  2. Browser 端无需引入 `tokio`，Root Worker #0 直接运行**完全同一份** `ServiceCore::run_loop()` 代码！

```mermaid
flowchart LR
    subgraph BrowserMode["Stage 1: 浏览器单机模式"]
        UI["UI Page (Main Thread)"] <-->|"postMessage\n(CommandBytes / EventBytes)"| W0["Root DedicatedWorker #0\n运行 engine::ServiceCore::run_loop()"]
        W0 <-->|"PhaseBarrier / mpsc"| WPool["Elastic Worker Pool\n(Group + N Desks + Reclaimer)"]
    end

    subgraph ServerMode["Stage 2: Native 服务端模式"]
        Client["Web / Desktop Client"] <-->|"HTTP / WebSocket"| Axum["tokio + axum 边缘层\n(无锁读 PublishedSnapshot /\n非阻塞投递 CommandMailbox)"]
        Axum <-->|"CommandMailbox +\nEdgeNotifySink"| Coord["独立 OS 协调线程\n运行 engine::ServiceCore::run_loop()"]
        Coord <-->|"PhaseBarrier / mpsc"| OsThreads["Native OS Threads\n(Group + N Desks + Reclaimer)"]
    end
```

### 6.2 两端共享 `ServiceCore` 的精确形状（命令 / 事件 / 快照契约）

```rust
/// 1. 命令入口契约（全数值标识：SecurityId(u32), AccountId(u64), PriceTicks(i64), LotQty(u64)）
pub struct CommandEnvelope {
    pub req_id: RequestId,       // u64，边缘层据此关联 HTTP oneshot 或前端 Promise
    pub session_id: SessionId,   // u64
    pub cmd: EngineCommand,      // PlaceOrder | CancelOrder | SetSimPace | RequestSaveImage | Shutdown
}

/// 2. 事件出口契约（批量定长结构为主，无热路径字符串拼接）
pub struct EngineEventBatch {
    pub tick_seq: u64,
    pub monotonic_ns: u64,
    pub receipts: Vec<CommandReceipt>, // Accepted { req_id, order_id } | Rejected { req_id, reason: RejectCode }
    pub trades: Vec<TradeExecution>,
    pub tick_summary: Option<TickCommitSummary>,
    pub fatal_fault: Option<FaultRecord>,
}

/// 3. 无锁只读热快照 + 确定性存档镜像
pub struct PublishedWorldView {
    pub tick_seq: u64,
    pub quotes: Box<[SecurityQuoteSnapshot]>, // 按 SecurityId 稠密索引，O(1) 无锁读取
    // 盘口深度、指数摘要等只读视图
}

/// 边缘通知窄接口（非阻塞！）
pub trait EdgeSink: Send + Sync + 'static {
    fn on_event_batch(&self, batch: EngineEventBatch);
    fn on_snapshot_published(&self, view: Arc<PublishedWorldView>);
}
```

- **双端接入方式**：
  - **Native (`edge-native`)**：`axum` 的 `POST /api/commands` 生成 `req_id`，在边缘层 `DashMap<RequestId, oneshot::Sender<CommandReceipt>>` 登记后调用非阻塞 `service_handle.try_submit(envelope)`（队列满显式返回 HTTP 429/503 结构化错误）；`EdgeSink::on_event_batch` 完成 `oneshot` 回填并向 WebSocket `broadcast` 推送（注意：`tokio::sync::mpsc::Sender::try_send` 与 `oneshot::Sender::send` 均原生支持在非 `tokio` 的同步 OS 线程中无锁调用！）；`GET /api/quotes` 直接读取原子替换的 `Arc<PublishedWorldView>`，**零锁等待引擎 Tick**。
  - **Browser (`edge-wasm`)**：UI 主线程 `worker0.postMessage(encodedCmd)` → Worker #0 的 `onmessage`（或在批量模式下由独立桥接微通道写入 `CommandMailbox` + `Futex::wake_one`）入队；Worker #0 每 Tick 提交后通过 `EdgeSink` 将增量事件/视图经 `postMessage`（大缓冲走 `Transferable` `ArrayBuffer`）推回主线程 UI。

---

## 7. 契约测试体系、边界守卫与性能预算验证

### 7.1 “同一份契约测试双端各跑一遍”的一等机制

在 `crates/libos-contract-tests` 中统一编写平台无关的测试函数，通过声明宏同时生成两套运行器入口：

1. **核心关键点（WASM 测试宿主必须与真实运行拓扑同构）**：
   - 不能把阻塞契约测试直接跑在浏览器主线程（主线程禁止 `Atomics.wait`）。
   - WASM 契约运行器启动一个本地带 `Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp` 响应头的轻量测试静态服务，复用**单个常驻 Headless Chromium 实例**（避免每条用例重启浏览器耗时），主线程挂载真实的 `WorkerPoolHost`，将测试驱动分发进 **Root `DedicatedWorker` #0** 执行；同时单设一组**主线程负向契约用例**，专门断言在主线程误调 `join()` / `sleep()` / `Mutex::lock()`（竞争挂起路径）时立即返回结构化 `BlockingForbiddenOnHostMainThread` 错误而非未捕获异常。
2. **严守 10 秒硬上限与多核并发（对齐仓库测试铁律）**：
   - 普通契约用例全部使用短 Fixture + `ManualClock`（如池容量设为 `baseline = 2, overflow -> 8`，单条耗时 `< 100ms`）。
   - Native 端由外部进程树监控器（Process-tree Deadline Supervisor）包裹，配置每 case `10,000ms` 硬超时与整命令 `10,000ms` 上限，显式开启多线程并发执行；WASM 端在同一预热 Chromium 实例内分片并行/快速批跑，整包普通契约测试控制在 `3~6s` 内完成。

### 7.2 静态平台边界守卫（`ci-arch-guard`，`< 500ms`）

将该检查作为每次测试必跑门禁，三重防线双重保险：
1. **源码扫描守卫**：禁止 `crates/libos/src/pal/` 与 `crates/edge-wasm/` 之外出现任何 `cfg(target_arch`、`cfg(target_os`、`cfg(target_family`、`wasm32`、`wasm_bindgen`、`web_sys`、`js_sys`。
2. **Rust 编译器级 `clippy::disallowed_types` / `disallowed_methods`**：在 `crates/engine/clippy.toml` 中直接封禁 `std::thread::spawn`、`std::thread::sleep`、`std::time::Instant`、`std::sync::Condvar`、`std::sync::mpsc`、`std::thread_local!`，强制走 `libos::*`，编译期即报错。
3. **依赖图守卫**：校验 `cargo tree -p engine` 不包含 `tokio`、`axum`、`wasm-bindgen`、`libc`。

### 7.3 确定性故障注入矩阵（`libos/fault-injection`）

| 故障维度 | 注入手段 | 验收断言（两端一致） |
| :--- | :--- | :--- |
| **Worker 崩溃 / Trap** | 在第 $k$ 个 `Desk` 线程执行至 `PhaseBarrier` 前注入真实 trap（WASM 执行 `core::arch::wasm32::unreachable()`，Native 触发受控 panic/trap hook） | 其余所有卡在 `PhaseBarrier` 的线程与协调者的 `join()` 必须在 `< 100ms` 内醒来并拿到 `FaultRecord`；WASM 中毒 Worker 被销毁且池容量统计无泄漏。 |
| **池硬上限耗尽** | 测试池实例配置 `baseline = 2, hard_cap = 4`，同步阻塞 4 个线程后发起第 5 次 `spawn` | 第 5 次 `spawn` 立即非阻塞返回 `Err(SpawnError::HardLimitExceeded { limit: 4 })`，已运行 4 线程不受影响。 |
| **`join` / `detach` / 缩容全交错** | 在 `Tcb` 的 4 个状态切换点与 `WorkerSlot` 的 `IdleSleeping -> Retiring` CAS 前注入确定性交错屏障 | 1,000 次交错循环零死锁、零悬垂指针、零任务丢失、栈 Canary 100% 完好。 |

### 7.4 性能预算（`≤ 5%` / `≤ 30%`）科学评测方法

性能基准归类为显式长验收套件（受外部进程树监控器 **共享 300,000ms 硬截止时间** 约束，固定预留最后 `1,000ms` 清理）：
1. **同核绑定与去噪**：Native 与 Headless Chromium 均绑定同一组物理/逻辑核（如 `taskset -c 0-15`），预热 200 Ticks 后采集 2,000 Ticks 的 `p50` / `p95` / `p99` 单 Tick 耗时，采用 A-B-A-B 交错配对运行消除温度漂移。
2. **预算 1（LibOS 包装自身开销 $\le 5\%$）**：
   - 在 Native 上对比「直接调用 `std::thread` + 原生 `futex`/`pthread_barrier` + `CLOCK_MONOTONIC` 的裸基准」与「经由 `libos` 门面的同一负载」：验证 $(T_{\text{LibOS-Native}} - T_{\text{Raw-Native}}) / T_{\text{Raw-Native}} \le 5\%$。
3. **预算 2（WASM 对比 Native 端到端差距 $\le 30\%$）**：
   - 运行完全同一份 `engine::ServiceCore` + `World`（覆盖 $N=16$ 满核档与 $N=50, 100$ 超额订阅档），对比 Chromium 153 `DedicatedWorker` 池与 Native 的端到端吞吐及 `p50` Tick 延迟：验证 $(T_{\text{WASM}} - T_{\text{Native}}) / T_{\text{Native}} \le 30\%$。

---

## 8. 四个备选整体架构对比与推荐决策

### 8.1 备选方案定义

- **方案 A（推荐）：弹性共享内存 Worker 池 + 零开销 Pthread 门面（`wasm32-unknown-unknown` + `wasm-bindgen` + Elastic Shared-Memory Pool）**
  按逻辑核数 $C$ 预热 `DedicatedWorker`，`Arc<Tcb>` 与 `WorkerSlot` 解耦，快路径共享内存 `futex` 直传，阻塞超基数时经主线程 `WorkerPoolHost` 异步无封顶扩池 + 空闲 TTL 缩容；`engine` 保持一股一持久线程与同步阻塞原语零改动。
- **方案 B：固定核数 Worker 池 + 协作式状态机/Actor 化引擎（Fixed $C$-Worker Pool + Cooperative Task Engine）**
  Worker 数严格锁死为逻辑核数 $C$（绝不扩池）；重写上层 `engine`，取消持久阻塞 `Desk` 线程与阻塞 `recv`/`Condvar`，将 100 个 `Desk` 改造为非阻塞状态机分片调度在 $C$ 个固定工作线程上。
- **方案 C：Emscripten Pthread 宿主路线（`wasm32-unknown-emscripten` + `PROXY_TO_PTHREAD`）**
  放弃 `wasm32-unknown-unknown` 与 `wasm-bindgen`，改用 Emscripten 工具链编译 Rust，直接依赖 Emscripten C/JS 运行时的 `pthread_create` 与池化扩池机制。
- **方案 D：基于 Asyncify / Wasm 栈切换的用户态 M:N 协程门面（Stack-Swapping Green Threads over Fixed $C$-Worker Pool）**
  上层保持同步 `spawn`/`recv`/`Condvar` 不变，底层固定 $C$ 个 Worker，通过 Binaryen `Asyncify`（全栈插桩展开/重放至线性内存）或实验性 Wasm Stack Switching 在 `Futex::wait32` 处保存调用栈并让出 Worker。

### 8.2 统一五维评分矩阵（满分 5 分，越高越优）

| 评价维度 | 方案 A：弹性共享内存池 + Pthread 门面（推荐） | 方案 B：固定核数池 + 协作式状态机引擎 | 方案 C：Emscripten Pthread 宿主 | 方案 D：Asyncify / 栈切换 M:N 门面 |
| :--- | :---: | :---: | :---: | :---: |
| **1. 平台解耦度** | **5.0**<br>差异 100% 收敛在 `libos/pal`，上层零 `cfg`、零异步传染 | **3.5**<br>虽无平台 `cfg`，但迫使业务层迁就非阻塞状态机写法 | **2.5**<br>构建链与前端宿主强绑 `emsdk` 全局胶水，与 `wasm-bindgen` 生态割裂 | **4.0**<br>源码解耦好，但后处理字节码插桩强耦合构建管线 |
| **2. 与简报目标契合度** | **5.0**<br>完全满足“上层保持 native 写法、一股一持久线程、核数预热+超基数扩池”全部硬约束 | **2.0**<br>直接违背“上层保持 `std::thread` / blocking `recv` 不改”的核心要求 | **3.0**<br>「来自简报已测事实」明确指出 `wasm-bindgen` 现版本与 Emscripten 目标不兼容 | **3.5**<br>满足接口形态，但 `Asyncify` CPU 开销极易击穿 $\le 30\%$ 端到端预算 |
| **3. 性能上限** | **4.0**<br>$N \le C$ 接近原生上限；$N=100 > C$ 受限于宿主 OS/Worker 唤醒物理成本 | **5.0**<br>零超额订阅上下文切换、最佳缓存局部性、内存恒定 $O(C)$ | **4.0**<br>与方案 A 同属 1:1 Worker 物理模型，受同等 OS 调度约束 | **2.0**<br>`Asyncify` 对全调用链插桩带来显著指令膨胀与正常路径减速；原生 WasmFX 尚未成熟 |
| **4. 实现与验证成本** | **4.0**<br>核心机制仅 ~800 LoC，状态机正交清晰，易于确定性注入测试 | **2.0**<br>需大规模重写 `engine` 并发模型与全套测试 | **3.0**<br>省去自研池，但需手写全套 C-ABI / JS 桥接替代 `wasm-bindgen`，且黑盒调试困难 | **1.5**<br>共享内存多 Worker 下手写栈重入与 Rust 影子栈/TLS 协同极易出编译器级疑难杂症 |
| **5. 风险可控性** | **4.5**<br>原语行为全部在自身可控代码内，崩溃隔离与哨兵检查透明可控 | **3.5**<br>大改业务逻辑引入回归与交易语义漂移风险高 | **2.5**<br>`strict` 行为受限于 Emscripten 内部演进，工具链双轨维护负担重 | **1.5**<br>规范未定型或插桩性能失控风险极高 |
| **综合加权总评** | **4.55 / 5.0（明确首选）** | **3.20 / 5.0** | **3.00 / 5.0** | **2.50 / 5.0** |

### 8.3 明确推荐结论与“什么实证证据会让我改变推荐”

**明确推荐：方案 A（弹性共享内存 Worker 池 + 零开销 Pthread 门面）**。它是唯一同时满足「上层 `engine` 保持 100% 同步 Native 写法不改」、「兼容 `wasm32-unknown-unknown` + `wasm-bindgen` 技术栈」且「自身包装开销趋近 0%、状态机完全自主可控」的方案。

**可证伪承诺——以下两条实证证据中若任一条在 Step 0 实验中出现，将触发推荐修正**：

1. **证伪条件 1（超额订阅唤醒墙）**：
   若在绑 16 核的 Step 0 实测中，当 $N=100$（共 102 个持久阻塞 Worker）时，即便使用了零锁争用 `PhaseBarrier` 与 `WaitPolicy(spin=0)`，**仅因 Chromium/OS 每 Tick 两次唤醒 100 个 Worker 的固定调度延迟**就导致 WASM 端到端耗时稳定超出同核 Native **$> 30\%$**（且确认瓶颈在 `memory.atomic.notify` 跨核唤醒而非计算逻辑）：
   - *修正动作*：**不推翻方案 A 的 LibOS 内核**（仍保留全套 4 Ports、`PhaseBarrier` 与弹性池供通用 `spawn` 使用），但向用户用实测数据提议对 `engine` 的 `Desk` 映射做**一处最小拓扑参数化**——将 $N=100$ 个 `Desk` 静态分片绑定到 $K = \text{available\_parallelism}()$（如 16）个持久 `DeskShard` 线程上（每线程顺序跑 ~6 个 `Desk`，依然 100% 保持同步 `PhaseBarrier` + 阻塞线程写法，但活跃 Worker 恒定等于物理核数 16，彻底消除超额订阅唤醒墙与额外 $86 \times 2.6\text{MiB}$ 内存开销）。
2. **证伪条件 2（工具链 ABI 硬阻塞）**：
   若在当前项目锁定的 Rust nightly + `wasm-bindgen` 版本下，发现多 Worker 共享内存重入存在无法通过自定义 50 行 JS `WebAssembly.Instance` 引导层规避的底层编译器级 ABI 缺陷（概率极低，**未确认**）：
   - *修正动作*：仅在此时才重新评估边缘桥接改用纯 C-ABI + 轻量手写 JS 宿主（仍留在 `wasm32-unknown-unknown`），除非 LLVM `wasm32-unknown-unknown` 原子指令生成本身存在缺陷才退向方案 C（Emscripten）。

---

## 9. 演进路径（简述）

遵循 TDD 与小步可独立验证原则，按以下 5 步推进（无需兼容旧内部协议，每步均可独立通过测试闭环）：

1. **Step 0 — 最小可证伪实验（1~2 天，独立隔离目录/分支 Spike）**：
   构建零业务依赖的 500 LoC 原型，在 16 核环境下跑通 Chromium 153「16 核预热 → 102 阻塞 Worker 异步扩池 → 1,000 次 `spawn+join` 零泄漏 + Canary 校验 → 注入 Worker trap 毫秒级熔断唤醒」，并产出 `LibOS-Native vs Raw-Native (≤5%)` 与 `WASM vs Native (≤30%, N=16/50/100)` 的实测基线报告，锁死「未确认」的 `wasm-bindgen` 子 Worker 引导细节。
2. **Step 1 — 落地全新 `crates/libos` 与双端契约测试套件**：
   按红→绿→重构顺序，先写 `crates/libos-contract-tests`（涵盖 `Futex`、`Clock/ManualClock`、`Tcb` 全竞态、`TlsTable` 析构、弹性扩缩池、`PhaseBarrier`、主线程防阻塞负向测试、故障注入）与 `ci-arch-guard` 静态守卫，再实现 `pal::native` 与 `pal::wasm_pool`，双端在 10s 单测红线内全绿。
3. **Step 2 — `crates/engine` 零 `cfg` 接入与同步 `ServiceCore` 收口**：
   将 `engine` 内的线程、锁、通道、相位同步与时钟统一切换至 `libos`（由 `clippy::disallowed_types` 与 `ci-arch-guard` 强制验明正身：零 `cfg`、零 `tokio`、零 `std::time::Instant`），并将同步 `advance_loop` 与 `Command / Event / PublishedWorldView` 收敛进 `engine::ServiceCore`，用 `ManualClock` 跑通双端确定性引擎契约测试（同时由独立 subagent 复核未改变任何大 A 交易撮合语义）。
4. **Step 3 — 接入双端薄外壳（`edge-native` 与 `edge-wasm`）并清理旧抽象**：
   Native 端让 `tokio`/`axum` 退居纯边缘转发；Browser 端用主线程 `WorkerPoolHost` + Root Worker #0 承载同一 `ServiceCore`。彻底删除历史遗留的 `facade_slot`、`wait/wake_epoch`、`tombstone` 等旧实现与死代码。
5. **Step 4 — 全量长验收与性能预算门禁固化**：
   在 300,000ms 进程外 deadline supervisor 监管下跑通双端完整模拟验收与配对性能基准，将 `≤ 5%` 包装开销、`≤ 30%` WASM 端到端差距及 `ci-arch-guard` 固化为持续回归守卫。
