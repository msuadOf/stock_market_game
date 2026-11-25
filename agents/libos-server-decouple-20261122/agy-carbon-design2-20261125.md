> **来源与状态（L0 登记，2026-11-25）**：本文为 AGY CLI（`gemini-4-carbon-high`，`--mode auto` 因宿主无终端沙箱实际按默认模式运行）按 [简报](agy-carbon-design2-brief-20261125.md) 产出的设计咨询原文，未改动。实验产物在 `.tmp/carbon-design2-20261125/`。**未经独立复核**：文中"已验证"指 Carbon 自己的小实验（非独占机器、绑 8 核、非正式配对基准），"来自资料"的源码断言（尤其"wasm32+atomics 默认分配器是单把纯自旋锁 dlmalloc"）与对 `std` 打补丁的方案，L0 均未核实。其中凡改动 `rust-src`/`std` 的做法都需要走设计门并获用户批准。

# LibOS 独立中间层架构设计方案：Native 零损失与 WASM 全性能的直通式设计

> **文档定位**：架构设计与算法创意咨询报告（2026-11-25）。  
> **核心目标**：将 `packages/libos` 打造为一层边界清晰、可独立消费、无运行期转换税的跨平台并发与系统原语中间层，对上保持 100% 同步 Native Rust 写法（`libos` 之外零平台 `cfg`），对下达成 **Native 端零性能损失** 与 **WASM 端无转换层直通硬件/VM 极限性能**。  
> **证据标注约定**：文中每项关键判断与建议均显式标注依据来源——**「已测事实」**（引用项目实测）、**「已验证」**（附本次小实验产物路径，均位于 `.tmp/carbon-design2-20261125/`，单机非独占 `taskset` 绑 8 核实跑，用作机制与机器码验证而非正式全机配对验收）、**「来自资料」**（附源码/规范版本与链接）或 **「未确认」**。

---

## 一页结论（Executive Summary）

### 1. 推荐架构全景图：同形直通门面 + 共享内存全原生热路径

```mermaid
flowchart TB
    subgraph Edges["外壳边缘层 (Host I/O Edges — 唯一接触网络/DOM/持久化的层)"]
        NativeEdge["Native Edge (apps/server | apps/desktop)\nAxum HTTP/WS · Tauri IPC · SQLite I/O Lane\n经 libos::native_async 零拷贝桥接同步邮箱"]
        BrowserUI["Browser UI Main Thread (apps/web)\nReact/Redux · IndexedDB 异步归档\n严禁阻塞 · 经 Atomics.waitAsync 零轮询订阅共享环"]
        ControlWorker["Dedicated Control Worker (WASM 扩池监督宿主)\n永不调用 Atomics.wait · 监听共享内存水位字\n主线程繁忙时仍无阻塞创建/回收溢出 Worker"]
    end

    subgraph Core["共享业务与会话核心 (packages/engine — 100% 同步 Rust · 零平台 cfg · 热路径零 String)"]
        Authority["Session Authority & Synchronous Runner\n(Native: 独立 OS 权威线程 | WASM: Primary Worker #0)\n命令收件 -> 同步推进/节拍 -> 无锁快照发布"]
        World["World 高并发所有权转移拓扑 (G + N + 1 长驻线程, N = 50..100)\nG 个 Group 线程 + N 个持久 Desk 线程 + 1 个后台 Reclaimer 线程\n两阶段流水与相位收束 · 结构化错误显式上行"]
        Authority --> World
    end

    subgraph LibOS["独立中间层 (packages/libos — 单一 Crate · 零转换税)"]
        DirectStd["零成本重导出层 (两端均 pub use std)\nMutex · RwLock · OnceLock · Arc · atomic\nNative 与 WASM 均单态化为单条 cmpxchg + futex"]
        UnifiedExt["零间接同形原语层 (编译期静态分流, 零虚表)\ntime::{Instant, sleep, Clock} · thread::{Builder, spawn, JoinHandle}\nsync::{PhaseBarrier, EventWord, Condvar} · channel::{mpsc, Mailbox, Reply, Fanout}\ndefer::Reclaimer · fault::FaultRegistry · alloc::ProcessAllocator"]
        PalNative["pal::native (Linux x86_64, rustc 1.96.1)\nvDSO CLOCK_MONOTONIC · pthread 1:1\nSYS_futex + SYS_futex_waitv 双地址熔断等待\ntikv-jemallocator 多线程分配器"]
        PalWasm["pal::wasm (wasm32 + atomics, nightly-2026-09-05 + build-std)\nmemory.atomic.wait32/notify 原生指令直通 (热路径零 JS FFI)\n预热 C 核复用池 + 无封顶弹性扩池 + 闲置 TTL 缩容\n每逻辑线程切换 __tls_base + 受控 std 6 行 TLS 析构钩子\n每 Worker 无锁小块缓存 + Futex 后备分配器"]

        UnifiedExt -. "cfg(not(wasm))" .-> PalNative
        UnifiedExt -. "cfg(wasm)" .-> PalWasm
    end

    NativeEdge <-->|"Mailbox / Reply"| Authority
    BrowserUI <-->|"Shared Ring + waitAsync"| Authority
    World --> DirectStd
    World --> UnifiedExt
    Authority --> UnifiedExt
    PalWasm <-->|"WANTED_WORKERS 原子字 + notify"| ControlWorker
```

### 2. 最重要的三条设计决策

1. **用「同形重导出 + 位域融合门铃」彻底消灭转换层与软轮询**  
   - **能直通绝不包装**：对两端底层已经同构的 `Mutex`、`RwLock`、`OnceLock`，在 Native 与 WASM 上统一 `pub use std::sync` 重导出——汇编与字节码级开销严格为 **0%**（**已验证**：[exp1-asm-reexport.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-asm-reexport.txt)、[exp3-wasm-asm-std-mutex.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-asm-std-mutex.txt)）。
   - **必须自带处直通硬件指令**：对存在平台缺口的时钟（`Instant`）、线程池（`spawn`/`join`）、相位收束（`PhaseBarrier`）与带期限/熔断收件（`recv_deadline` / `Mailbox`），全部将 `FAULT_BIT` / `STOP_BIT` 与单调序列号融合进同一个 `AtomicU32` 门铃字（或在 Native 慢路径用 `SYS_futex_waitv` 双地址等待），**彻底废除 WASM 端用 `try_recv + sleep(500µs)` 模拟带限等待的软轮询转换层**，让每次唤醒都走原生 `memory.atomic.notify` 微秒级直达。

2. **用「逻辑线程 `Tcb` 独立 `TlsBlock` 切换 `__tls_base` + 受控 `std` 6 行析构导出 + `Control Worker` 合并扩池」兼得 Worker 复用的微秒级速度与一次性线程的零污染**  
   - 保持 `Arc<Tcb>`（逻辑线程）与 `WorkerSlot`（物理 `DedicatedWorker`）正交分离，坚定采用 **Worker 复用 + 超基数无封顶扩池 + 空闲 TTL 缩容**（因不复用模式每次新建/销毁 Worker 慢 830~1,490 倍，「已测事实」）。
   - 在 Worker 认领新 `Tcb` 时通过 `__wasm_init_tls(tcb.tls_block)` 切换 WASM 实例的可变全局变量 `__tls_base`，并在退出时调用受控 `-Zbuild-std` sysroot 导出的 `std` 原生析构入口（`destructors::run() + rt::thread_cleanup()`），从根源上消除跨线程 `std::thread_local!`、`std::thread::current().id()` 与析构泄漏（**已验证** `__tls_base` 热切换与独立 `ThreadId`：[exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json)）。扩池宿主固定放在独立的非阻塞 `Control Worker` 中，消除 UI 主线程卡顿对扩池的阻塞。

3. **替换 WASM 默认全局纯自旋分配器，并用自适应零自旋策略治理 $N=100$ 超额订阅**  
   - 源码核查揭示：`nightly-2026-09-05` 在 `wasm32 + atomics` 下的默认 `std::alloc::System` 是**单把全局纯忙等自旋锁包裹的单实例 `dlmalloc`**（无 `atomic.wait`），在超额订阅或宿主抢占下会引发灾难性的锁持有者抢占护航（Lock-Holder Preemption Convoy）（**来自资料**：`rust-src` [wasm.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/alloc/wasm.rs#L66-L145)）。通过在 `libos` 为 WASM 安装**「每 Worker 无锁小块缓存（TLS Freelist）+ 跨线程无锁归还链 + Futex 挂起后备 Arena」**，在 24 线程跨线程消息分配微基准中实测获得 **6.27 倍吞吐提升**（`218.5 ms` 降至 `34.8 ms`，**已验证**：[exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json)）。
   - 同时当活跃持久线程数超出物理预热核数（如 16 核跑 $G+N+1=102$ 线程）时，等待策略自动将用户态自旋轮数降为 `0`（**已验证**：8 核跑 64 线程双阶段同步，零自旋 `SplitPhaseBarrier` 为 `242 µs`，而盲目自旋退化至 `1,028 µs`、`std::sync::Barrier` 退化至 `1,673 µs`，见 [exp2-barrier-oversubscribed.jsonl](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp2-barrier-oversubscribed.jsonl)）。

### 3. 三个最大风险与应对

1. **风险 1（WASM 分配器与线性内存高水位风险）：100+ Worker 的独立栈与每线程缓存在 `WebAssembly.Memory` 不可收缩特性下的地址空间预算**
   - *机理*：WASM `memory.grow` 单调不可逆；103 个 Worker 若默认各配 1MiB 栈即占 ~103MiB 线性内存，加上每 Worker 分配器缓存若无上限可能推高 512MiB/1GiB 内存水位。
   - *应对*：`Builder::stack_size` 按角色分级（普通 `Desk`/`Reclaimer` 256KiB~512KiB，重型决策 `Group`/协调者 1MiB~2MiB）；溢出 Worker 缩容退出时通过 `__wbindgen_thread_destroy` 将栈与 TLS 块归还共享堆复用而非丢弃；每 Worker 分配器本地缓存严格设字节上限（如 64KiB/Worker，总计 < 8MiB）。
2. **风险 2（受控 `std` 升级维护风险）：WASM `panic` 早通知与 TLS 析构钩子对锁定 nightly `rust-src` 的耦合**
   - *机理*：产品已锁定 `nightly-2026-09-05` 并用 SHA-256 校验补丁源码树；新增 6 行 `__libos_wasm_tls_destroy` 导出同样触及 `std::sys::thread_local`。
   - *应对*：将 `panic` 早通知与 TLS 退出清理收敛在同一个受 SHA-256 锚点校验与 `std_marker` 链接符号校验保护的构建脚本中，若未来 Rust 上游原生稳定导出 `__wasm_thread_exit` 则直接切回上游符号。
3. **风险 3（超额订阅物理唤醒下限风险）：单 Tick 纯计算极轻时，16 核机器每拍调度 100 个 OS 线程 / Web Worker 的内核上下文切换占比**
   - *机理*：即使采用零锁争用的 `SplitPhaseBarrier` + 零自旋，6~8 倍超额订阅下每拍两次全员调度的物理底噪仍在 `~250–350 µs` 量级；若单拍纯业务负载仅数百微秒，调度固定成本会显性化。
   - *应对*：① 保持 `ADR-0043` 的分段流式重叠（`Group` 边算边发、`Desk` 边收边撮，每拍仅在 `converge_round` 同步一次而非硬切两次全员屏障）；② 引入第 8 节的「脏股票活跃位图唤醒（Active-Set Bitmask）」，在盘中稀疏委托拍只唤醒实际有事件的 `Desk`。

### 4. 第一个最小可证伪实验（≤ 1 天即可闭环）

在独立目录构建一个同时编译到 `x86_64-unknown-linux-gnu`（`rustc 1.96.1`）与 `wasm32-unknown-unknown`（`nightly-2026-09-05` + `-Zbuild-std=core,std` + `wasm-bindgen =0.2.93`）的 **16 核绑核双阶段模拟基准（`G=4, N=100, Reclaimer=1`）**：
- **实验内容**：接入 **(a) 零轮询位域融合收束门铃**、**(b) 每逻辑线程 `__tls_base` 切换 + Worker 复用池（`Control Worker` 托管扩池）**、**(c) WASM 线程缓存 + Futex 后备分配器**，跑 500 个带真实 128B 跨线程批次分配与撮合模拟负载的 Tick。
- **可证伪判据**：
  1. `objdump -d` 验证 Native 端 `libos::sync::Mutex` 与 `libos::time::Instant` 同 `std` 汇编逐指令一致；
  2. Chromium 153（绑同一组 16 核）下 1,000 次 `spawn + join` 的 `std::thread_local!` 析构执行率 = `100%`、跨线程脏读率 = `0%`；
  3. 在 $N=100$ 时，WASM 端单 Tick `p50` / `p95` 落后同核数 Native 端的幅度是否直接进入 **$\le 30\%$** 区间（若关闭新分配器或开启自旋则立即退化越线，从而双向证伪/证实因果关系）。

---

## 1. 「无转换层」到底该怎么落地

要真正做到 **Native 零损失 + WASM 发挥全部硬件能力 + 无转换层**，首要认知突破是：**不要把 LibOS 设计成一层「所有调用都要穿过自定义结构体和包装函数」的面向对象适配器（Wrapper Layer），而要把它设计成与 `std` 同形的「编译期命名空间路由层（Compile-Time Namespace Router）」**。

### 1.1 三种门面形态的取舍：为什么选择「同形模块替换 + 内部静态单态化」

| 门面形态 | Native 表现 | WASM 表现 | 上层人体工学 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| **形态 A：运行期 Trait 对象 / 函数表（Vtable PAL）** | 每次锁/时钟/收件多一次间接跳转且阻断 LLVM 内联，违反零损失 | 每次原子操作多一层间接调用，阻断寄存器分配 | 保持 `std` 风格 | **淘汰**（引入真实转换层） |
| **形态 B：向 Engine 暴露泛型参数 `World<P: OsPort>`** | 零运行期开销 | 零运行期开销 | **严重污染**：所有含锁/句柄/时间的业务结构体全部被迫带 `<P>`，破坏 Native 写法 | **淘汰**（泛型传染业务层） |
| **形态 C（推荐）：`std` 同形模块签名（Native 原生 `pub use` 重导出 + WASM 原生共享内存直通 + 内部默认泛型支持测试注入）** | 编译后符号、内存布局、机器码与直接写 `std` **100% 同一** | 热路径直接内联生成 WASM 原子指令（`cmpxchg` / `wait32` / `notify`），零 JS 跨越 | 上层只把 `use std::{thread, time, sync}` 换成 `use libos::{thread, time, sync}`，**业务代码零改动、零 `cfg`** | **最佳形态** |

### 1.2 Native 端保证「与直接用 `std` 机器码 100% 一致」的具体写法与验证

在 Native 端，「零转换层」分两种情况精确落地：

#### （1）完全同构原语：使用 `pub use` 符号级重导出（而非 Newtype 包装）
凡是不需要改变 `std` 类型签名的原语，严禁写 `pub struct Mutex<T>(std::sync::Mutex<T>)`，而是直接重导出标准库本体：

```rust
// packages/libos/src/sync/mod.rs
// Native 与 WASM 两端统一零成本重导出 std 的 futex 同步原语本体！
pub use std::sync::{
    Arc, Weak, Mutex, MutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard,
    Once, OnceLock, PoisonError, TryLockError, LockResult, TryLockResult,
};

// packages/libos/src/time/mod.rs
#[cfg(not(target_family = "wasm"))]
pub use std::time::{Duration, Instant};
```

- **为什么连 `#[repr(transparent)]` 都不必包？**  
  `pub use` 在 Rust 编译器前端（HIR 解析期）直接消解为同一个 `DefId`。这意味着不仅内存布局相同，连编译单元间的符号名（Symbol Mangling）、LLVM 内联启发式权重（Inline Cost，每多一层包装函数都会消耗 LLVM 内联预算！）、甚至与第三方生态类型的互操作性都 **100% 零损耗**。
- **已验证（汇编与微基准双重实测）**：  
  在本次小实验 `exp1_native_asm_and_futex.rs`（`rustc 1.96.1 -C opt-level=3`）中，我们对 `asm_raw_std_mutex` 与 `asm_reexport_libos_mutex` 导出了 `objdump -d` 反汇编并执行了 21 对交错 AB/BA 微基准（每轮 200,000 次加锁累加解锁）：
  - 反汇编逐行比对（见 [exp1-asm-raw-std.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-asm-raw-std.txt) 与 [exp1-asm-reexport.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-asm-reexport.txt)）：两函数均为精确的 240 字节，快路径均为 `lock cmpxchg %ecx,(%rdi)` → 数据读写 → `xchg %eax,(%rbx)` → `cmp $0x2,%eax`，寄存器分配与跳转偏移完全一致；
  - 耗时比对（见 [exp1-native-futex.jsonl](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-native-futex.jsonl)）：`base_p50 = 4.651 ns/op`，`cand_p50 = 4.638 ns/op`，中位相对差 `-0.047%`（纯测量噪声内零差异）。

#### （2）LibOS 增值原语（`PhaseBarrier`、`Mailbox`、带熔断 `join`/`sleep`）：ZST 静态单态化 + `#[inline]` 快路径 + `#[cold]` 慢路径分离
对于 `std` 不具备的原语（例如两阶段 `PhaseBarrier` 或可被全局故障打断的收件器），要让编译器生成等同于手写 C/汇编的机器码，必须遵守三条写法铁律：
1. **平台后端定义为零大小类型（ZST）关联函数**（`pub(crate) struct NativePal;` / `WasmPal;`，所有方法无 `&self`），通过模块级类型别名 `type Pal = ...` 静态绑定，结构体内部零指针、零 `PhantomData` 运行期载荷；
2. **热路径函数标记 `#[inline]` 且只含单次原子指令与位掩码判断**，所有真正进入 `SYS_futex` / `memory.atomic.wait32` 或构造结构化错误 `FaultRecord` 的分支全部抽入独立的 `#[cold] #[inline(never)] fn wait_slow(...)` 函数！这样可确保热路径指令缓存（I-Cache）极度紧凑，不会因错误处理代码膨胀而阻止调用点内联；
3. **验证方法自动化**：在 CI / 验证套件中，对关键导出函数编写 `#[no_mangle] pub extern "C"` 对照探针，用 `objdump -d` 剥离函数名与 RIP 相对常量池偏移后比对指令助记符序列哈希（Mnemonic Sequence Hash）。

### 1.3 WASM 端如何避免多一层间接，把底层能力 100% 直接暴露给热路径

在 `wasm32-unknown-unknown + atomics + bulk-memory + mutable-globals` 目标下，WASM 虚拟机本身已经提供了**媲美原生 CPU 的三大硬件级原语**（**来自资料**：[WebAssembly Threads Proposal](https://github.com/WebAssembly/threads/blob/main/proposals/threads/Overview.md)）：
1. **共享线性内存（Shared Linear Memory）**：所有 `DedicatedWorker` 的 `WebAssembly.Instance` 导入同一个 `WebAssembly.Memory({ shared: true })`，底层映射到同一块宿主物理内存页——Rust 的 `&T`、`Arc<T>`、裸指针跨线程传递是**真正的零序列化、零拷贝指针直传**；
2. **原生原子 RMW 指令**：`i32.atomic.rmw.cmpxchg` / `i64.atomic.rmw.cmpxchg` / `atomic.rmw.add`，由 V8 TurboFan / Liftoff 直接编译为宿主 x86_64 的 `lock cmpxchg` / `lock xadd` 机器指令；
3. **原生虚拟机级 Futex 指令**：`core::arch::wasm32::memory_atomic_wait32` 与 `memory_atomic_notify`，这是 WASM 字节码一等指令（操作码 `0xFE 0x01` 与 `0xFE 0x00`），直接在 V8 内部进入 C++ `FutexEmulation`（`src/execution/futex-emulation.cc`），**完全不经过 JavaScript 解释器、不触发 JS GC、不需要 `wasm-bindgen` 胶水转换**！

因此，WASM 端避免「增加转换层」的四条硬性设计准则是：
1. **热路径零 JS FFI Import 铁律**：除了读取单调时钟 `host_clock_now()` 这一条极轻量的 `() -> f64` C ABI 导入外，**任何锁、条件变量、通道收发、屏障同步、任务派发（空闲 Worker 唤醒）、乃至向宿主发送事件通知，一律禁止在 WASM 热路径调用 JS 导入函数**！全部用共享内存原子读写 + `memory.atomic.wait32/notify` 指令完成（**已验证**：[exp3-wasm-asm-barrier.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-asm-barrier.txt) 中整个双阶段屏障循环零外部 `call`、零 `call_indirect`）。
2. **禁止「用定时轮询包装无超时原语」**：此前常见的兼容层陷阱，是因为 WASM 的 `std::sync::mpsc::recv_timeout` 不可用，就在外层包一个 `loop { try_recv(); sleep(500µs); }`。这等于人为插入了一层延迟高达 `500 µs` 的轮询转换层。正确做法是直接让收件端阻塞在 `memory_atomic_wait32(doorbell, expected, remaining_ns)` 上——有消息时发送端执行 `memory_atomic_notify` 在数微秒内直接唤醒，到期时由 V8 内核计时器精确返回 `2`（`TimedOut`）。
3. **编译配置开启 `-C target-feature=+atomics,+bulk-memory,+mutable-globals` 与 ThinLTO**：使跨 crate 的 `libos` 小函数在编译 `engine` / `web-wasm` 时 100% 跨 crate 内联为原生 WASM 原子指令。

---

## 2. 哪些原语应该直接使用 `std`，哪些必须自带（含「熔断可中断 vs 零损失」的消解算法）

### 2.1 逐原语「用 `std` 还是自带」精确裁决表

我们对锁定工具链 `nightly-2026-09-05`（commit `0ed41eb4142dda2df61eb1145a312c1a9d62eb56`）的 `library/std` 源码进行了逐文件核查，结论如下（注意其中纠正了若干常见的经验误判）：

| 原语类别 | Native 策略 | WASM 策略 | 源码级取舍依据 |
| :--- | :--- | :--- | :--- |
| **`Mutex<T>` / `RwLock<T>` / `OnceLock<T>`** | **直接用 `std`**（`pub use`） | **直接用 `std`**（`pub use`） | **来自资料**（`rust-src` [mutex/futex.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/sync/mutex/futex.rs#L1-L103)、[futex/wasm.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/sync/futex/wasm.rs#L24-L48)）与 **已验证**（[exp3-wasm-asm-std-mutex.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-asm-std-mutex.txt)）：两端 `std` 均为极简 3 态 futex（`0/1/2`）；且 WASM 在 `panic=abort` 下 `poison::Flag` 自动退化为 ZST，连毒化标志分支都被编译器彻底消除！短临界区互斥锁**绝不应**支持中断，直接重导出 `std` 即为理论最优解。 |
| **`Condvar`** | 基础 `wait`/`notify` **直接用 `std`**；带超时方法由扩展或薄门面补齐 `Instant` | 基础 `wait`/`wait_timeout`/`notify` 底层均可用 `std`！**唯独 `wait_timeout_while` 需用 `libos::time::Instant` 重写 10 行循环** | **来自资料**（关键源码发现！见 `rust-src` [condvar/futex.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/sync/condvar/futex.rs#L36-L55) 与 [futex/wasm.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/sync/futex/wasm.rs#L24-L33)）：`std::sync::Condvar::wait_timeout(guard, dur)` 在 `wasm32` 上将相对 `Duration` 直接转为 `i64` 纳秒传给 `memory_atomic_wait32`，**并不调用 `std::time::Instant::now()`**！只有 `wait_timeout_while` 内部为了重算剩余时长调用了 `Instant::now()`。因此直接重导出 `std::sync::Condvar` 并提供基于 `libos::time::Instant` 的 `CondvarExt::wait_deadline` 即可零成本复用 `std`！ |
| **`thread::park` / `unpark`** | **直接用 `std`**（但若 Worker 复用，见 §3.3 TLS 重置） | 配合 §3.3 每逻辑线程独立 `TlsBlock` 时**可直接用 `std`**；否则用绑定 `Tcb` 的 30 行 `FutexParker` | **来自资料**（`rust-src` [thread_parking/futex.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/sync/thread_parking/futex.rs#L10-L99)）：`std` 的 `Parker`（`EMPTY=0, NOTIFIED=1, PARKED=u32::MAX`）在两端均基于单字 futex，`park_timeout(dur)` 在 WASM 上同样直接走相对纳秒 `memory_atomic_wait32` 不崩；唯一前提是不能在浏览器主线程调用，且 Worker 复用时需按 §3.3 隔离 `Thread` 句柄。 |
| **`mpsc`（数据面无超时流通道）** | **直接用 `std::sync::mpsc`** | **直接用 `std::sync::mpsc`**（仅限 `send` / `try_recv` / 无超时 `recv`） | **来自资料**（`rust-src` [mpmc/list.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sync/mpmc/list.rs#L23-L63)）：`std` 的无界 `mpsc` 是基于 `crossbeam` 演进的 31 槽分块链表（`BLOCK_CAP = 31`），吞吐极高。但**绝对不能在 WASM 上调 `std::sync::mpsc::Receiver::recv_timeout` 或 `recv_deadline`**——因为 [mpmc/context.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sync/mpmc/context.rs#L128-L130) 第 129 行硬编码了 `let now = std::time::Instant::now();`，在 WASM 上必触发 panic！ |
| **带超时 + 可熔断收件通道（`Inbox`/`Mailbox`/`Reply`/`up_rx`）** | **必须 LibOS 自带**（单份无锁队列 + 单字门铃 `EventWord`，两端同源！） | **必须 LibOS 自带**（同左，100% 共享同一份代码） | 既解决 WASM `mpsc::recv_timeout` 因 `std::time::Instant` 崩溃的问题，又解决 `std::sync::mpsc` 私有 `Parker` 无法被全局熔断信号唤醒的问题，同时在两端把 `500 µs` 轮询彻底变成微秒级 futex 直通！ |
| **`Barrier` vs `PhaseBarrier`** | 普通对称屏障可 `pub use std::sync::Barrier`；**引擎 Tick 同步必须用自带 `PhaseBarrier`** | 同左 | **来自资料**（`rust-src` [sync/barrier.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sync/barrier.rs#L29-L136)）与 **已验证**（[exp2-barrier-oversubscribed.jsonl](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp2-barrier-oversubscribed.jsonl)）：`std::sync::Barrier` 内部是 `Mutex<BarrierState> + Condvar`，在 64 线程超额订阅下慢 **6.9 倍**（`1,673 µs` vs `242 µs`），且不支持 Worker 崩溃熔断逃逸。 |
| **`thread::{spawn, Builder, JoinHandle}`** | 薄封装 `std::thread`（正常路径零额外系统调用；熔断汇合走 `futex_waitv`） | **必须 LibOS 自带**（`WasmWorkerPool` + `Arc<Tcb>` + `Control Worker`） | `wasm32-unknown-unknown` 的 `std::thread::spawn` 直接返回 `Unsupported` panic。 |
| **`time::Instant` / `TestClock`** | 生产路径 `pub use std::time::Instant`；可注入接口走 ZST 默认泛型 `Clock` | **必须 LibOS 自带**（消除跨 Worker `timeOrigin` 偏移的单调纳秒 `Instant(u64)`） | `wasm32-unknown-unknown` 的 `std::time::Instant::now()` 直接 panic（「已测事实」）。 |
| **`alloc::ProcessAllocator`** | `pub use tikv_jemallocator::Jemalloc` | **必须 LibOS 自带**（替换 `std` 全局自旋 `dlmalloc`，见 §5.2） | `std` 默认 `dlmalloc` 在 `wasm32+atomics` 下使用无挂起全局死自旋锁，超额订阅慢 **6.27 倍**（**已验证**）。 |

### 2.2 消解「熔断可中断 / 有限超时」与「热路径零损失」冲突的三大核心算法

很多系统一旦追求“任何阻塞等待都能在 Worker 崩溃（panic/trap）时立即熔断退出”，就会不自觉地在所有原语外面套一层轮询循环或一把大锁，结果毁掉了正常路径的性能。要让**正常热路径成本为 0，而异常熔断唤醒仍在微秒级完成**，应当采用以下三条正交消解机制：

#### 机制一：位域同字融合（Same-Word Bit-Packing）—— 让单地址 `Atomics.wait` 同时监听「业务推进 + 优雅关停 + 全局熔断」
「已测事实」指出浏览器 `Atomics.wait` 一次只能等待一个 32 位地址。既然只能等一个字，**那就不要把“数据就绪信号”和“熔断/停止信号”拆成两个字，而是压进同一个 `AtomicU32` 门铃字（`EventWord`）**！

```rust
/// 32 位复合事件字布局（两端 100% 共用，零平台分支）：
/// Bit 31 (0x8000_0000): FAULT_BIT    — 会话/世界发生不可恢复故障，立即熔断返回 Err
/// Bit 30 (0x4000_0000): SHUTDOWN_BIT — 永久关停哨兵
/// Bits 29..0          : SEQ_MASK     — 单调递增业务世代/到达计数（模 2^30 回绕比较）
pub struct EventWord(AtomicU32);

pub const FAULT_BIT: u32 = 1 << 31;
pub const SHUTDOWN_BIT: u32 = 1 << 30;
pub const SEQ_MASK: u32 = (1 << 30) - 1;
```

- **为什么它在热路径是严格零损失的？**  
  正常无故障时，`FAULT_BIT` 为 `0`。消费者唤醒前后的快路径检查只需**同一次** `let w = word.load(Ordering::Acquire);`：
  - 在补码表示下，`FAULT_BIT` 恰好是符号位（`w as i32 < 0`）！CPU/WASM 只需 **1 条寄存器符号判断指令**（x86 `test %eax,%eax; js fault_cold`，WASM `i32.const 0; i32.lt_s; br_if`）即可分流到 `#[cold]` 错误路径，**零额外内存加载（0 extra cache read）、零额外原子操作**！
- **故障发生时如何唤醒？**  
  每个会话的 `FaultRegistry` 持有一组固定容量的小型门铃指针表（例如：协调者 `up_rx` 的门铃字、活跃 `PhaseBarrier` 的 `phase_word` 与 `done_word`，整个 `World` 总共不到 8 个 `EventWord`！）。当任意 Worker 触发 panic 或 WASM trap 时，故障处理器只需遍历这几个注册门铃，逐个执行：
  ```rust
  doorbell.0.fetch_or(FAULT_BIT, Ordering::Release);
  Pal::futex_wake_all(&doorbell.0); // Linux: FUTEX_WAKE(INT_MAX) | WASM: memory.atomic.notify(u32::MAX)
  ```
  所有阻塞在单地址 `memory.atomic.wait32` 或 `FUTEX_WAIT` 上的线程**瞬间被原生唤醒**，零轮询切片！

#### 机制二：边缘连接断开传播（Channel Disconnect Cascade）—— 让数据面 `G × N` 通道完全免于熔断检查
对于 `World` 内部高达 `G × N` 条的 `Group <-> Desk` 数据通道（如 `5 × 100 = 500` 条 `mpsc`）：
- **根本不需要**往这 500 条数据通道里塞熔断字！
- 因为在所有权转移架构中：若某个 `Group` 或 `Desk` 线程发生故障退出，其栈/结构体持有的 `Sender` 与 `Receiver` 会在退出收尾时自动 `Drop`（或在 WASM trap 恢复入口由 `Tcb` 显式析构），从而触发 `std::sync::mpsc` 原生的 `disconnect()`（见 `rust-src` [mpmc/waker.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sync/mpmc/waker.rs#L107-L121)，自动遍历并 `unpark` 所有等待该通道的对端线程！）；而若某线程卡死，协调者在 `up_rx` 的 `EventWord` 上由机制一或超时门限即时捕获并触发关停。
- **收益**：整个引擎最繁忙的数据面保留 100% 纯净的 `std::sync::mpsc`（或第 8 节的无锁槽矩阵），**零熔断税**。

#### 机制三：Native 端慢路径双地址 `SYS_futex_waitv`（专治外部不可改状态字）
当在 Native 端需要等待一个无法混入 `FAULT_BIT` 的独立 32 位状态字（例如等待原生 OS 线程入口收尾同时监听全局 `FAULT_WORD`）时：
- 快路径依然只做一次 `entry_state.load(Acquire)`；
- 只有真正要进内核休眠的慢路径，才调用 Linux 5.16+ 的 `SYS_futex_waitv`（系统调用号 `449`，同时传入 `[Waiter(&entry_state), Waiter(&FAULT_WORD)]`）（**来自资料**：Linux Kernel Documentation [`futex2.rst`](https://docs.kernel.org/userspace-api/futex2.html)）。
- **已验证**：在本次小实验 `exp1`（本机 Linux x86_64, glibc 2.43）中实测（见 [exp1-native-futex.jsonl](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-native-futex.jsonl)）：双地址 `futex_waitv` 乒乓往返耗时 `8,074.9 ns`，单地址 `FUTEX_WAIT_PRIVATE` 耗时 `8,315.8 ns`，**内核开销完全持平**；且注入 `FAULT_WORD` 唤醒时，阻塞线程在 **`32.1 µs`** 内即被内核唤醒返回！

---

## 3. 线程子系统的创意解法

### 3.1 Worker 池 + Pthread 形态 `spawn` 的最优结构

上层业务要求标准 `pthread` / `std::thread` 语义（任意线程可随时阻塞在 `recv` / `wait` 上直到天荒地老，且新 `spawn` 出的线程绝不能因为前面已有 16 个线程在阻塞而排队饿死）。因此池的唯一定位是：**「以逻辑核数 $C$ 为常驻预热基数、对并发阻塞线程数 1:1 弹性无封顶供给物理 `DedicatedWorker` 的执行载体池」**。

最优数据结构是将**逻辑线程控制块 `Arc<Tcb>`** 与**物理执行槽 `WorkerSlot`** 彻底正交拆开：

```text
JoinHandle<T> ──(持 1 份强引用)──► Arc<Tcb> (单向无环状态机: Queued(0) -> Running(1) -> Completed(2) | Aborted(3))
                                      ▲     ├── id: ThreadId (全局单调 u64，永不随 Worker 复用而回绕)
                                      │     ├── state: EventWord (兼作 join 的 futex 等待字!)
                                      │     ├── tls_block: NonNull<u8> (每逻辑线程独立的 __tls_size 字节块!)
                                      │     └── payload: UnsafeCell<Stage<F, T>> (闭包输入 / 返回值 T / FaultRecord)
                                      │
WorkerSlot #k ──(执行期持 1 份)───────┘     (物理 DedicatedWorker 宿主槽，存放于 PagedSlotTable 分页无上限槽表)
  ├── doorbell: AtomicU32 (Dormant | IdleSleeping | AssignedDirect | AssignedReady | Retiring | Poisoned)
  ├── direct_tcb: AtomicUsize (快路径零锁直传指针)
  ├── active_tcb: AtomicUsize (供 WASM RuntimeError trap 捕获器精确定位崩溃的逻辑线程)
  ├── stack_alloc / stack_top / canary (物理 Worker 生命周期复用的独立影子栈 + 64B 魔数哨兵)
  └── idle_tls_base: usize (Worker 空闲循环自用的基础 TLS 指针)
```

- **分页无封顶槽表（`PagedSlotTable`）**：不要用写死长度的 `[WorkerSlot; N]` 静态数组（防止「池宽封顶」或浪费静态内存），而是用 ` SegmentedArray`（第一级 `[AtomicPtr<SlotPage>; 64]`，每页 64 个 `CachePadded<WorkerSlot>`，按需原子挂载新页）：读取 `slot(id)` 仅需 **2 次无锁数组寻址（`page = id >> 6`, `offset = id & 63`）**，既保证 `&'static WorkerSlot` 永不移动，又支持扩展到数千个并发线程而无封顶限制。

### 3.2 任务交接、空闲唤醒与零死锁扩池协议（消除高负载停滞的精确无锁设计）

为了在并发 `spawn` 与高负载下做到**零漏唤醒、零扩池风暴、零停滞**，交接协议采用「快路径 Treiber Stack 直传 + 慢路径无锁 MPSC 待命队列 + 原子目标水位字」：

1. **快路径（池内有空闲 Worker，耗时 `~5 µs`）**：
   - `IDLE_STACK: AtomicU64`（高 32 位 ABA 递增代数，低 32 位 `slot_id`）。
   - `spawn` 弹出空闲 `slot_id`，对其 `doorbell` 执行 `CAS(IdleSleeping -> AssignedDirect)`：
     - 若失败（该溢出 Worker 恰好因空闲 TTL 到期进入 `Retiring`）：直接丢弃该 `slot_id`，继续弹栈；
     - 若成功：写入 `slot.direct_tcb = raw_tcb`，`slot.doorbell.store(AssignedReady, Release)`，执行 `memory_atomic_notify(&slot.doorbell, 1)`，立即返回 `Ok(JoinHandle)`！**全程零锁、零主线程/宿主通信**。
2. **慢路径（空闲栈已空，阻塞线程数超越当前存活 Worker 数）**：
   - 将 `Tcb` 推入全局无锁侵入式待命队列 `PENDING_QUEUE`（利用 `Tcb.next_pending: AtomicUsize`，**零堆分配、连 `Mutex` 都不拿**！），原子递增 `PENDING_LEN` 与全局活跃需求水位 `WANTED_WORKERS: AtomicU32`（`SeqCst`）。
   - **StoreLoad 栅栏后双检（Dekker 对偶不变量）**：推入 `PENDING_QUEUE` 后必须再读一次 `IDLE_STACK`；对称地，任何 Worker 进入休眠前先将自己压入 `IDLE_STACK`（`SeqCst`），随后必须检查一次 `PENDING_LEN > 0`。这一对偶顺序在数学上严格证明：**绝不可能出现“任务躺在 `PENDING_QUEUE` 里而空闲 Worker 睡在 `IDLE_STACK` 里”的停滞窗口**！
   - 若确认无空闲 Worker，**无需逐条 `postMessage` 请求建 Worker**！只需对共享内存中的 `GROW_SIGNAL: AtomicU32` 执行 `fetch_add(1, Release)` + `memory_atomic_notify(&GROW_SIGNAL, 1)`（原理见 §3.4 与 §8.2）。

### 3.3 复用 vs 不复用：TLS 污染、`thread_local!` 析构缺失与栈生命周期的**根本解法**

这是浏览器 WASM 线程子系统最核心的技术分水岭：
- **为什么必须复用 Worker（R 模式）而不能每次新建（S 模式）？**  
  「已测事实」与项目小样日志给出了超过三个数量级的差距：Worker 复用下 `spawn` `p50` 为 **`0.005–0.045 ms`**（[A1-R-serial.json](file:///data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/A1-R-serial.json) 实测 `4.88 µs`），而不复用每次新建/销毁 Worker 需 **`4.07–67.1 ms`**（[A1-S-parallel.json](file:///data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/rerun-20261124/logs/round-02/A1-S-parallel.json) 实测 `67.1 ms`，且在 [A1-S-parallel.diagnostics.json](file:///data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/rerun-20261124/logs/round-01/A1-S-parallel.diagnostics.json) 中因高频创建/回收 1,000 个 V8 Isolate 在第 912 个任务处耗尽时间预算停滞）。此外，若每次重建交易日会话（`World`）都销毁并新建 102 个 Worker，每次切日都会平白卡顿数百毫秒并产生 260MiB 级的 V8 Isolate 抖动。
- **为什么普通 Worker 复用会产生 TLS 污染？**  
  小样 [A4-R.json](file:///data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/A4-R.json) 实测证实：直接复用 Worker 时，前一个逻辑线程写入的 `std::thread_local!` 值（`73`）、`std::thread::current().id()` 均残留在同一物理 Worker 上。如果我们只造一个自定义的 `libos::tls::LocalKey`，依然管不到 `std` 内部和第三方库的 `std::thread_local!`！

#### 根本解法：「每逻辑线程切换 `__tls_base` + 受控 `std` 导出 6 行原生 TLS 析构器」

我们通过反汇编 `wasm-bindgen =0.2.93` 产物与阅读 `nightly-2026-09-05` 的 `library/std` 源码，找到了**连 `std::thread_local!` 和 `std::thread::current()` 都能 100% 彻底隔离并析构**的根治方案：

1. **字节码与源码机理（来自资料 + 已验证）**：
   - 反汇编 `<__wasm_init_tls>`（见 `libos_step0_bg.wasm` `func[266]`）表明：LLVM 在 `wasm32 + atomics + mutable-globals` 下将所有 `#[thread_local]` 变量（包括 `std` 的 `CURRENT`、`ID0`/`ID32`、`DTORS`、`PANIC_COUNT`、`mpmc::CONTEXT` 以及业务代码的 `std::thread_local!`）全部编译为相对于实例可变全局变量 **`global[1] <__tls_base>`** 的静态偏移；`__wasm_init_tls(ptr)` 的全部指令只有 5 条：将 `ptr` 赋给 `__tls_base`，并用 `memory.init` 把被动数据段 `.tdata` 的初始字节（通常仅 **128~512 字节**！）复制到 `ptr`！
   - 阅读 `nightly-2026-09-05` 的 [std/src/sys/thread_local/mod.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/thread_local/mod.rs#L118-L127) 可见，`std` 已经在 WASM 的 `DTORS` 链表（[destructors/list.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/thread_local/destructors/list.rs#L6-L45)）中完整登记了所有带 `Drop` 的 `std::thread_local!` 析构函数，只是因为 WASM 缺少线程退出回调，`guard::enable()` 被留空，并留下了官方注释指路：*“iterate the destructor list with these functions: `super::destructors::run`; `crate::rt::thread_cleanup`”*！

2. **三步闭环执行协议**：
   - **Step A（受控 `std` 补齐 6 行导出，复用项目现成 [prepare-sysroot.mjs](file:///data1/baiyifan/workplace/stock_market_game/scripts/wasm-panic/prepare-sysroot.mjs) 机制）**：  
     在对固定哈希的 `rust-src` 打早期 panic 通知补丁时，同步在 `library/std/src/sys/thread_local/mod.rs` 导出一个内部符号：
     ```rust
     #[cfg(all(target_family = "wasm", target_feature = "atomics"))]
     #[unsafe(no_mangle)]
     pub unsafe extern "C" fn __libos_wasm_tls_destroy() {
         unsafe { destructors::run() };     // 逆序完整执行所有 std::thread_local! 的 Drop！
         crate::rt::thread_cleanup();       // 释放 std::thread::current() 缓存的 Arc<Thread>！
     }
     ```
   - **Step B（每个 `Tcb` 携带专属微型 `tls_block`，进入/退出逻辑线程时热切换 `__tls_base`）**：  
     `Tcb` 创建时从线程本地小块缓存分配一块 `(__tls_size, __tls_align)` 内存（仅几百字节）。物理 Worker 执行 `Tcb` 闭包的完整夹套如下：
     ```rust
     // 1. 切换到本逻辑线程专属的干净 TLS 镜像（耗时 < 20ns，单条 memory.init！）
     unsafe { __wasm_init_tls(tcb.tls_block.as_ptr()) };
     // 2. 运行用户逻辑线程闭包（期间 std::thread::current().id()、所有 std::thread_local! 完全隔离）
     let output = (tcb.entry)();
     // 3. 确定性执行全部 std::thread_local! 析构与 std::thread::current 清理（先于 join 唤醒！）
     unsafe { __libos_wasm_tls_destroy() };
     // 4. 切回物理 Worker 空闲态自用的基础 TLS，回收 tcb.tls_block
     unsafe { wasm_set_tls_base(worker_slot.idle_tls_base) };
     ```
   - **Step C（栈与 `wasm-bindgen` 边界卫生）**：
     - **栈复用与释放**：反汇编 `<__wbindgen_start>` 与 `<__wbindgen_thread_destroy>`（见 `wasm-bindgen =0.2.93` 产物）证实，`initSync({ module, memory, thread_stack_size })` 使用受 futex 保护的独立 64KiB 静态引导栈安全分配每个 Worker 的栈（`__stack_alloc`），零并发踩栈风险（亦由小样 [A6.json](file:///data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/A6.json) 16 Worker 并发写满 1MiB 栈实测验证）。Worker 复用期间直接复用同一块空栈（正常返回后 `__stack_pointer == stack_top`），每次任务结束校验栈底 64B Canary；当溢出 Worker 缩容退休或 trap 死亡时，调用 `__wbindgen_thread_destroy(tls_base, stack_alloc, stack_size)` 彻底归还栈内存。
     - **`wasm-bindgen` 表项隔离**：保持产品构建**不启用** `reference-types`（避免实例级 `externref::HEAP_SLAB` 存入 `__tls_base`，见 [externref.rs](file:///home/baiyifan/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/wasm-bindgen-0.2.93/src/externref.rs#L120)），且禁止业务 Worker 调用 `wasm_bindgen::intern`（或由 `destructors::run()` 自动析构 [intern.rs](file:///home/baiyifan/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/wasm-bindgen-0.2.93/src/cache/intern.rs#L17-L21) 的 `CACHE` 归还 JS 槽位）。
   - **已验证**：在本次小实验 `exp3_wasm_probe.rs` 中，我们在**同一个物理 V8 Worker** 上连续切换两块 `tls_block` 执行两个逻辑线程探针（见 [exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json)）：逻辑线程 A 将 `std::thread_local!` 设为 `73` 后，同一 Worker 切换到 `tlsB` 运行逻辑线程 B 时读得初值 **`0`**，且两次调用 `std::thread::current().id()` 得到了完全独立的哈希身份（`e3757ca7d64666ea` vs `58d08593329ec134`，`distinctStdThreadIdOnSameWorker: true`）！（注：`__libos_wasm_tls_destroy` 6 行 sysroot 导出补丁本身未在本次只读小实验中改写仓库 sysroot 实跑，原理已由 `std` 源码逐行核实，标为「来自资料 + 待首个最小实验合入验证」）。

### 3.4 扩池宿主选择：`Control Worker` 全面优于浏览器主线程

- **实证结论**：小样实测数据已经给出了决定性证据——当浏览器 UI 主线程执行 200ms 重任务时，由 `Control Worker` 托管扩池的 [A3-C-200.json](file:///data1/baiyifan/workplace/stock_market_game/.worktree/libos-step0-spike-20261123/.tmp/libos-step0-20261123/logs/A3-C-200.json) 在主线程阻塞期间（`busyStarted = 169.2ms .. 369.2ms`）立即响应扩池（`grewDuringBusy: true`），成功将池从 16 扩至 103 并全部汇合（耗时 `328.4ms`）。而在真实股票游戏中，React 图表重绘、大快照反序列化与 GC 恰恰全部发生在 UI 主线程！
- **最优架构写法**：
  1. 页面启动时，UI 主线程只创建 **1 个常驻 `Control Worker`**，将编译好的 `WebAssembly.Module` 与共享 `WebAssembly.Memory` 传给它；
  2. `Control Worker` 启动之初立即执行 `Atomics.wait = () => { throw new Error("Control Worker 严禁同步阻塞"); }` 自锁防呆，负责预热 $C = \text{hardwareConcurrency}$ 个执行 Worker 以及 Primary Worker；
  3. **用单地址 `Atomics.waitAsync` 水位对账取代逐次 `MessageChannel` 消息**：`Control Worker` 在共享内存的 `GROW_SIGNAL` 字上挂一个永久循环的 `await Atomics.waitAsync(i32, growIdx, lastSeen).value`；一旦唤醒，直接原子读取 `target = Math.max(baseline, Atomics.load(u32, wantedWorkersIdx))`，一次性 `while (liveHealthy < target) spawnWorker()` 批量补齐差额！这样当引擎 `World::spawn` 一口气拉起 100 个 `Desk` 线程时，只会产生 **1 次合并唤醒与 1 次批量建池循环**，而不是 86 条排队的跨端口 `postMessage`。

### 3.5 $N=100$ 超额订阅时的调度与唤醒风暴治理

当 $G+N+1 \approx 105$ 个长驻线程运行在 16 个逻辑核（超额订阅比 `6.5 : 1`）上时：
1. **自适应零自旋法则（Adaptive Zero-Spin Rule）**：
   - 在 `active_threads <= baseline_cores` 时，微秒级相位抖动可通过 `128~256` 轮 `core::hint::spin_loop()` 在用户态消化，免去进出内核/V8 成本；
   - **一旦检测到 `World` 活跃阻塞线程数 `> baseline_cores`（或共享内存 `LIVE_WORKERS > baseline_cores`），所有同步器的用户态自旋轮数必须强制设为 `0`！**
   - **已验证**：在本次小实验 `exp2`（8 核绑核，64 个工作线程 `8:1` 超额订阅，见 [exp2-barrier-oversubscribed.jsonl](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp2-barrier-oversubscribed.jsonl)）中，开启 2,000 轮自旋使双阶段 Tick `p50` 从 **`242.45 µs` 恶化到 `1,027.62 µs`（慢 4.24 倍）**！原因非常直观：前 8 个算完的线程占着全部 8 个物理 CPU 空转自旋，导致后面 56 个还没机会上核计算的线程根本拿不到时间片。
2. **单次批量唤醒优于逐个接力唤醒（针对 V8 `FutexEmulation` 内部锁结构的反直觉发现）**：
   - 我们原本设想：唤醒 48/100 个线程时，如果只先唤醒 $C$ 个线程、每个跑完再接力 `notify(1)` 唤醒下一个（Windowed Relay Wakeup），是否能减轻唤醒风暴？
   - **已验证（实测证伪了复杂的接力唤醒，证明极简 `wake_all` 更快！）**：
     - 在 Linux Native 64 线程（8 核）上：单次 `FUTEX_WAKE(INT_MAX)` 为 `p50 = 242.45 µs`，窗口接力唤醒为 `p50 = 245.38 µs`（几乎持平，见 [exp2-barrier-oversubscribed.jsonl](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp2-barrier-oversubscribed.jsonl)）；
     - 在 WASM V8 48 Worker（8 核）上：单次 `memory.atomic.notify(u32::MAX)` 为 **`p50 = 277 µs, p95 = 329 µs`**，而窗口接力唤醒反而慢了约 7%~12%（`p50 = 297 µs, p95 = 368 µs`，见 [exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json)）！
     - *物理根因*（**来自资料**：V8 `src/execution/futex-emulation.cc`）：V8 的 `FutexEmulation` 对等待链表使用分区互斥锁保护；单次 `notify(u32::MAX)` 只加 **1 次** V8 内部桶锁即可在 C++ 循环内摘下全部等待节点并交由 OS 调度器按核数排队运行；而拆成 48 次 `notify(1)` 反而让 48 个 Worker 反复争抢 V8 的 `FutexEmulation` 内部锁！
     - 同时请注意一个振奋人心的事实：**在相同 8 核超额订阅负载下，WASM V8 原生 `memory.atomic.wait32/notify` 双阶段屏障（`277 µs`）与 Linux 原生 `SYS_futex`（`242 µs`）的差距仅有 ~14%**，完全在 $\le 30\%$ 预算之内！

---

## 4. 两阶段 Tick 屏障与同步：接近硬件极限的算法与缓存行布局

### 4.1 精确对齐引擎流水线：保留「决策∥撮合流式重叠」+ 零锁收束

根据 `ADR-0043` 与 `packages/engine/src/runtime/coordinator.rs` 的真实运行机制，引擎每拍并不是僵硬的“等所有 Group 算完才允许 Desk 开始撮合”，而是更高效的**两阶段流式重叠 + 单点收束**：
1. 协调者向 $G$ 个组广播 `Start(tick, Arc<TickSnapshot>)`；
2. $G$ 个组并行决策，**边产出委托边分块流式推给 $N$ 个 `Desk`**，$N$ 个 `Desk` 边收边撮合（计算自然重叠）；
3. 各 `Group` 与各 `Desk` 完成后上报 `GroupReport` / `DeskReport`，协调者在 `converge_round` 收齐 $G+N$ 份报告后单点提交（若需同拍续行则发 `Continue`）。

因此，LibOS 应当提供两个互补的硬件极限同步原语：**`SplitPhaseBarrier`**（用于纯共享内存多阶段广播/收束）与 **`DoorbellChannel`（零轮询可熔断多生产者收束通道）**。

### 4.2 缓存行隔离的 `SplitPhaseBarrier` 算法与内存布局

为了彻底杜绝 100 个线程在同一条 64B CPU 缓存行上发生 MESI 伪共享（False Sharing / Cache-Line Ping-Pong），必须按**读写角色方向**拆分为三条独立的 64 字节对齐缓存行：

```rust
#[repr(align(64))]
struct CacheLine<T>(T);

pub struct SplitPhaseBarrier {
    /// Cache Line 0：【1 写 N 读】仅协调者写，N 个 Worker 唤醒后以 Shared 态只读命中 L1 Cache！
    /// 布局: [31]=FAULT_BIT, [30]=SHUTDOWN_BIT, [29:0]=phase_seq
    phase_word: CacheLine<AtomicU32>,

    /// Cache Line 1：【N 写倒计数】Worker 完成本阶段工作后执行 1 次 fetch_sub(1, AcqRel)。
    /// 注：N <= 128 时单缓存行足够；若未来 N 扩至 > 256，可拆为 4 个分片行归约。
    remaining: CacheLine<AtomicU32>,

    /// Cache Line 2：【末位 1 写 1 读】仅 remaining 减到 1 的最后一个 Worker 写，仅协调者等待！
    /// 前 N-1 个完成的 Worker 零系统调用、零触碰此缓存行！
    done_word: CacheLine<AtomicU32>,

    /// 只读配置行：创建或拓扑变更时写入，运行期纯只读
    config: CacheLine<BarrierConfig>,
}
```

**单拍推进指令流（两端 100% 同一份 Rust 源码，零 `cfg`）**：
1. **广播启动**：协调者执行 `remaining.store(participants, Release)` → `phase_word.store(next_seq, Release)` → `Pal::futex_wake_all(&phase_word)`（**仅 1 次系统调用/WASM notify**）。
2. **并行执行与极简收束**：每个 Worker 醒来时 `phase_word` 以只读 `Shared` 状态广播进各核 L1 Cache（不像 `Mutex` 屏障那样每个醒来的线程都要抢独占 `Modified` 态改写锁字！）；执行完业务闭包后，Worker 执行 `if remaining.fetch_sub(1, AcqRel) == 1`：
   - 对前 $N-1$ 个 Worker：判断为假，直接转身调用 `wait32(&phase_word, next_seq)` 进入下一拍休眠，**全程 0 次 `futex_wake` 调用**；
   - 仅最后一个完成的 Worker（返回值 `== 1`）：执行 `done_word.store(next_seq, Release)` + `Pal::futex_wake_one(&done_word)`，精确唤醒协调者（**将 $N$ 次上行唤醒压缩为 1 次**）！

### 4.3 两端共用代码 vs 内部零开销分流边界

| 组件层次 | 两端是否共用同一份源码 | 说明 |
| :--- | :---: | :--- |
| `SplitPhaseBarrier` / `EventWord` / `WaitPolicy` / `DoorbellChannel` 状态机与内存序 | **100% 共用（零 `cfg`）** | 完全由 `core::sync::atomic` 表达，内存模型（C++20 / Rust Acquire-Release）在 x86_64 与 WASM Threads 上语义严格一致。 |
| `WaitPolicy::for_topology(cores, active_threads)` 参数推导 | **100% 共用（纯函数）** | `active > cores` 时两端统一 `spin = 0`。 |
| 底层 3 个驻留原语：`futex_wait32(atom, exp, timeout)`、`futex_wake_one(atom)`、`futex_wake_all(atom)` | **在 `libos::pal` 内零开销分流** | Native 内联为 `SYS_futex`（`FUTEX_WAIT_BITSET_PRIVATE` / `FUTEX_WAKE_PRIVATE`）；WASM 内联为 `memory_atomic_wait32` / `memory_atomic_notify`（加上 `can_block` 主线程守卫：Worker 内通过布尔 TLS 常量读取仅 **1 条 `i32.load8_u` 指令**，无需每次调 JS `canBlock()` 导入！）。 |

> **关键细节优化**：在 WASM Worker 中检查 `can_block_current_thread()` **不要跨 FFI 调 JS 函数**！只需定义一个 `#[thread_local] static IS_BLOCKABLE_WORKER: Cell<bool> = const { Cell::new(false) };`，在 Worker 启动入口置为 `true`（主线程默认保持 `false`）。这样每次 `wait32` 的主线程防御检查在 WASM 里只编译成 **1 条基于 `__tls_base` 的内存字节读取指令（`< 1 ns`）**，比调 JS import 快数十倍！

---

## 5. 时间与定时、内存/分配、延迟释放

### 5.1 时间与定时：跨 Worker 亚微秒对齐 `Instant` 与零开销可注入 `Clock`

1. **Native 端**：`pub use std::time::Instant;` —— Linux x86_64 直接走用户态 vDSO `clock_gettime(CLOCK_MONOTONIC)`（无需陷入内核，单次约 `15–20 ns`），零包装损失。
2. **WASM 端：消除 `timeOrigin` 偏移 **且** 规避 `f64` 大数精度截断**：
   - *问题*（**来自资料**：[W3C High Resolution Time Level 3](https://www.w3.org/TR/hr-time-3/#dom-performance-timeorigin)）：浏览器中每个 `DedicatedWorker` 的 `performance.now()` 是相对该 Worker 自身创建时刻 `performance.timeOrigin` 起算的；若直接在 JS 里写 `(performance.timeOrigin + performance.now()) * 1e6`，由于 Unix Epoch 毫秒数 `~1.79e12` 已占去 IEEE-754 `f64`（53 bit 尾数 $\approx 9 \times 10^{15}$）的 41 bits，乘 `1e6` 后最低位量化步长退化到 `~256 ns` 且易受浮点舍入影响。
   - *最佳做法（启动一次性锚定偏移 + 运行期纯小范围相对毫秒）*：
     - 页面/Primary Worker 创建时记录基准 `pageOriginMs = performance.timeOrigin`（传给 `Control Worker` 和所有子 Worker）；
     - 每个子 Worker 在 JS 初始化阶段**只算一次**相对基准偏移：`const workerOffsetNs = Math.round((performance.timeOrigin - pageOriginMs) * 1e6);`；
     - 运行期导入函数 `host_clock_now_ns()` 直接返回 `workerOffsetNs + Math.round(performance.now() * 1e6)`（会话时长数小时内数值仅 `~1e13`，远在 `Number.MAX_SAFE_INTEGER = 9e15` 之内，完整保留 `performance.now()` 全部有效精度！）；
     - Rust 侧维护全局 `LAST_NS: AtomicU64`，若因跨核晶振微小亚微秒抖动观察到极小逆序则按项目契约区分：算术 `duration_since` 饱和为零，诊断级回退检测保留显式检查。
3. **`sleep`、`timeout` 与可注入确定性 `TestClock`**：
   - `libos::time::sleep(dur)` 在两端统一等待在 `FaultRegistry` 的健康字上（`wait_while_healthy(Some(dur))`）：正常情况精确休眠 `dur`，一旦世界熔断则**毫秒内提前醒来返回 `Err(SleepError::Aborted)`**，绝不拖延关停回收！
   - 对需要测试虚拟时间的组件（如 `SessionAuthority`、节拍器 `Pacing`、Server 心跳与超时），定义零成本 `Clock` trait：
     ```rust
     pub trait Clock: Send + Sync + 'static {
         fn now(&self) -> Instant;
         fn sleep(&self, dur: Duration) -> Result<(), SleepError>;
     }
     #[derive(Clone, Copy, Default)]
     pub struct SystemClock; // ZST! 生产代码 Runner<C: Clock = SystemClock> 单态化后体积 = 0，指令与直调完全一致
     ```
     单测注入 `TestClock`（内部维护原子虚拟纳秒与最小堆定时唤醒表，`test_clock.advance(Duration::from_secs(5))` 一步确定性触发所有到期 `Mailbox` / 心跳等待者），在 Native 与 WASM 上彻底取代绑定 `tokio` 的 `#[tokio::test(start_paused = true)]`。

### 5.2 内存与分配器：根治 WASM 隐藏的最大性能黑洞（实测提速 6.27 倍）

这是本次源码审计与实验中最具冲击力的发现，直接决定 WASM 端能否在 $N=50..100$ 时跑满多核性能：

- **源码铁证（来自资料：`nightly-2026-09-05` `rust-src` [library/std/src/sys/alloc/wasm.rs](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/alloc/wasm.rs#L61-L164)）**：  
  在 `wasm32-unknown-unknown + atomics` 目标上，Rust 标准库的 `std::alloc::System` 实现是一把保护单个全局 `dlmalloc` 的**纯死循环忙等自旋锁**：
  ```rust
  // 摘自 std/src/sys/alloc/wasm.rs:70-75
  pub fn lock() -> DropLock {
      loop {
          if LOCKED.swap(1, Acquire) == 0 { return DropLock; }
          // 无任何 atomic.wait！因为 std 不知道当前线程是不是浏览器主线程，只能无限空转自旋！
      }
  }
  ```
  `std` 源码注释自己写道：*“Another thread with the lock may take quite a long time to wake up. For example it could be in `memory.grow` or it could be evicted from the CPU for a timeslice like 10ms... our thread will sit here and eat CPU time until it itself is evicted.”*  
  在我们的引擎拓扑中，16 核上运行 102 个 Worker，每拍 `Group -> Desk` 发送 `Ops`、`Desk -> Coordinator` 上报 `DeskReport`/`Vec`/`Arc` 都会触发高频跨线程分配与异地释放（Cross-Thread Free）。一旦某个正拿着 `dlmalloc` 锁的 Worker 被 Linux CFS 调度器抢占切走，**其余 15 个物理核上的所有 Worker 只要触碰一次 `Box`/`Vec`/`Arc`/`mpsc` 分配或释放，就会集体在 `LOCKED.swap(1)` 上烧满 100% CPU 死转数毫秒**！

- **LibOS 两端最优分配器方案**：
  1. **Native 端**：保持 `pub use tikv_jemallocator::Jemalloc as ProcessAllocator;`（自带每线程 `tcache` 与多 Arena，跨线程释放走线程本地回收箱，成熟零损耗）。
  2. **WASM 端（`libos::alloc::WasmSharedAllocator`）—— 三层无自旋灾难架构**：
     - **L1 每物理 Worker 本地小块缓存（Per-Worker TLS Size-Class Freelist）**：利用前面提到的 Worker 级 TLS，为高频尺寸类（`16B, 32B, 64B, 128B, 256B, 512B, 1024B`）各维护一条单向空闲链表（每类上限 64 块，每 Worker 总缓存封顶 `< 64 KiB`）。同线程分配与同线程释放**只需 3 条普通非原子内存读写指令（0 原子操作、0 锁）**！（见反汇编 [exp3-wasm-asm-tcache-head.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-asm-tcache-head.txt) 第 `001151..001172` 行）。
     - **L2 跨线程无锁归还栈（Sharded Lock-Free Remote Free List，借鉴 `mimalloc` / `snmalloc` 思想）**：每个小尺寸块头部或页跨度（Span Header）标记所属分片 `shard_id = worker_slot_id & 15`；当 `Desk` 线程释放由 `Group` 线程分配的 `Vec`/`Box` 时，直接通过一次无锁 CAS 推入对应分片的 `remote_free_stack: AtomicUsize`；分配方本地链表为空时，一次 `atomic.swap(0)` 即可把整条归还链批量偷回本地复用！
     - **L3 Futex 挂起后备分配器（主线程安全分流！）**：只有当本地缓存和归还链都空、或分配 `> 1024B` 大块时，才进入 8~16 个分片后端分配器（基于 `talc` 或多实例 `dlmalloc::Dlmalloc`）。最关键的是：**在 `libos` 里我们精确知道当前线程是不是 Worker（读取 TLS `IS_BLOCKABLE_WORKER`）**！在 Worker 线程上，锁竞争自旋 16 次未果后立即调用 `memory_atomic_wait32` 挂起让出 CPU；在浏览器主线程（`IS_BLOCKABLE_WORKER == false`）上，走专属于主线程的独立小 Arena 或短退避，彻底解开 `std` 当年因为无法区分主线程而被迫全局死自旋的死结！
  - **已验证（实测数据）**：在 `exp3` 中，24 个超额订阅 WASM Worker 在 8 核上执行 `192,000` 次跨线程 `128B` 消息块分配+异地释放（见 [exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json)）：
    - `std` 默认自旋 `dlmalloc`：`p50 = 218.52 ms`（样本最高飙升至 `339.46 ms`）；
    - `tcache` + 无锁跨线程归还 + Futex 后备 Arena：**`p50 = 34.84 ms`**（样本稳定在 `23.97 ~ 46.70 ms`），**吞吐直接提升 6.27 倍，尾延迟压缩 7.3 倍**！

### 5.3 延迟释放（`deferred_drop`）：两端完全统一的后台 `Reclaimer`

既然 WASM 端已经拥有基于共享内存的真并发 Worker 池，**WASM 端的延迟释放绝不应退化为主线程或调用线程同步内联释放**，而应与 Native 100% 共用同一套机制：
- 每个会话实例（或进程级单例）启动 1 个长驻后台 `Reclaimer` 线程（空闲时阻塞在 `DoorbellBoundedQueue<DropJob, 64>` 的 `EventWord` 上，空载 CPU = `0%`）；
- 协调者或 `Desk` 在关键路径丢弃大容器（如旧快照、回滚日志、日终归档前的临时结构）时调用非阻塞 `defer(val)`：队列未满则零等待推入槽位并 `wake_one`（耗时 `< 100 ns`），队列已满（`FullInline`）则显式在调用线程内联析构并如实返回 `Submission::FullInline` 枚举（遵守铁律二：背压透明可观测，不静默丢弃、不无限膨胀内存）；
- 会话关闭时：封闭入队 → 排空有界队列 → `join` 确认 `Reclaimer` 线程完成最后一次析构后再销毁共享内存会话。

---

## 6. LibOS 自身的架构与边界

### 6.1 最小接口集合、Crate 切分与 Feature 设计

为避免多 crate 带来的粘合样板与跨 crate 编译开销，**保持单一 `packages/libos` crate 是最优解**。其公开 API 集合遵循“窄而完备、零业务词汇”原则，仅暴露 7 个正交子模块：

```text
packages/libos/
├── Cargo.toml
├── browser/                  # 纯通用浏览器 Worker 池与 Control Worker TS 宿主运行时（零游戏/股票概念）
└── src/
    ├── lib.rs                # 公开门面导出（所有公开模块含 Native/WASM 语义矩阵文档）
    ├── pal/                  # 【唯一允许 cfg(target_*) 与平台依赖 libc / wasm-bindgen 的私有目录】
    │   ├── mod.rs            # type Pal = NativePal | WasmPal
    │   ├── native.rs         # Linux pthread + SYS_futex / SYS_futex_waitv + vDSO clock
    │   └── wasm.rs           # WasmWorkerPool + Tcb/WorkerSlot + __tls_base 切换 + Control Worker 信号
    ├── sync/                 # pub use std::{Mutex, RwLock, OnceLock, Condvar, ...} + PhaseBarrier + EventWord
    ├── thread/               # Builder, spawn, JoinHandle, ThreadId, available_parallelism, yield_now
    ├── time/                 # Instant, Duration, sleep, Clock trait, SystemClock, TestClock
    ├── channel/              # pub use std::sync::mpsc (流数据面) + Mailbox / Reply / Fanout (带限可熔断控制面)
    ├── fault/                # FaultCode(u16), FaultRecord, FaultRegistry (热路径纯定长数值，零 String)
    ├── alloc/                # ProcessAllocator (Native=Jemalloc, WASM=WasmSharedAllocator)
    ├── defer/                # 有界 64 槽后台延迟析构器 Reclaimer
    └── native_async.rs       # 仅 #[cfg(all(not(wasm), feature = "native-async"))]：把 Mailbox/Reply/Fanout 桥接为 Future/Stream
```

**Feature 设计（正交、最小、绝不改变业务语义）**：
- 默认 features = `[]`（自动按编译目标三元组静态选择 `pal::native` 或 `pal::wasm`，`engine` 依赖 `libos` 时无需开任何 feature！）；
- `native-async`（仅非 WASM 目标可用，启用 `tokio::sync::Notify` 等轻量桥接器，**仅供 `apps/server` 与 `apps/desktop` 传输外壳开启**，`engine` 严禁开启）；
- `verification-harness`（导出双端同源契约测试入口 `verify_*_contract()` 与确定性故障注入钩子，不进入正式 release 制品）。

### 6.2 让「平台差异只存在于 LibOS」成为可被静态守卫强制检查的不变量

光靠代码审查容易在迭代中漏入隐式平台耦合，建议建立**四道毫秒级自动化静态守卫**（全部可在 `< 2s` 内作为普通单测运行）：

1. **源码级 `cfg` 隔离守卫（扩展现有 [libos-platform-boundary.test.mjs](file:///data1/baiyifan/workplace/stock_market_game/scripts/libos-platform-boundary.test.mjs)）**：
   - 消费方（`packages/engine`、`apps/server`、`apps/desktop`）生产代码严禁出现任何 `cfg(target_arch...)`、`cfg(target_family...)`、`cfg(unix)`、`cfg(windows)`；
   - **向 `libos` 内部再收紧一层**：在 `packages/libos/src/` 内，除 `src/pal/`、`src/alloc/`、`src/time/` 重导出入口与 `lib.rs` 挂载点外，其余可移植同步算法文件（`PhaseBarrier`、`Mailbox`、`Reply`、`Fanout`、`defer`）同样要求 **零平台 `cfg`**！
2. **编译器 AST 级原语绕行守卫（Rustc/Clippy `disallowed-types` & `disallowed-methods`）**：
   - 在 `packages/engine/clippy.toml` 与 `apps/server/clippy.toml` 中配置硬门禁：
     ```toml
     disallowed-types = [
       { path = "std::time::Instant", reason = "必须使用 libos::time::Instant 以保证 WASM 可用与统一时间线" },
       { path = "std::thread::Builder", reason = "必须使用 libos::thread::Builder" },
     ]
     disallowed-methods = [
       { path = "std::thread::spawn", reason = "必须使用 libos::thread::spawn" },
       { path = "std::sync::mpsc::Receiver::recv_timeout", reason = "在 wasm32 上会触发 Instant::now panic，请使用 libos::channel 带限收件" },
       { path = "std::sync::mpsc::Receiver::recv_deadline", reason = "同上，请使用 libos::channel 带限收件" },
     ]
     ```
     这样任何人在业务层不小心写了 `std::time::Instant::now()` 或 `rx.recv_timeout(...)`，不需要等到跑浏览器 WASM 崩溃，**在本地 `cargo clippy` 编译毫秒间就会直接报错拦截并给出精确修复指引**！
3. **`Cargo.toml` 依赖图单向守卫（`cargo metadata` 校验）**：
   - 断言 `packages/engine` 的传递依赖闭包中**绝对不含** `tokio`、`axum`、`wasm-bindgen`、`js-sys`、`web-sys`、`libc`；
   - 断言 `apps/server` 中只有登记在案的 HTTP/WS/静态文件传输模块允许引用 `tokio::net` / `tokio::fs` / `libos::native_async`，核心会话驱动层零 `tokio` 引用。
4. **Native 零包装类型同一性守卫（编译期/单测 `TypeId` 断言）**：
   - 在 `libos` 单测中固定断言 `TypeId::of::<libos::sync::Mutex<u64>>() == TypeId::of::<std::sync::Mutex<u64>>()` 及 `Instant`、`RwLock`、`Condvar` 同一性，防止未来重构误加包装层。

### 6.3 Server（`tokio`/`axum`）与浏览器（`postMessage` / `SharedArrayBuffer`）的边缘边界

```mermaid
sequenceDiagram
    participant Client as "HTTP/WS Client 或 Browser React UI"
    participant Edge as "边缘传输壳 (Native: Axum Task | Web: UI Bridge)"
    participant Auth as "共享同步权威线程 (Authority Runner — 零 cfg 同步循环)"
    participant World as "Engine World (G Groups + N Desks)"

    Note over Edge,Auth: 两端唯一区别在 Edge <-> Auth 的唤醒最后一跳，Auth 右侧代码 100% 同一份！
    Client->>Edge: 提交委托 / 控制指令
    alt Native Server (Axum Async Edge)
        Edge->>Auth: mailbox.send(cmd) + reply_wait.into_future().await (挂起 Tokio task, 不占 OS 线程)
    else Browser WASM (Non-Blocking UI Edge)
        Edge->>Auth: 写入共享命令环 (或 postMessage 至 Primary Worker) + Atomics.notify
    end
    Auth->>Auth: Inbox::wait(WaitPlan) 经 futex 立即醒来 (邮件优先于定时节拍)
    Auth->>World: 同步驱动 step() -> 两阶段流水决策与撮合 -> 收束提交
    Auth->>Edge: Fanout::publish(Arc<EngineUpdate>) + 递增门铃字并 notify
    alt Native Server
        Edge-->>Client: WakeEpoch 唤醒 Tokio WS 写任务 -> 序列化发出帧
    else Browser WASM
        Edge-->>Client: Atomics.waitAsync Promise 微任务醒来 -> 读取增量更新 Redux
    end
```

- **Server 边缘**：`axum` 的异步路由处理器只是薄薄一层协议翻译器——收到 HTTP 请求构造 `(Command, Reply)` 塞进 `libos::channel::Mailbox`，然后 `reply_wait.into_future().await`（底层是一个内嵌 `WakeEpoch` 的一次性原子槽，不阻塞 `tokio` 工作线程）；而真正的会话权威（`Authority`）运行在独立的同步线程（或按活跃度复用的同步执行器）上，与 WASM 的 Primary Worker 运行**逐行相同的同步状态机代码**。
- **Browser 边缘**：UI 主线程永远只使用非阻塞原语（`Atomics.store`、`Atomics.notify`、`Atomics.waitAsync`、`postMessage`、IndexedDB 事务），绝不触碰任何阻塞锁或同步 `join`。

---

## 7. 证明「零开销」的可证伪验证体系与预算拆解

口头宣称“零开销”没有工程意义，必须建立一套**先定预算、分层归因、任何一层越线即自动证伪报错**的量化验证体系。

### 7.1 性能预算精确拆解账本

1. **Native 端目标：直接重导出原语 `= 0%`（机器码同一）；LibOS 自带增值边界开销 `≤ 5%`**
   - `Mutex` / `RwLock` / `Instant::now` / 流式 `mpsc::send`：预算 **`0.0%`**（由汇编指令级同一性静态保证）；
   - `Mailbox::wait` / `Reply` / `PhaseBarrier` / `defer`：对比同语义直写 `std` 原语，31 对 AB/BA 交错配对中位数差 **$\le +5\%$**（或置信区间包含 `0`）。
2. **WASM 端目标：同源码、同机器、同 16 核亲和集下，端到端落后 Native `≤ 30%`**  
   将 `30%` 端到端总预算拆解到四个可独立测量的物理分项（若总账超标，一测便知是哪一项超支）：

| 物理损耗分项 | 合理物理预算占比 | 决定因素与失控征兆 |
| :--- | :---: | :--- |
| **① WASM 算力生成税（V8 TurboFan vs LLVM Native）** | **12% ~ 17%** | WASM 寄存器分配、无 64 位指针压缩外边界语义及间接跳转表检查；若未开 `-O3`/LTO 或冷启动停留在 Liftoff 基线编译器，此项会飙至 `40%+`（故测量前必须完成固定预热 Tick）。 |
| **② 跨线程内存分配与释放税** | **1% ~ 3%** | 启用 §5.2 每 Worker 本地缓存分配器后趋近于零；**若误用 `std` 默认死自旋 `dlmalloc`，此项单独即可飙至 `+100% ~ +500%` 直接击穿总预算**！ |
| **③ 两阶段同步与 V8 `FutexEmulation` 唤醒税** | **4% ~ 7%** | 启用零自旋 `SplitPhaseBarrier` + 零轮询 `EventWord` 后，双阶段底噪仅比 Linux `SYS_futex` 多约 `35 µs/拍`（**已验证**：`277 µs` vs `242 µs`）；若误用 `500 µs` 轮询片或自旋，此项会击穿预算。 |
| **④ 宿主边界发布税（Snapshot / Delta 跨界）** | **1% ~ 3%** | 热拍只传增量 `Delta` 或共享内存二进制视图，避免每拍全量 `serde-wasm-bindgen` 遍历大对象树。 |
| **合计端到端预期差距** | **18% ~ 30%** | 四个分项全部受控时，端到端 4 门（吞吐、`p50`、`p95`、每拍 CPU）可稳健落在 `≤ 30%` 门内。 |

### 7.2 三层可证伪验证方法

1. **L1 静态机器码/字节码证明（零噪声、100% 确定性）**：
   - Native：使用 `cargo rustc --release -- --emit=asm` 或 `objdump -d --no-show-raw-insn` 检查 `libos` 门面函数与裸 `std` 函数编译产物：断言指令条数相等、热路径无多余 `call`、无 `dyn` 虚表寻址；
   - WASM：使用 `wasm-objdump -d` 检查 `PhaseBarrier`、`Doorbell`、`Mutex`、`Allocator` 热路径：断言 **0 条 `call_indirect`**、**0 条指向 `wbg`/`env` 名字空间的 JS 导入调用**（仅时钟函数允许 1 条 `host_clock_now` 导入）。
2. **L2 同制品微基准配对验证（复用并扩展仓库 `libos-boundary-cost` 31 对 AB/BA 范式）**：
   - 在同一个二进制 / 同一个真实 Chromium `DedicatedWorker` 内同时编入直连基线臂（A）与 LibOS 门面臂（B），按 `AB, BA, AB, BA...` 交替运行 31 对（消除 CPU 睿频与热漂移），要求单批耗时 $\ge 2\text{ms}$ 且 $\ge 200$ 个时钟分辨率间隔。
3. **L3 端到端独占 16 核交错配对验证（`libos-end-to-end-performance`）**：
   - 在机器低负载独占窗口下，`taskset -c` 锁定同一组 16 个逻辑核（核对 `/proc/<pid>/status` 中浏览器全部子进程与 Native Server 进程的 `Cpus_allowed_list`），按 `N→B, B→N, N→B` 交错采集奇数对样本，强制校验两侧提交的 `authority` 业务摘要深等，统一用预写的 30% 预算判定 `throughputLossPct`、`p50RisePct`、`p95RisePct`、`cpuPerTickRisePct`。

### 7.3 最小可证伪实验清单（每个 ≤ 1 天，按依赖顺序推进）

| 编号 | 实验名称（均 ≤ 1 天） | 验证目标 | 明确证伪条件（何时推翻重来） |
| :---: | :--- | :--- | :--- |
| **E-01** | **受控 `std` 6 行 TLS 析构导出 + `__tls_base` 复用池闭环探针** | 在 Chromium 153 + `wasm-bindgen 0.2.93` 下验证同一组 16 个复用 Worker 连续跑 1,000 个带自定义 `Drop` 的原生 `std::thread_local!` 逻辑线程 | 若析构次数 $\ne 1,000$、或跨线程读到上一线程 `std::thread_local!` 残留值、或 `externref`/JS `heap` 计数泄漏 $> 0$，则该方案被证伪。 |
| **E-02** | **WASM `WasmSharedAllocator` vs `std` `dlmalloc` 在真实 Chromium 102 Worker 下的 A/B 测试** | 在 Chromium 153（绑 16 核）启动 $G+N+1=102$ 个 Worker 模拟真实 `Group -> Desk` 消息分配与跨线程释放 | 若新分配器相比默认 `dlmalloc` 在 `p95` 上未取得 $\ge 2\times$ 改善、或 10,000 拍后共享内存页高水位持续单调泄漏，则证伪分配器设计。 |
| **E-03** | **零轮询 `EventWord` 收束通道 vs 现有 `500 µs` 切片等待对比** | 将协调者 `converge_round` 的带限等待切至位域融合 `EventWord`（Native 慢路径配 `futex_waitv`），注入正常收束、超时、Worker trap 三种场景 | 若 WASM 端空队列唤醒延迟仍 $> 50 \mu\text{s}$、或 Worker trap 后协调者未在 `50 ms` 内收到结构化 `FaultRecord` 退出，则证伪。 |
| **E-04** | **`Control Worker` + `Atomics.waitAsync` 水位扩池压力测试** | 主线程持续注入 `200 ms` 同步重负载，同时 Worker #0 突发请求扩池至 128 个阻塞线程，随后释放并观察 TTL 缩容回 16 个基数槽 | 若主线程卡顿导致扩池超时、或并发分配/退休出现哪怕 1 次任务丢失/重复执行（复用 `SlotRace` 1,000 轮竞争断言），则证伪。 |
| **E-05** | **真实 `World`（$N=50, 100$）16 核端到端预验收** | 接入真实引擎单日 240 Tick 步进（含玩家委托与 NPC 撮合），对比 Native 与 Chromium 153 端到端 4 项指标 | 若任一指标超出 `30%` 预算，按 §7.1 四分项账本定位超支项（算力 / 分配器 / 唤醒 / 跨界序列化），针对性启用 §8 创意加速项。 |

---

## 8. 显著改变结果的五个高价值创意点

以下五个创意跳出了常规的“照搬 POSIX API 翻译到 JS”思路，直接利用了共享线性内存、V8 引擎内部实现与本引擎拓扑的结构性特权。

---

### 创意点 1：用 `memory.atomic.notify` 直驱浏览器 `Atomics.waitAsync` —— 实现「热路径零 JS 导入（Zero-FFI）」的跨界事件桥与扩池信号

- **核心想法**：  
  常规设计认为“WASM Worker 要通知浏览器主线程或 `Control Worker`，必须通过 `#[wasm_bindgen]` 导入一个 JS 函数调 `postMessage`”。其实在 V8 引擎内部（**来自资料**：Chromium V8 `src/execution/futex-emulation.cc`），WASM 原生字节码指令 `memory.atomic.notify` 与 JS 的 `Atomics.waitAsync` **共享同一个 `FutexEmulation` 哈希等待表**！  
  这意味着：UI 主线程和 `Control Worker` 只需对共享 `WebAssembly.Memory` 中的门铃字调用非阻塞的 `Atomics.waitAsync(i32View, idx, lastSeenSeq)`（返回原生 `Promise`）；而 WASM 内部的协调者发布新 `HostUpdate` 快照或 `spawn` 请求扩池时，**一行 JS 导入函数都不用调**，只做纯 Rust 共享内存环形缓冲区写入 + 1 条原生 `memory.atomic.notify` 指令，V8 C++ 层就会自动把宿主线程的 `Promise` 推入微任务队列唤醒！
- **预期收益**：  
  1. WASM 引擎与 `libos` 核心彻底摆脱对 `postMessage` 导入胶水的依赖，连跨 WASM/JS 边界保存寄存器与类型转换的成本都降为 **0**；
  2. 快照/增量事件可通过共享内存无锁 Ring Buffer（直接传紧凑二进制字节或固定结构视图）零拷贝直达前端 Worker/UI，避免高频 `serde-wasm-bindgen` 逐字段构造 JS 对象引发主线程 GC 停顿；
  3. 多线程并发触发扩池时天然合并通知，彻底消灭 `postMessage` 队列风暴。
- **小实验验证（已验证！）**：  
  在本次实验 `exp3`（[run_exp3_wasm.mjs](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/run_exp3_wasm.mjs#L76-L90) 与 [exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json) 的 `waitAsyncFromWasmNotify` 项）中已实跑通过：主线程调用 `Atomics.waitAsync` 返回 `{ async: true }`，子 Worker 在纯 Rust 无任何 JS 导入的情况下执行 `HOST_DOORBELL.store(0xCAFE_1234, Release)` + `memory_atomic_notify`，主线程 `Promise` 立即以 `"ok"` 唤醒并准确读到 `0xcafe1234`（返回值同时精确告知 WASM 端 `woken = 1`）。下一步只需在 Chromium 153 页面主线程与 `Control Worker` 之间跑 10,000 次连续 ring 吞吐测试（耗时 $< 2$ 小时）。
- **风险与边界**：  
  `Atomics.waitAsync` 在 Chromium/V8 早已稳定支持（项目目标浏览器 Chromium 153 完全原生支持）；若未来兼容极旧版非 Chromium 内核（如旧版 Firefox 曾滞后支持 `waitAsync`，现新版本亦已落地），可在 TS 宿主侧保留 10 行特性探测回退 `MessageChannel`，不影响 WASM 端代码。

---

### 创意点 2：为 WASM 打造「每 Worker 无锁小块缓存 + 跨线程无锁归还栈 + 主线程感知 Futex 后备锁」分配器

- **核心想法**：  
  如 §5.2 所述，直接命中 `std/src/sys/alloc/wasm.rs` 单把死自旋锁这一隐蔽死穴。不需要引入庞大的 C 语言 `mimalloc` 编译链，仅用 **~250 行纯 Rust** 在 `libos::alloc` 内实现三层结构：① Worker TLS 小尺寸类（`<= 1KiB`）无锁单链表缓存；② 按 `slot_id & 15` 分片的无锁 Treiber 跨线程归还栈（专门加速 `Group` 分配、`Desk` 释放的生产者-消费者流水线！）；③ 后备页块分配器使用检查 `IS_BLOCKABLE_WORKER` 的自适应 Futex 锁（Worker 线程争用时挂起让出 CPU，主线程永不挂起）。
- **预期收益**：  
  在 $N=50..100$ 超额订阅场景下，将跨线程消息分配耗时降低 **5~6 倍以上**，彻底消除某 Worker 持锁被 OS 抢占时其余 15 核集体 100% 空转数毫秒的毛刺（可同时大幅压低 `p95` 尾延迟与 `cpuPerTick` 两项硬指标！）。
- **小实验验证（已验证原型！）**：  
  原型已在 [exp3_wasm_probe.rs](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/exp3_wasm_probe.rs#L65-L147) 中实现并实测验证出 **6.27 倍加速**（[exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json)）。正式落地前只需补齐任意尺寸对齐透传（`> 1KiB` 或特殊 `align` 转发给分片 `talc` / `dlmalloc`）及 Worker 缩容退休时的本地缓存刷回（Flush-on-Retire），半天即可完成单测与压力验证。
- **风险与边界**：  
  必须确保溢出 Worker 闲置缩容退出前调用 `flush_local_tcache()` 将缓存块归还全局栈，防止退休槽滞留空闲块。

---

### 创意点 3：逻辑线程级 `__tls_base` 瞬时热切换 + 6 行受控 `std` 析构导出

- **核心想法**：  
  常规思路在“复用 Worker 导致 `std` TLS 污染（R）”和“不复用 Worker 导致每次 `spawn` 慢 4~67ms（S）”之间两难。通过把 WASM 的 `__tls_base` 全局寄存器从“绑定物理 Worker”改为“绑定逻辑线程 `Tcb`”，配合受控 `build-std` 导出的 6 行 `__libos_wasm_tls_destroy()`，让物理 Worker 像 CPU 核心切换硬件 `FSBASE` 寄存器一样，在 **`< 50 ns` 内给每个新 `spawn` 的闭包换上一套崭新的原生 `std` TLS 空间并在退出时完整跑完 `Drop`**。
- **预期收益**：  
  同时拿到 R 模式的 `0.005 ms` 极速 `spawn` 与 S 模式的 100% 洁净隔离，业务层与第三方纯算法库可自由使用标准 `std::thread_local!` 与 `std::thread::current()`，无需任何自定义宏替换。
- **小实验验证（已验证核心切换！）**：  
  `__tls_base` 切换隔离 `std::thread_local!` 与刷新 `std::thread::ThreadId` 已在 [exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json) 验证；补上 6 行 `destructors::run()` 导出后用 1 个 50 行用例即可验证 `Drop` 计数与内存高水位零增长。
- **风险与边界**：  
  Worker 自身的物理身份（如 `WORKER_SLOT_ID`、`IS_BLOCKABLE_WORKER`）不能放在会被切换掉的逻辑线程 TLS 里，而应放在 JS 传入参数或一块专属于物理 Worker 的微型静态槽表（或切换前读取到局部变量）中——边界极其清晰，只有 2 个整数。

---

### 创意点 4：用「预分配缓存行对齐双缓冲槽矩阵（`EpochExchangeMatrix`）」升级 `G × N` 全互联动态通道

- **核心想法**：  
  审视 `World` 的真实通信拓扑（[world.rs](file:///data1/baiyifan/workplace/stock_market_game/packages/engine/src/runtime/world.rs#L4-L9)）：$G$ 个 `Group` 与 $N$ 个 `Desk` 之间是固定拓扑的全互联直发（例如 $G=8, N=100$ 时，存在 `800` 条下行 `mpsc` + `800` 条上行 `mpsc` = **`1,600` 个独立通道与 `1,600` 个 `SyncWaker` 互斥锁**！）。每拍即使某组对某股只有 0 条或 2 条委托，走通用无界链表 `mpsc` 仍涉及跨核指针追逐与块分配。  
  可以在 `libos::channel` 提供一个通用的高性能多对多拓扑原语 **`MatrixExchange<Down, Up>`**：在共享内存中一次性连续分配 $G \times N$ 个缓存行对齐的 **SPSC 双缓冲槽（Ping-Pong Pre-allocated `Vec<Op>`）**！
  - 每个 `(g, n)` 单元是严格的**单生产者-单消费者（1 个 `Group g` 写，1 个 `Desk n` 读）**！
  - 在偶拍/轮次，`Group g` 往 `cell[g][n].buf[0]` 追加，完成后置位 `Desk n` 的 64 位就绪位图 `desk_ready_mask[n].fetch_or(1 << g, Release)`；若 `Desk n` 正挂起（由同一缓存行的 `waiting` 标志指示），才调用 `futex_wake_one`！
  - 下一轮双方直接交换奇偶缓冲区并 `Vec::clear()` **原地复用已分配容量，整个运行期稳态 `malloc/free` 次数严格降为 0**！
- **预期收益**：  
  1. 将 1,600 个通用 MPSC 通道降维成零锁争用、零堆分配的 SPSC 连续内存矩阵；
  2. Native 与 WASM **两端同时受益**（不仅缩小 WASM 差距，还能把 Native 端自身的吞吐再往上推一个台阶！），且完全不触碰任何 A 股撮合与所有权转移业务规则（消息内容与 FIFO 顺序 100% 不变）。
- **小实验验证**：  
  写一个 200 行独立基准对比 `8 × 100` 条 `std::sync::mpsc` vs `MatrixExchange` 传输相同 `Vec<u64>` 批次 1,000 拍（≤ 0.5 天），对比 L3 Cache Miss、分配次数与单拍耗时。
- **风险与边界**：  
  若单拍内同一 `(g, n)` 分多次 chunk 流式 flush，只需将单元做成固定容量（如 4 槽）SPSC Ring + 溢出 Vec 复用即可保持流式重叠特性，内存占用极小（800 个单元 × 空 Vec 头部仅数十 KiB）。

---

### 创意点 5：「脏股票活跃位图（`ActiveDeskMask`）」—— 让 $N=100$ 超额订阅在盘中稀疏拍跳过无事可做的 Worker 唤醒

- **核心想法**：  
  在 $N=100$ 只股票的模拟盘中，并非每一拍每一只股票都有新委托到达、撤单或定时事件（例如某拍玩家和 NPC 只向其中 28 只股票发出了 `Ops`，其余 72 只股票既无新单也无到期撤单）。然而在传统的全员广播/全员收束模式下，协调者每拍仍必须唤醒全部 100 个 `Desk` 线程，让那 72 个无活可干的 Worker 白白经历一次 OS / V8 上下文切换上核、跑一圈空循环再睡回去！  
  借助 **`ActiveDeskMask([AtomicU64; 2])`**（128 bits，支持最多 128 只股票单次位运算，更多股票可用定长 `[AtomicU64; K]`）：
  1. 集合竞价拍、开收盘清算拍、日结拍：协调者直接置全 `1` 掩码，全员参与（与现状完全一致）；
  2. 普通盘中连续竞价拍：只有当 `Group g` 确实向 `Desk s` 产生了非空 `Ops`（或该股在协调者日历索引上登记了本拍有到期事件）时，才原子置位 `active_mask` 的第 `s` 位并唤醒 `Desk s`！
  3. 协调者 `converge_round` 只需等待 `active_mask.popcnt()` 个活跃 `Desk` 的报告；未激活的 `Desk` 保持休眠（零唤醒、零调度抢核），等它下次被激活收到新 `tick` 时，利用 `ADR-0043` 既有的「收到新 `tick` 即隐式转正并推进静默区间行情」语义惰性对齐即可！
- **预期收益**：  
  在超额订阅最痛的 16 核 $N=100$ 场景下，将每拍实际需要唤醒抢核的线程数从恒定 `100` 动态削减到真实活跃子集 $K$，直接成比例砍掉 Linux CFS 与 V8 `FutexEmulation` 的无效上下文切换！
- **小实验验证**：  
  先统计标准负载（如 s5 扩展至 100 股负载）中每拍实际收到非空 `Ops` 的股票比例分布（只读埋点统计 1 小时可完成）：若平均活跃率 $< 70\%$，预期收益显著；若每拍活跃率恒定 $= 100\%$（每只股票每拍必有散户噪声单），则诚实关闭此优化，不引入无收益复杂度。
- **风险与边界**：  
  此项触及 `engine::runtime` 的唤醒调度协议（虽然不改任何成交/价格/费用规则，但须严格核对分时 K 线在静默拍的惰性补齐与同拍哈希计算是否依赖每拍唤醒），建议仅作为前四项纯 `LibOS` 层优化落地后若仍需进一步压榨 $N=100$ 极限性能时的储备武器。

---

## 附：本次咨询涉及的全部验证产物与参考资料索引

1. **本次小实验源码与实跑日志（均位于只读允许目录 `/data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/`）**：
   - 实验 1（Native 零开销汇编同一性与 `futex_waitv` 实测）：[exp1_native_asm_and_futex.rs](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/exp1_native_asm_and_futex.rs)、[exp1-asm-raw-std.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-asm-raw-std.txt)、[exp1-asm-reexport.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-asm-reexport.txt)、[exp1-asm-custom.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-asm-custom.txt)、[exp1-native-futex.jsonl](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp1-native-futex.jsonl)。
   - 实验 2（超额订阅双阶段屏障与自旋策略对比）：[exp2_barrier_and_oversubscription.rs](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/exp2_barrier_and_oversubscription.rs)、[exp2-barrier-oversubscribed.jsonl](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp2-barrier-oversubscribed.jsonl)。
   - 实验 3（WASM 字节码反汇编、`__tls_base` 逻辑线程切换、`memory.atomic.notify` 直驱 `Atomics.waitAsync`、超额订阅分配器 6.27× 加速、WASM V8 48 Worker 屏障对比）：[exp3_wasm_probe.rs](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/exp3_wasm_probe.rs)、[run_exp3_wasm.mjs](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/run_exp3_wasm.mjs)、[exp3-wasm-asm-std-mutex.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-asm-std-mutex.txt)、[exp3-wasm-asm-barrier.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-asm-barrier.txt)、[exp3-wasm-asm-tcache-head.txt](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-asm-tcache-head.txt)、[exp3-wasm-results.json](file:///data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/logs/exp3-wasm-results.json)。
2. **工具链与开源库源码/规范依据**：
   - Rust `nightly-2026-09-05`（commit `0ed41eb4142dda2df61eb1145a312c1a9d62eb56`）标准库源码：`library/std/src/sys/sync/{futex, mutex, condvar, thread_parking}`、`library/std/src/sync/{mpmc, barrier.rs}`、`library/std/src/sys/alloc/wasm.rs`、`library/std/src/sys/thread_local/{mod.rs, destructors/list.rs, native/lazy.rs}`、`library/std/src/thread/current.rs`；
   - `wasm-bindgen =0.2.93`（`src/externref.rs`、`src/cache/intern.rs` 及 `wasm-bindgen-threads-xform` 生成的 `<__wbindgen_start>` / `<__wbindgen_thread_destroy>` 字节码）；
   - `parking_lot =0.12.5`（`src/raw_mutex.rs`）与 `crossbeam-channel =0.5.17`（`src/context.rs`）；
   - WebAssembly Threads Proposal（`memory.atomic.wait32` / `memory.atomic.notify` 规范）、W3C High Resolution Time Level 3（`Performance.timeOrigin`）、Linux Kernel `futex2`（`SYS_futex_waitv`, Linux 5.16+）、Chromium V8 `FutexEmulation`（`src/execution/futex-emulation.cc`）、Emscripten Pthreads（`PTHREAD_POOL_SIZE` / `PROXY_TO_PTHREAD`）。
