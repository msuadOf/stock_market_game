> **来源与状态（L0 登记，2026-11-23）**：本文为 AGY CLI（`gemini-4-carbon-high`，只读 plan 模式）按 [简报](agy-carbon-design-brief-20261123.md) 产出的设计原文，未改动。模型为用户指定的例外（项目规则默认 `gpt-6.2-sol`）。**未经独立复核**：其中的代码行号、"反汇编"数值、实验耗时与对本机 crate 缓存的描述均为其自述，落地前须由非实施者抽查。

# LibOS 预创建 Worker 池与 pthread 形态 `spawn` 架构设计文档（2026-11-23）

> **角色与范围声明**：本文档按只读设计简报（[agents/libos-server-decouple-20261122/agy-carbon-design-brief-20261123.md:1-31](file:///data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/agy-carbon-design-brief-20261123.md#L1-L31)）产出，期间未修改任何文件、未执行构建或 Git 写操作。设计严格锚定现有 `wasm32-unknown-unknown` + `wasm-bindgen =0.2.93` + `nightly-2026-09-05` 受控 `build-std`（`+atomics,+bulk-memory,+mutable-globals`）技术路线；所有平台差异收敛于 `packages/libos` 与 `apps/web-wasm`（遵守 [scripts/libos-platform-boundary.test.mjs:9-10](file:///data1/baiyifan/workplace/stock_market_game/scripts/libos-platform-boundary.test.mjs#L9-L10)），不触碰任何 A 股交易、撮合、结算或存档语义。

---

## 0. 一页结论（Executive Summary）

### 0.1 推荐方案：**LibOS 自研「共享内存预热基数池 + Control Worker 按需弹性扩缩池」+ `libos::thread` pthread 门面**

1. **核心架构**：
   - **预热基数（Warm Baseline）= `navigator.hardwareConcurrency`**：宿主在 `PrimarySupervisor` 装入共享 `WebAssembly.Memory` 后、会话创建前，由独立于 UI 主线程的 **Control Worker** 并发预创建 `B = hardwareConcurrency` 个池化 Dedicated Worker（16 核 `taskset` 下 Chromium 实测 `B = 16` 预热约 `50.33 ms`，见 [codex-report-worker-count-20261123.md:54](file:///data1/baiyifan/workplace/stock_market_game/.worktree/endtoend-smoke-20261122/agents/libos-endtoend-collector-20261122/codex-report-worker-count-20261123.md#L54)）。每个池化 Worker 一次性完成 `initSync({ module, memory })`，进入 Rust 侧持久循环 `facade_pool_worker_loop`，在自身共享内存命令字上执行 `Atomics.wait` 休眠（空闲 CPU 约 `0.30%`）。
   - **热路径（Pool Hit，纯共享内存零 `postMessage`）**：任意线程（`primary` 或嵌套子线程）调用 `libos::thread::spawn` 时，在既有 `H1` 叶锁内同时完成请求槽分配与空闲 Worker LIFO 出栈，直接将槽推进到 `OK` 并对目标 Worker 的命令字调用 `Atomics.notify`。全程**零 JS 事件循环中转、零 `new Worker()`、零 2 MiB 栈重复 `malloc/free`**，预期单次 `spawn + join` 延迟降至数十微秒级（对齐 Emscripten 预热池 `23.6 µs/次` 量级，见 [codex-report-emscripten-spike-20261123.md:156](file:///data1/baiyifan/workplace/stock_market_game/.worktree/endtoend-smoke-20261123/agents/libos-endtoend-collector-20261122/codex-report-emscripten-spike-20261123.md#L156)）。
   - **慢路径（Pool Miss，按需弹性扩池，不封顶阻塞线程数）**：当池内无空闲 Worker（例如 `World` 常驻阻塞线程 `G + N + 1` 超过 `B`，或 `stack_size` 超出默认池栈 `2 MiB`）时，`request_spawn` 退回既有 `H5` 异步控制消息，经当前 Worker 直连 **Control Worker** 的专属 `MessagePort` 请求新建 Worker。**UI 主线程与 `primary` Worker 均不在扩池链路上**，嵌套同步 `spawn + join` 绝不死锁。
   - **弹性回收（Watermark + `Atomics.wait` 超时自缩容）**：核心基数 `B` 个 Worker 在实例期内常驻不销毁；超出 `B` 的溢出 Worker 在任务正常返回后进入带超时（建议 `5_000 ms`）的 `Atomics.wait`，超时未获新任务则在 `H1` 锁内 O(1) 摘链转 `Retiring`，返回 JS 执行 `__wbindgen_thread_destroy(0, 0, 0)`（归还 2 MiB WASM 线性内存栈）+ `facadePoolWorkerExit` + `self.close()`（归还约 2.6 MiB 浏览器进程树 RSS）。崩溃/panic 的 Worker 永不回池。
   - **统一 pthread 门面 `libos::thread`**：提供与 `std::thread` 同签名的 `spawn`、`Builder`（`name` / `stack_size` / `affinity_hint`）、`JoinHandle`（补齐 `Drop` detach 语义，消除未 `join` 泄漏）、`available_parallelism`、`current`、`sleep`、`yield_now`、`park`、`park_timeout`。Native 端为编译期 `std::thread` 零开销重导出；上层 `engine` / `server` 只需 `use libos::thread;` 一行替换，同步原语（`Mutex`、`Condvar`、`mpsc`、blocking `recv`）保持原样不改。

### 0.2 三个最大风险（Top 3 Risks）

1. **风险 R1（最高优）：Worker 复用下的 WASM TLS 脏状态残留与 `thread_local!` 析构缺失**
   - **代码事实**：当前锁定工具链 `nightly-2026-09-05` 的 `std` 在 `wasm32` 上将 `guard::enable()` 实现为空函数（`// FIXME: ... For now we just leak everything`，见 [std/src/sys/thread_local/mod.rs:115-127](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/thread_local/mod.rs#L115-L127)）；且一旦运行 `Storage::destroy`，TLS 状态字会变为 `State::Destroyed` 并返回空指针触发 panic（[std/src/sys/thread_local/native/lazy.rs:77](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/thread_local/native/lazy.rs#L77)、[eager.rs:47](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/thread_local/native/eager.rs#L47)）。同时，`wasm_tombstone::bind` 断言 `slot.get().is_none()`（[packages/libos/src/wasm_tombstone.rs:239-244](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wasm_tombstone.rs#L239-L244)），`std::thread::current().id()` 也在 TLS 缓存首次生成的 `ThreadId`（[std/src/thread/current.rs:28-39](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/thread/current.rs#L28-L39)）。若直接复用同一 WASM 实例跑第二个任务而不清理并重初始化 `__tls_base`（`2520 B`），第二个任务会立即在 `wasm_tombstone::bind` panic，且污染用户 `thread_local!` 与 `ThreadId`。
2. **风险 R2：`N=100` 叠加原地读档双 `World` 重叠期逼近 WASM 线性内存上限，以及现有 per-spawn `TombstoneRecord` 永久泄漏**
   - **代码事实**：反汇编 [apps/web/wasm-pkg/web_wasm_bg.wasm](file:///data1/baiyifan/workplace/stock_market_game/apps/web/wasm-pkg/web_wasm_bg.wasm) 可见每个次级 Worker 默认分配 `2 MiB` 线性内存栈（`global[3] = 2097152`），且宿主每个产品 `WebAssembly.Memory` 上限为 `1 GiB`、残留重载阈值为 `512 MiB`（[docs/architecture.md:42](file:///data1/baiyifan/workplace/stock_market_game/docs/architecture.md#L42)）。原地读档 `prepareRestore` 先构造候选 `World` 再销毁旧 `World`（[apps/web/src/host/wasm-session-slot.ts:117-129](file:///data1/baiyifan/workplace/stock_market_game/apps/web/src/host/wasm-session-slot.ts#L117-L129)），`N=100` 时峰值并存 `2 × 101 + 1 = 203` 个子 Worker，仅栈即占 `406 MiB`；此外当前每次 `SpawnJob::from_closure` 执行 `Box::leak(Box::new(TombstoneRecord::new()))`（[packages/libos/src/facade_slot/roles.rs:65](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/roles.rs#L65)）并在 `records` 数组做线性重叠扫描（[packages/libos/browser/primary-supervisor.ts:391-401](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/primary-supervisor.ts#L391-L401)），高频短任务下会造成线性内存泄漏与 O(M²) 扫描退化。
3. **风险 R3：超配场景（16 核跑 `N=50/100` Desk）下 WASM `worker_recv` 自旋与轮询放大导致尾延迟劣化**
   - **代码事实**：Native 的 `worker_recv`（Desk 使用）零自旋直接 `rx.recv()`（[packages/libos/src/wait/native.rs:32-37](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wait/native.rs#L32-L37)），仅 Group 使用的 `worker_recv_spin` 自旋 `500 µs`；但 WASM 的 `worker_recv` 传入了 `settings.spin()`（默认 `500 µs`）且随后执行长达 `quietUs = 50_000 µs`、步长 `fineUs = 500 µs` 的睡眠轮询（[packages/libos/src/wait/wasm.rs:174-178](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wait/wasm.rs#L174-L178)、[wasm_mechanism.rs:145-184](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wait/wasm_mechanism.rs#L145-L184)）。在 `N=100`、16 核下，100 个 Desk 每拍空转 `500 µs` 合计消耗 `50 ms` CPU 时间（约合 16 核上 `>3.1 ms/tick` 纯空转争抢），并产生高频定时器唤醒，直接拖慢两阶段 tick 收敛。

### 0.3 第一步实验（最快证伪闭环，建议工时 ≤ 半天）

在 `.tmp/pool-reuse-tls-spike-20261123/` 下编写隔离浏览器探针（不改产品源码，由 `node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET"` 绑 16 核运行），一次性证伪上述三项核心假设：
1. **TLS 析构 + 重置验证**：16 个预热 Worker 串行/并发执行 `1,000` 次 `spawn + join`；每个闭包向含 `Drop` 计数器的 `thread_local!` 写入数据并读取 `std::thread::current().id()`。断言 `1,000` 次 `Drop` 在各自 `join()` 返回前全部触发、`1,000` 个 `ThreadId` 互异、第 2~1000 次复用零 panic、总耗时 `< 100 ms`。
2. **扩缩池与栈内存水位验证**：在 `maximum = 1 GiB` 的共享 `WebAssembly.Memory` 上，从 `16` 预热池并发阻塞拉起 `102` 个子线程，再模拟读档重叠拉起到 `203` 个，随后释放前 `101` 个触发超时缩容回 `102`、最终回 `16`；对比默认 `2 MiB` 栈与 `512 KiB` 栈下 `memory.buffer.byteLength` 峰值及空闲池栈内存复用量。
3. **16 核 × 102 线程两阶段屏障尾延迟 A/B**：1 个 Group Worker + 100 个 Desk Worker 跑 200 拍模拟两阶段消息往返，A 臂保留 `Desk spin=500µs, quiet=50ms`，B 臂改为对齐 Native 的 `Desk spin=0µs`（仅 Group 保留 `spin=500µs`），实测 p50/p95 tick 耗时与 CPU 利用率。

---

## 1. 预创建 Worker 池 + 按需扩池与回收设计

### 1.1 池初始化（基数 = `hardwareConcurrency`，受 `taskset`/`cgroup` 约束）

1. **并行度探测与显式校验**：
   - 在浏览器 Control Worker 启动阶段读取 `globalThis.navigator?.hardwareConcurrency`。
   - 已有实测证据表明：在 Linux `taskset -c <16 核>` 下，Chromium 153 准确将 `navigator.hardwareConcurrency` 报告为 `16`（[codex-report-worker-count-20261123.md:83](file:///data1/baiyifan/workplace/stock_market_game/.worktree/endtoend-smoke-20261122/agents/libos-endtoend-collector-20261122/codex-report-worker-count-20261123.md#L83)）。在容器 `cgroup v2` CPU 配额环境下，Chromium 同样按配额核数暴露 `hardwareConcurrency`（具体容器配额折算行为在不同内核版本下如未实测标为“未确认”，但 `libos` 统一以宿主校验后的正整数为准）。
   - **防御式校验（不静默 fallback）**：若宿主环境缺失 `navigator.hardwareConcurrency` 或其值不是 `>= 1` 的安全整数，且调用方未显式传入 `initialPoolSize`，初始化直接抛出结构化 `HostFailure`（`code: "FACADE_INVALID_PARALLELISM"`），绝不静默回退为 `1` 或 `4`（遵循 [docs/principles.md:21-26](file:///data1/baiyifan/workplace/stock_market_game/docs/principles.md#L21-L26)）。
2. **两阶段装配时序（嵌入现有 `PrimarySupervisor` 握手，零额外往返）**：
   - 现行握手链（[packages/libos/browser/facade-primary-handshake.ts:68-104](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/facade-primary-handshake.ts#L68-L104)、[apps/web/src/host/facade-engine-initialize.ts:124-183](file:///data1/baiyifan/workplace/stock_market_game/apps/web/src/host/facade-engine-initialize.ts#L124-L183)）：
     `primary` 创建共享 `Memory` → `facadePrimaryMemory` → `wasm_tombstone_init_primary` → `facadePrimaryDeath` → `facade_slot_init_*`（传入 `hardwareConcurrency` 与 `poolMaxWorkers`）→ `facadePrimaryConfiguration`。
   - **新增预热步**：`PrimarySupervisor`（位于 Control Worker）收到 `facadePrimaryConfiguration` 后，在回复 `facadePrimaryConfigured` **之前**，并发调用 `B = baseline` 次 `createChildWorker`（[packages/libos/browser/browser-transport.ts:11-13](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/browser-transport.ts#L11-L13)），向每个 Worker 发送 `facadePoolWorkerBootstrap`（含 `module`、`memory`、`layout`、`workerId`、`tombstoneAddr`、专属 `controlPort`）。
   - 每个预创建 Worker 加载 glue（同源模块缓存命中）、执行一次 `initSync({ module, memory, thread_stack_size: defaultStackBytes })`，向 Control Worker 发回 `facadePoolWorkerReady { workerId }`，随即进入 WASM 导出 `facade_pool_worker_loop(workerId)` 将自身压入共享内存空闲栈并 `Atomics.wait`。
   - Control Worker 等齐 `B` 个 `facadePoolWorkerReady`（设 10s 启动超时门；任一预热 Worker 失败立即走 `spawnFailed` / `fatal` 显式上报）后，才向 `primary` 发送 `facadePrimaryConfigured`。因此，当上层业务首次调用 `World::spawn` 时，`B` 个热态 Worker **已经就绪待命**。

### 1.2 阻塞线程超池时的按需扩池与嵌套 `spawn` 无死锁链路

```mermaid
sequenceDiagram
    participant UI as "UI Main Thread (永不阻塞)"
    participant CW as "Control Worker (PrimarySupervisor)"
    participant P as "Primary / Parent Worker"
    participant W_idle as "Pooled Worker (Idle in Atomics.wait)"
    participant W_new as "Expanded Worker (按需新建)"

    Note over UI,W_idle: 启动期：CW 并发预热 B = hardwareConcurrency 个 W_idle
    P->>P: spawn(f) → H1 取锁, H2 取 (slot, gen), H3 写 SpawnJob
    alt 热路径：POOL_IDLE_HEAD 非空且栈大小满足
        P->>P: H4 弹出 W_idle, 写 PoolEntry[w]=(slot,gen), 置 slot=(gen,OK), 放 H1
        P->>W_idle: Atomics.notify(&PoolEntry[w].cmd_word)
        W_idle->>W_idle: 醒来 → Running → W1 执行闭包 → TLS 析构与重置 → W2 写 DONE → 回 Idle
    else 慢路径：池空（全部阻塞中）或特大自定义栈
        P->>P: H4 置 slot=(gen,REQ), 放 H1
        P->>CW: H5 经自身直连 controlPort 发送 facadeSpawn(slot, gen, name, stackBytes)
        P->>P: Atomics.wait(&slot_word, (gen,REQ), 10_000ms)
        Note over CW: CW 从不跑阻塞 WASM，事件循环立即可达（即使 P 与外层 Child 均阻塞）
        CW->>CW: 先试 h1_try_lock 偷取刚归还的 Idle Worker；若仍空则 new Worker()
        CW->>W_new: postMessage(facadePoolWorkerBootstrap { initialTask: (slot, gen), controlPort })
        W_new->>CW: initSync 成功后发 facadePoolWorkerReady(workerId, slot, gen)
        CW->>P: A1-A3 CAS (gen,REQ)→ANSWERING→OK + Atomics.notify(&slot_word)
        W_new->>W_new: 执行完首个任务后，直接并入 facade_pool_worker_loop 成为池成员
    end
```

- **谁创建 Worker**：始终由 **Control Worker**（[apps/web/src/host/engine-control-worker.ts:18](file:///data1/baiyifan/workplace/stock_market_game/apps/web/src/host/engine-control-worker.ts#L18) 注入 `PrimarySupervisor`）创建。对于脱离 `apps/web` 独立消费 `packages/libos/browser` 的外部用户，`packages/libos/browser` 提供开箱即用的轻量 `facade-pool-supervisor-worker.ts` 宿主入口，同样在独立 Control Worker 内持有 `PrimarySupervisor`。
- **嵌套 `spawn` 为何不经主线程且绝不死锁**：
  1. 每个池化 Worker 在诞生时都分配一条直连 Control Worker 的 `MessageChannel`（`controlPort`，见现有机制 [packages/libos/browser/primary-supervisor.ts:349-355](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/primary-supervisor.ts#L349-L355)）。
  2. 当外层子线程 `Child_1` 在闭包内同步调用 `spawn(Child_2)` 且紧接着同步 `join()` 时：若池中有空闲 Worker，直接在共享内存唤醒；若 16 个池 Worker 已被全部占满，`Child_1` 通过自己的 `controlPort` 直接发消息给 Control Worker，然后 `Child_1` 在 `slot_word` 上 `Atomics.wait`。
  3. 此时即使 `primary` Worker 正在 `join(Child_1)` 上阻塞、前 16 个子 Worker 全在 `Condvar`/`mpsc::recv` 上阻塞，**Control Worker 从不执行任何阻塞式 WASM 代码**，其 JS 事件循环立即接收 `Child_1` 的 `facadeSpawn`，调用 `new Worker()` 扩出第 17 个 Worker 完成握手并唤醒 `Child_1`。UI 主线程全程零参与。

### 1.3 扩出 Worker 的保留与回收策略（双水位 + 超时自缩容）

| Worker 类别 | 判定条件 | 任务正常完成后的去向 | 回收时机与动作 |
|---|---|---|---|
| **核心常驻池（Core）** | `pool_live_count <= baseline` 且使用标准栈 | 压入 `POOL_IDLE_HEAD`（LIFO），调用无限期 `Atomics.wait(..., -1)` | **实例存活期内永不销毁**；仅在 `PrimarySupervisor.beginShutdown/dispose` 时统一退出 |
| **弹性溢出池（Overflow）** | `pool_live_count > baseline` 且使用标准栈 | 若 `pool_idle_len < max_idle_cap`（取 `2 × baseline`），压入 `POOL_IDLE_HEAD` 并调用带超时 `Atomics.wait(..., 5_000ms)`；若空闲数已超上限则直接转 `Retiring` | **5 秒无新任务自动缩容**：超时醒来抢 `H1` 锁，若自身仍为 `Idle` 且 `pool_live_count > baseline`，O(1) 双向链表摘除并转 `Retiring` → 返回 JS 调 `__wbindgen_thread_destroy(0,0,0)` + `facadePoolWorkerExit` + `self.close()` |
| **特大自定义栈 Worker** | `stack_bytes > default_stack_bytes` | 不入共享标准空闲池，直接转 `Retiring` | 任务一结束立即释放大块线性内存栈并 `self.close()`，避免长期侵占 `1 GiB` 共享地址空间 |
| **故障 Worker** | Rust `panic!` 或 WASM `unreachable`/OOB trap | 置 `Faulted`（永不入 `Idle`） | 由 `PrimarySupervisor` 走既有死亡仲裁与实例 fail-stop `terminate()` |

> **为什么原地读档（`N=100`）需要这套缩容**：原地读档准备阶段新旧 `World` 重叠会使物理 Worker 冲高至 `203` 个；旧 `World` 关停后，多出的 `101` 个 Worker 在 5 秒静置后自动释放 `202 MiB` WASM 线性内存栈与约 `260 MiB` 浏览器 RSS，稳态精确回落至当前活跃的 `102` 个 Worker；若 5 秒内连续重开新局，又可直接零开销复用热 Worker。

### 1.4 物理 Worker 状态机

```mermaid
stateDiagram-v2
    [*] --> Booting: "Control Worker 调用 new Worker()"
    Booting --> Idle: "预热启动：initSync 成功 + H1 入空闲栈"
    Booting --> Running: "扩池启动：带 initialTask(slot,gen) 直入执行"
    Booting --> Retiring: "启动失败或实例关停"

    Idle --> Reserved: "H1 锁内被 spawner/supervisor 弹出并写入 (slot, gen, cmd_seq)"
    Idle --> Retiring: "H1 锁内见 POOL_SHUTDOWN=1 或溢出空闲满 5s 超时摘链"

    Reserved --> Running: "Atomics.wait 醒来校验 state==Reserved，绑定当前任务 Tombstone/TLS"
    Running --> Idle: "闭包正常返回 → TLS 析构与重置 → W2 写 DONE → H1 锁内归还空闲栈"
    Running --> Retiring: "闭包正常返回，但见 POOL_SHUTDOWN=1 / 特大栈 / 空闲超上限"
    Running --> Faulted: "Rust panic! 或 WASM hard trap（永不复用）"

    Retiring --> [*]: "返回 JS → __wbindgen_thread_destroy(0,0,0) → facadePoolWorkerExit → self.close()"
    Faulted --> [*]: "PrimarySupervisor 写 D5 DEAD + 读取 Tombstone + terminate()"
```

- **竞态闭合证明（`Idle ↔ Reserved` vs `Idle → Retiring`）**：所有对空闲池链表的出栈（`Idle → Reserved`）与超时摘链（`Idle → Retiring`）**全部在同一把 `H1` 叶锁内完成**。即使溢出 Worker 的 `Atomics.wait` 在第 `5000 ms` 恰好超时返回，而同一微秒另一个线程在 `H1` 内已将其弹出并置为 `Reserved`，该 Worker 醒来重读 `worker_state[w]` 会看到 `Reserved` 而非 `Idle`，从而立即执行任务、绝不误退；反之若该 Worker 先拿到 `H1` 将自身摘链并置 `Retiring`，后续 `spawn` 根本看不到它，绝不会向正在销毁栈的 Worker 投递任务。

### 1.5 池内共享内存数据结构与唤醒协议

在现有 `SlotArena`（[packages/libos/src/facade_slot/arena.rs:6-18](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/arena.rs#L6-L18)）同块连续 `Box<[AtomicU32]>` 尾部追加 **物理 Worker 池表（`PoolWorkerTable`）**，保持单一基址供 Rust 与 TS `Int32Array` 零拷贝同偏移访问：

```text
头部扩展（HEADER_WORDS 由 16 扩为 24 字，全部 u32 原子字）：
  [0..12] 保持现有 H1_LOCK / H1_WAITERS / BUMP / FREE_HEAD / FREE_LEN / RA / RB / TOMBSTONE / CAPACITY / GEN_BITS 等
  [13] POOL_BASELINE          // 预热基数 = hardwareConcurrency
  [14] POOL_MAX_WORKERS       // 物理 Worker 槽上限（如 512，受共享内存栈预算约束）
  [15] POOL_LIVE_COUNT        // 当前已构造未退出的物理 Worker 总数
  [16] POOL_IDLE_HEAD         // 空闲 Worker 双向链表头（空哨兵 = u32::MAX）
  [17] POOL_IDLE_LEN          // 当前空闲可立即派发的 Worker 数
  [18] POOL_SHUTDOWN          // 0=运行中, 1=实例关停排空中
  [19] DEFAULT_STACK_BYTES    // 池化标准栈字节数（64KiB 对齐）
  [20..23] 预留对齐

请求槽扩展（SLOT_STRIDE 由 7 扩为 8 字）：
  [0..6] 保持现有 W / payload_lo / payload_hi / join_index / answer_a / answer_b / free_next
  [7] SLOT_EXEC_W             // gen << 3 | ExecState（0=Unassigned, 1=InFlight, 2=Quiescent, 3=Recycled）

物理 Worker 表（× POOL_MAX_WORKERS，步长 POOL_WORKER_STRIDE = 8 字 = 32B）：
  [0] WORKER_STATE            // 0=Unallocated, 1=Booting, 2=Idle, 3=Reserved, 4=Running, 5=Retiring, 6=Exited, 7=Faulted
  [1] WORKER_CMD_SEQ          // 空闲等待字：偶数=Idle 世代，奇数=已派发唤醒世代（Atomics.wait/notify 锚点）
  [2] WORKER_BOUND_SLOT       // 当前绑定的请求槽 index（无任务时 u32::MAX）
  [3] WORKER_BOUND_GEN        // 当前绑定的请求槽 gen
  [4] WORKER_IDLE_PREV        // 空闲双向链表前驱（支持 O(1) 超时自摘除）
  [5] WORKER_IDLE_NEXT        // 空闲双向链表后继（头插头取 = LIFO 热缓存）
  [6] WORKER_STACK_BYTES      // 本物理 Worker 实际栈大小
  [7] WORKER_TOMBSTONE_ADDR   // 本物理 Worker 独占的 256B TombstoneRecord 线性内存地址
```

- **空闲 Worker 在 `Atomics.wait` 上的无丢唤醒协议**：
  1. Worker `w` 归还池时（持 `H1`）：读取当前 `seq = WORKER_CMD_SEQ[w]`（必为偶数 `2k`），设置 `WORKER_STATE[w] = Idle`，头插 `POOL_IDLE_HEAD`，释放 `H1`。
  2. Worker `w` 执行 `facade_futex_wait(&WORKER_CMD_SEQ[w], 2k, timeout_ms)`。
  3. 派发方（持 `H1`）：从 `POOL_IDLE_HEAD` 弹出 `w`，写 `WORKER_BOUND_SLOT = slot`、`WORKER_BOUND_GEN = gen`、`WORKER_STATE[w] = Reserved`，将 `WORKER_CMD_SEQ[w]` 原子置为 `2k + 1`（`SeqCst`），释放 `H1`，调用 `facade_futex_notify(&WORKER_CMD_SEQ[w])`。
  4. **不丢唤醒证明**：若派发发生在步骤 2 进入内核 futex 之前，`WORKER_CMD_SEQ[w]` 已变为 `2k + 1 != 2k`，`Atomics.wait` 立即返回 `"not-equal"`（`FutexWait::ValueChanged`）；若发生在进入之后，`Atomics.notify` 精确唤醒该单个 Worker（零惊群，因每个 Worker 等待各自独立的 `WORKER_CMD_SEQ[w]` 地址！）。任务完成后 Worker 将 `WORKER_CMD_SEQ[w]` 推进到 `2k + 2` 再进入下一轮 `Idle`，严格单调递增无 ABA（若 `2k + 2` 触及 `u32::MAX - 1` 则直接转 `Retiring` 换新 Worker）。

---

## 2. 与现有 `facade_slot` 协议的映射

### 2.1 现有协议要素逐项去留对照表

| 现有协议机制（代码锚点） | 处置 | 具体变更说明 |
|---|---|---|
| 单复合字 `W = gen << 3 \| state`、`GEN_BITS_DEFAULT = 29`（[codec.rs:108-128](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/codec.rs#L108-L128)） | **保持** | I1 单字原子、I2 期望钉代、I3 单调无 ABA 继续作为全协议基石；TS 镜像常量 tripwire 同步更新。 |
| `H1` 分配器叶锁 + 等待者计数握手（[arena.rs:451-473](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/arena.rs#L451-L473)） | **保持并扩权** | 仍为纯共享内存有限指令叶锁（不含堆分配/释放），同时保护请求槽空闲表与 `POOL_IDLE_HEAD` 双向链表，消除槽分配与 Worker 认领/缩容之间的锁序问题。 |
| `H2–H4` 槽分配、载荷写入、`REQ` 发布（[arena.rs:478-617](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/arena.rs#L478-L617)） | **修改（快慢分流）** | **热路径（池命中）**：`H4` 在 `H1` 内直接从 `POOL_IDLE_HEAD` 取 Worker `w`，一步写 `answer_a = w`、`SLOT_EXEC_W = (gen, InFlight)`、`SLOT_W = (gen, Ok)`，跳过 `REQ/ANSWERING` 等待；**慢路径（池空扩池）**：与现状完全一致，发布 `(gen, REQ)`。 |
| `H5` `facade_spawn_notify_v2` 消息（[roles.rs:178-182](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/roles.rs#L178-L182)） | **修改（退居慢路径）** | 热路径**零调用**；仅当池空需扩池或请求特大自定义栈时，才向 Control Worker 发送扩池消息 `facadeSpawnPoolMiss { slot, gen, name, stackBytes }`。删除 `facadeSpawn` v1 死兼容分支，且不再随每次 `spawn` 传 `recordAddr`。 |
| `A1–A3` 监督者应答 `REQ → ANSWERING → OK/FAIL`（[facade-supervisor.ts:66-125](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/facade-supervisor.ts#L66-L125)） | **保持（服务慢路径）** | 慢路径扩池时保持原样（含 10s ACK 超时取消窗关闭与 `RA` 账先增后 CAS 纪律）。Control Worker 在 `new Worker()` 前可先 `h1_try_lock` 尝试偷取刚归还的空闲 Worker 走 `A1–A3`。 |
| `W1–W2` 闭包执行与 `join` 结果发布（[roles.rs:395-465](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/roles.rs#L395-L465)） | **修改（加 TLS 生命周期与 Detach 分支）** | `W1` 前绑定当前任务 `PanicTarget` 与新 `ThreadId`/`name`；`W1` 返回后、**`W2` 发布 `Done` 前**执行当前任务的 `thread_local!` 析构链表，确保 `join()` 返回即观察到 TLS `Drop` 完成；随后解绑 `PanicTarget`、调用 `__wasm_init_tls(__tls_base)` 恢复空白 TLS；若 `W2` CAS 见 `JoinState::Detached` 则就地释放返回值并置 `Consumed`。 |
| `W3` 每次任务结束后 `__wbindgen_thread_destroy` + `facadeWorkerExit` + `self.close()`（[facade-child-bootstrap.ts:154-157](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/facade-child-bootstrap.ts#L154-L157)） | **重构（任务退 vs 物理退解耦）** | **删除「每跑完一个闭包就销毁 Worker」的一次性绑定**。任务结束在共享内存写 `SLOT_EXEC_W = (gen, Quiescent)` 完成门 (c)；仅当物理 Worker 进入 `Retiring`（缩容或实例关停）时，才退出循环回到 JS 执行 `__wbindgen_thread_destroy(0,0,0)` + `facadePoolWorkerExit` + `self.close()`。 |
| `JoinState` 单向状态机（[codec.rs:39-53](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/codec.rs#L39-L53)） | **扩展 1 个状态值** | 在既有 3-bit 编码空间内新增 `Detached = 6`（原仅用 `0..=5`，`GEN_BITS_DEFAULT = 29` 不变），支撑 `JoinHandle` 被 `drop`（`pthread_detach`）时的零泄漏回收。 |
| `TombstoneRecord` 分配与绑定（[roles.rs:65](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/roles.rs#L65)、[wasm_tombstone.rs:239](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wasm_tombstone.rs#L239)） | **修改（按物理 Worker 预分配）** | **删除 `SpawnJob` 内每次 `Box::leak` 256B 记录的做法**。改为每个物理 Worker 构造时分配唯一一条 256B `TombstoneRecord`（因 WASM `panic=abort`，一个物理 Worker 一生最多 panic 一次且死后绝不复用，记录保持到 Memory 废弃，完全满足 [ADR-0044:14](file:///data1/baiyifan/workplace/stock_market_game/docs/decisions/0044-wasm-panic-tombstone.md#L14)）；每次任务切换仅重绑 TLS `PanicTarget` 中的 `(join, dead_code, gen)`，任务结束 `unbind()`。 |
| `SpawnFailure` 分类（[roles.rs:80-91](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/facade_slot/roles.rs#L80-L91)） | **扩展** | 保留 `SlotPoolExhausted { retired_fail_unacked, retired_gen_exhausted }`、`AckTimeout`、`WorkerFailed { errcode }`；新增 `WorkerCapExceeded { limit, live }`（触及硬内存上限无法继续扩池）与 `InvalidStackSize { requested }`。 |

### 2.2 Worker 复用后「世代 + 退出 + Provable Exit」如何继续成立

一次性 Worker 时代把**「逻辑线程（闭包任务）结束」**与**「物理 OS/Web Worker 退出」**捆成了同一件事；Worker 池化后，将二者显式拆为**两层独立可证明契约**，不损失任何安全性：

1. **第一层：槽位换代复用证明（Task Quiescence，保护 `(slot, gen) → (slot, gen + 1)` 无旧写者）**
   - 原三门条件（[packages/libos/browser/facade-supervisor.ts:182-235](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/facade-supervisor.ts#L182-L235)）：`(a) slot == (gen, OK)` ∧ `(b) join == (gen, CONSUMED)` ∧ `(c) manifest 确认旧写者已消失`。
   - 池化后门 `(c)` 升级为共享内存原子字 `SLOT_EXEC_W == encode_exec(gen, ExecState::Quiescent)`：
     - 池化 Worker 在 `W1` 执行完闭包、运行 TLS 析构、重置 TLS、`unbind` tombstone、完成 `W2` 对 `join_word` 的最后一次原子写**之后**，不再持有任何指向 `slot` 或 `join_index` 的局部变量引用，此时以 `Ordering::SeqCst` 写入 `SLOT_EXEC_W = (gen, Quiescent)`，随后立刻复查 `join_word(slot)`（`SeqCst`）。
     - `join()`（或 `Drop` detach）消费端以 `Ordering::SeqCst` 将 `join_word` CAS 为 `(gen, Consumed)` 后，立刻复查 `SLOT_EXEC_W`（`SeqCst`）。
     - **Dekker 全序完备性证明**：两条路径均为「`SeqCst` store 后紧接 `SeqCst` load 另一变量」，在 `SeqCst` 全序下必有至少一方同时观察到 `join == (gen, Consumed)` 且 `SLOT_EXEC_W == (gen, Quiescent)`；该方获取 `H1` 锁二次核验三门并将 `SLOT_EXEC_W` 置为 `(gen, Recycled)` 后 `push_free(slot)`。无需经过 Control Worker `postMessage` 即可在共享内存内完成无竞态、无二次入表的确定性槽回收！
     - 若物理 Worker 在任务途中发生 panic 或 hard trap，它永远不会写 `Quiescent`；门 `(c)` 仅在 Control Worker 完成 `terminate()` 摘除后才闭合（而此时实例已进入 fail-stop，槽位不再复用）。

2. **第二层：实例关停与共享内存释放证明（Instance Physical Exit，保护 `WasmFinalRelease.growthStopped`）**
   - [packages/libos/browser/primary-supervisor.ts:195-214](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/primary-supervisor.ts#L195-L214) 要求：只有在证明所有子 Worker 已协作式停止一切 WASM 指令（包括不再可能执行 `memory.grow`）后，才能读取 `memory.buffer.byteLength` 发布 `WasmFinalRelease { kind: "released", growthStopped: true }`。
   - 池化后的关停全序：
     1. 上层业务先关停会话（`World` 发送 `Shutdown` 并 `join` 全部 `G + N` 线程，`close_wasm_reclaimer` 排空并 `join` 析构线程）→ 所有池化 Worker 退回 `Idle`。
     2. Control Worker 收到 `beginShutdown` 后：持/置 `POOL_SHUTDOWN = 1`（`SeqCst`），遍历 `[0..POOL_MAX_WORKERS)` 对所有 `WORKER_CMD_SEQ[w]` 调用 `Atomics.notify` 冲刷全部空闲睡眠 Worker。
     3. 每个池化 Worker 从 `facade_pool_worker_loop` 返回 JS，校验无活跃任务后调用最后一次 WASM 导出 `raw.__wbindgen_thread_destroy(0, 0, 0)`，向 Control Worker 发送 `facadePoolWorkerExit { workerId }`，置 `rustDone = true` 并调用 `self.close()`（复用既有 [packages/libos/browser/facade-child-shutdown.ts:57-70](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/facade-child-shutdown.ts#L57-L70) 全序）。
     4. Control Worker 核对**物理账本**：`activePoolWorkers.size === 0`（每一个曾构造过的物理 `workerId` 都收到了真实 `facadePoolWorkerExit` 回执）∧ `readAccounts(arena).active === 0`（无在途槽位），方才解析 `waitForChildrenExit()` 并产出 `growthStopped: true` 证明。

---

## 3. pthread 形态接口设计（`libos::thread`）

### 3.1 公开模块与完整 Rust 签名

在 `packages/libos/src/lib.rs` 新增公开模块 `pub mod thread;`（遵守 [packages/libos/tests/generic_library_quality.rs:41-50](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/tests/generic_library_quality.rs#L41-L50)，模块级 `//!` 文档同时写明通用职责与 Native / WASM 两端差异，不含内部阶段代号；既有 `thread_facade` 保留类型重导出与 `WorkerHandle` 薄封装，零破坏过渡）：

```rust
//! 跨平台 pthread 形态线程门面：统一暴露与 `std::thread` 同签名的线程创建、命名、
//! 栈配置、汇合（join）与分离（detach）接口。
//! - Native：直接编译期重导出或内联转发至 `std::thread`，零运行时间接开销。
//! - WASM：底层绑定共享内存预热 Worker 池与 Control Worker 按需扩池协议。

use std::any::Any;
use std::fmt;
use std::io;
use std::num::NonZeroUsize;
use std::time::Duration;

/// 线程亲和性提示（调度提示，非硬绑定语义；OS 级硬绑核仍由外部 taskset/cgroup 控制）。
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum AffinityHint {
    /// 不指定亲和偏好（默认：WASM 侧优先取 LIFO 栈顶热 Worker）。
    #[default]
    Any,
    /// 长驻阻塞角色提示（如 Group/Desk/Reclaimer）：通知池管理层该线程预期长期驻留。
    LongLived,
    /// 逻辑槽号提示：在支持亲和分组的底座上优先复用到固定物理槽，不支持时无副作用忽略。
    LogicalSlot(u32),
}

/// 与 `std::thread::Result<T>` 同构的线程汇合返回值。
/// - Native：原样返回任务 `panic_any` / `panic!` 的原始 `Box<dyn Any + Send>` 载荷；
/// - WASM（`-C panic=abort`）：无法跨实例重抛任意堆对象，失败时载荷为 `Box::new(JoinFailure)`，
///   调用方可通过 `err.downcast_ref::<JoinFailure>()` 或辅助函数 `classify_join_error(&err)` 提取结构化死因。
pub type Result<T> = std::result::Result<T, Box<dyn Any + Send + 'static>>;

/// 与 `std::thread::Builder` 保持同名同方法链，额外提供可选的 `affinity_hint`。
#[derive(Clone, Debug, Default)]
pub struct Builder {
    name: Option<String>,
    stack_size: Option<usize>,
    affinity: AffinityHint,
}

impl Builder {
    pub fn new() -> Self;
    pub fn name(self, name: String) -> Self;
    pub fn stack_size(self, size: usize) -> Self;
    pub fn affinity_hint(self, hint: AffinityHint) -> Self;

    /// 创建线程。失败时显式返回 `io::Error`（携带结构化 `SpawnError` source），绝不静默内联执行。
    pub fn spawn<F, T>(self, f: F) -> io::Result<JoinHandle<T>>
    where
        F: FnOnce() -> T + Send + 'static,
        T: Send + 'static;
}

/// 一行替换 `std::thread::spawn` 的顶层入口。
/// 与 `std::thread::spawn` 行为一致：`Builder::new().spawn(f)` 失败时显式 panic 并打印结构化原因；
/// 需要可恢复错误处理的生产路径（如 `World` 构造与 `server` 阻塞任务）应使用 `Builder::new().spawn(f)` 或 `try_spawn(f)`。
pub fn spawn<F, T>(f: F) -> JoinHandle<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static;

/// 显式返回 `io::Result` 的快捷入口（避免无名 spawn 仍需写 `Builder::new().spawn`）。
pub fn try_spawn<F, T>(f: F) -> io::Result<JoinHandle<T>>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static;

/// 与 `std::thread::JoinHandle<T>` 同构：消费一次 `join()` 取回 `T`，直接 `drop` 等价于 `pthread_detach`。
pub struct JoinHandle<T> { /* Native: std::thread::JoinHandle<T>; WASM: PooledJoinHandle<T> */ }

impl<T> JoinHandle<T> {
    pub fn thread(&self) -> &Thread;
    pub fn is_finished(&self) -> bool;
    pub fn join(self) -> Result<T>;
}

/// 辅助分类器：把 `JoinHandle::join` 的 `Err(Box<dyn Any + Send>)` 无损还原为 `JoinFailure`。
pub fn into_join_failure(err: Box<dyn Any + Send + 'static>) -> crate::thread_facade::JoinFailure;

// 其余与 std::thread 同签名能力：
pub fn available_parallelism() -> io::Result<NonZeroUsize>;
pub use std::thread::{current, park, park_timeout, panicking, sleep, yield_now, Thread, ThreadId};
```

> **关于 `std::thread::scope` 的诚实边界**：`std::thread::scope` 借用非 `'static` 栈引用。在 WASM（`-C panic=abort`）下，若子 Worker hard trap 而调用线程被宿主唤醒，必须在证明子 Worker 已物理 `terminate` 后才能释放父栈帧，否则子 Worker 残余指令可能悬垂读写父栈。当前引擎热路径已统一使用 `InlineScope` 或 `'static` 实体转移（[packages/engine/src/compute.rs:19](file:///data1/baiyifan/workplace/stock_market_game/packages/engine/src/compute.rs#L19)），因此**首版 `libos::thread` 明确不提供并发 `scope`**（若外部需要再单独按 `terminate` 栅栏设计，不在本批伪造半安全实现）。

### 3.2 上层代码如何「一行替换或零改动」接入，以及 Native 零开销保证

1. **上层接入方式**：
   - 原本写 `use std::thread;` 的模块只需一行替换为 `use libos::thread;`：
     - `thread::spawn(|| ...)`、`thread::Builder::new().name(...).stack_size(...).spawn(...)`、`handle.join()`、`handle.is_finished()`、`thread::available_parallelism()`、`thread::sleep(...)`、`thread::yield_now()` 全部原样编译通过。
   - 现有引擎运行时 `World`（[packages/engine/src/runtime/world.rs:1202](file:///data1/baiyifan/workplace/stock_market_game/packages/engine/src/runtime/world.rs#L1202)、[1279](file:///data1/baiyifan/workplace/stock_market_game/packages/engine/src/runtime/world.rs#L1279)）与 `deferred_drop`（[packages/libos/src/deferred_drop.rs:116](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/deferred_drop.rs#L116)）已在消费 `libos::thread_facade::WorkerHandle::spawn`——将 `WorkerHandle<T>` 内部直接指向新的池化 `libos::thread::Builder`，**`packages/engine` 一行代码都不用改**即可自动获得预热池与按需扩池能力！
2. **Native 端直通零开销**：
   - 在 `#[cfg(not(target_family = "wasm"))]` 下：
     - `JoinHandle<T>` 为 `#[repr(transparent)] pub struct JoinHandle<T>(std::thread::JoinHandle<T>);`（或若无需附加方法则直接 `pub use std::thread::JoinHandle;`）；
     - `Builder::spawn` 在校验 `stack_size != Some(0)` 后直接内联调用 `std::thread::Builder`（`AffinityHint` 在 Native 默认透传忽略，不调非可移植 `sched_setaffinity`，由外部 `taskset`/`cgroup` 统一控核，遵守 [ADR-0043:97-98](file:///data1/baiyifan/workplace/stock_market_game/docs/decisions/0043-std-thread-ownership-runtime.md#L97-L98)）。
     - 编译后经 `#[inline]` 单态化与直接调 `std::thread` 生成相同机器码，受既有 [scripts/performance/libos-boundary-cost.mjs](file:///data1/baiyifan/workplace/stock_market_game/scripts/performance/libos-boundary-cost.mjs) `≤ 5%` 封装税门禁约束。

### 3.3 结构化错误上报（严禁静默 fallback）

`Builder::spawn` 返回 `io::Result<JoinHandle<T>>`，其 `io::Error` 的 `source()` 植入强类型 `SpawnError`（`error.get_ref().and_then(|e| e.downcast_ref::<SpawnError>())`），杜绝靠解析字符串判断错误原因：

| `SpawnError` 变体 | `io::ErrorKind` | 触发条件 | 宿主 / UI 呈现行为 |
|---|---|---|---|
| `Uninitialized` | `Unsupported` | 宿主未调用 `facade_slot_init` 预初始化共享池即调用 `spawn` | 立即显式报错，绝不退回单线程串行执行 |
| `InvalidStackSize { requested, max_allowed }` | `InvalidInput` | `stack_size == 0`（Native 同步校验一致）或对齐 64KiB 后超过线性内存栈上限 | 立即返回 `Err`，附请求字节与上限字节 |
| `SlotPoolExhausted { active, retired_fail_unacked, retired_gen_exhausted, capacity }` | `Other` | 槽位表 `capacity` 耗尽（含 RA/RB 两笔退休账） | 返回 `Err` 并携带完整四账，供上层构造清理并转 `HostFailure` |
| `WorkerCapExceeded { live_workers, max_workers }` | `WouldBlock` | 活跃阻塞 Worker 数已触及共享内存地址空间硬上限 `POOL_MAX_WORKERS` | 返回 `Err` + Control Worker 上报 `onSpawnFailure` |
| `AckTimeout { slot, gen, timeout_ms }` | `TimedOut` | 慢路径扩池等待 Control Worker 握手满 10s 且 CAS 取消成功 | 自回收槽位并释放闭包，显式返回超时 |
| `WorkerConstructFailed { errcode, phase }` | `Other` | 慢路径 `new Worker()` 抛异常、脚本加载 404 或 `initSync` OOM（如线性内存满） | 自回收槽位，Control Worker 同步向 UI 投递含 `cause` 栈的 `HostFailure` |

---

## 4. 线程数超池时的调度策略分析

### 4.1 三种策略对比：A) 按需扩池 vs B) 池内排队 vs C) 立即失败

| 维度 | 策略 A：预热基数 + 按需扩池（**推荐**） | 策略 B：固定池宽 + 任务入队等待空闲 Worker | 策略 C：固定池宽 + 超池立即返回 `EAGAIN`/`Err` |
|---|---|---|---|
| **通用 pthread / `std::thread` 语义兼容性** | **完全兼容**：任意含 `Mutex`、`Condvar`、`mpsc::recv`、Barrier 或父等子的线程拓扑均保持进展性（Liveness） | **不兼容通用阻塞代码（存在死锁）**：见下证明 | **破坏上层假设**：`N > B - 2` 的合法游戏局直接启动失败（同 Emscripten `strict=2`，[codex-report-emscripten-spike-20261123.md:54](file:///data1/baiyifan/workplace/stock_market_game/.worktree/endtoend-smoke-20261122/agents/libos-endtoend-collector-20261122/codex-report-emscripten-spike-20261123.md#L54)） |
| **死锁 / 饥饿风险** | 无池满死锁；OS 抢占调度保证时间片公平 | **必死锁场景**：① 池内 `B` 个长驻线程都在 `rx.recv()` 等第 `B+1` 个线程发消息；② 池内 `B` 个外层线程全部同步 `spawn` 子线程并阻塞在 `join()` 上 | 无死锁，但直接拒绝服务 |
| **何时可证明安全** | 在 `live_workers <= POOL_MAX_WORKERS`（线性内存栈容量内）恒安全 | **充要条件（Coffman 死锁破除）**：仅当能静态证明排队的任务闭包满足**有限步无条件终止且不等待任何尚未拿到 Worker 的后续任务**（即纯计算 DAG / run-to-completion 短作业，无跨任务循环等待）时才安全 | 仅当产品硬限制总持久线程数 `G + N + 1 <= B`（16 核机器最多只许玩 14 只股票）时可用，违背产品目标 |
| **短任务性能** | `<= B` 并发时命中预热池零创建开销；突发超 `B` 时扩池并在 5s 静置后自动回收 | 无需扩池，但只能做 Rayon 式数据并行 | 超限即崩 |

### 4.2 明确推荐：**策略 A（预热基数 = `hardwareConcurrency`，超池按需扩池，静置超时缩回基数）**

**推荐理由**：
1. **语义硬约束决定不能选 B 或 C**：在 WASM + 共享内存模型中，没有用户态栈切换（stackful coroutine）指令；一旦闭包进入 `std::sync::mpsc::Receiver::recv()` 或 `Condvar::wait()`，底层 `memory.atomic.wait32` 会挂起整个 Web Worker 宿主线程。本项目的 `Group`（[group.rs:6115](file:///data1/baiyifan/workplace/stock_market_game/packages/engine/src/runtime/group.rs#L6115)）、`Desk`（[desk.rs:3667](file:///data1/baiyifan/workplace/stock_market_game/packages/engine/src/runtime/desk.rs#L3667)）与 `Reclaimer`（[deferred_drop.rs:119](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/deferred_drop.rs#L119)）全部是跨 tick 持久存活的 `loop { recv }` 线程，且用户已拍板「一股一持久线程」「不许池宽封顶」（[ADR-0043:50-54, 102](file:///data1/baiyifan/workplace/stock_market_game/docs/decisions/0043-std-thread-ownership-runtime.md#L50-L54)）。在 `B = 16` 下选 B 会在创建到第 15 只股票的 Desk 后把第 16~50 只股票挂在等待队列里，随后协调者首拍 `converge_round` 等不到第 16~50 个 `DeskReport` 直接超时死锁；选 C 则第 15 只股票起直接报错无法开局。
2. **实测成本完全可控**：16 核 Chromium 实测 64 个共享内存 Worker 创建仅 `147.88 ms`、全体唤醒 `2.81 ms`、进程树总 RSS `1120.3 MiB`；128 个创建 `330.88 ms`、全体唤醒 `8.78 ms`、进程树总 RSS `1286.3 MiB`（[codex-report-worker-count-20261123.md:58-60](file:///data1/baiyifan/workplace/stock_market_game/.worktree/endtoend-smoke-20261122/agents/libos-endtoend-collector-20261122/codex-report-worker-count-20261123.md#L58-L60)）。一次性扩池成本被数千拍长驻运行完全摊薄。

### 4.3 `G + N + 1` 在 `N = 50` 与 `N = 100` 时的具体运行行为（以 16 逻辑核机器 `B = 16`、`G = 1` 为例）

| 指标 / 阶段 | `N = 50`（1 Group + 50 Desk + 1 Reclaimer = **52** 池线程） | `N = 100`（1 Group + 100 Desk + 1 Reclaimer = **102** 池线程） |
|---|---|---|
| **1. 实例初始化预热** | Control Worker 并发预创建 **16** 个池化 Worker（约 `50 ms`），全部进入 `Idle` | 同左，并发预创建 **16** 个池化 Worker（约 `50 ms`） |
| **2. 启动 `Reclaimer` + `World::spawn`** | 前 **16** 次 `spawn`（`Reclaimer` + `rt-group-0` + `rt-desk-0..13`）走**热路径**，在微秒内直接认领 16 个预热 Worker；第 **17..52** 次（`rt-desk-14..49`，共 **36** 个）走**慢路径**，经 `controlPort` 由 Control Worker 按需新建 36 个 Worker（预计累计约 `80–120 ms`）。注：若优化 `World` 构造或新增批量预热提示，可并发构造进一步压低启动时延 | 前 **16** 次走**热路径**；第 **17..102** 次（`rt-desk-14..99`，共 **86** 个）走**慢路径**扩池（串行逐个 `spawn` 时受单次握手延迟影响可能达数百毫秒；**优化建议见 §7 R4**：池水位不足时 Control Worker 按批次预扩 `min(8, max)` 个，把 86 次串行握手折成约 11 批并发初始化！） |
| **3. 浏览器总 Worker 数** | `52`（池）+ `5`（Control / Primary / Ingress / Publisher / Checkpoint）= **57** 个 | `102`（池）+ `5` = **107** 个 |
| **4. 稳态 WASM 线性内存栈占用** | 默认 `2 MiB` 栈：`52 × 2 MiB = 104 MiB`（若池默认栈调为 `512 KiB` 则仅 `26 MiB`） | 默认 `2 MiB` 栈：`102 × 2 MiB = 204 MiB`（`512 KiB` 栈仅 `51 MiB`） |
| **5. 稳态两阶段 Tick 调度** | Phase 1：`rt-group-0` 占 1 核做 NPC 决策并分段 flush `Ops`，被投递订单的 Desk 由 `Atomics.notify` 按需唤醒在其余 15 核上流水线并行撮合（未收单 Desk 继续 `Atomics.wait` 占 0% CPU）；Phase 2：收齐 `1 + 50` 份报告后在 `Primary` 上单点安装 | 同左，OS 内核在其余 15 个逻辑核上时间片轮转调度被唤醒的活跃 Desk 线程；空闲 Desk 阻塞在 futex 上不占核 |
| **6. 原地读档重叠期峰值（`prepareRestore`）** | 候选 `World` 再起 `51` 个线程 → 峰值 **103** 个池 Worker（栈 `206 MiB`）；`commit` 销毁旧局 5 秒后自动缩回 **52** 个 | 候选 `World` 再起 `101` 个线程 → 峰值 **203** 个池 Worker（栈 `406 MiB`）；`commit` 销毁旧局 5 秒后自动缩回 **102** 个 |

---

## 5. 阻塞原语在 Worker 与主线程上的行为边界

### 5.1 原语级跨上下文行为矩阵（基于锁定 `nightly-2026-09-05` `std` 源码核实）

| 原语 / API | 底层 WASM 指令 / 导入（源码锚点） | 在 Primary / Pooled Worker 内 | 在 Control Worker 内 | 在浏览器 UI 主线程（Window） |
|---|---|---|---|---|
| `std::sync::Mutex::lock` / `RwLock` | 无争用走原子 CAS；争用走 `memory_atomic_wait32(..., -1)`（[wasm-shared-memory-correction-20261121.md:25-27](file:///data1/baiyifan/workplace/stock_market_game/agents/libos-generic-refactor-20261118/wasm-shared-memory-correction-20261121.md#L25-L27)） | **完全安全**：无争用纳秒级返回；争用挂起当前 Worker OS 线程 | 严禁运行 WASM 锁（只跑非阻塞 TS） | **严禁调用**：一旦争用触发 `Atomics.wait` 抛 `TypeError: Atomics.wait cannot be called in this context` |
| `std::sync::Condvar::wait` & **`wait_timeout`** | `futex_wait` 传相对纳秒 `Duration` 给 `memory_atomic_wait32`（[std/src/sys/sync/condvar/futex.rs:36-55](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/sync/condvar/futex.rs#L36-L55)、[condvar.rs:323-334](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sync/poison/condvar.rs#L323-L334)） | **完全安全**：不调 `std::time::Instant::now()`，直接可用！（注：`wait_timeout_while` 调 `Instant::now()` 会 panic，禁用） | 禁止 | **严禁调用** |
| `std::sync::mpsc::Receiver::recv` / `SyncSender::send` | 基于 `Parker` → `memory_atomic_wait32`（[std/src/sync/mpmc/mod.rs:1022-1029](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sync/mpmc/mod.rs#L1022-L1029)） | **完全安全**：阻塞期间独占当前池 Worker | 禁止 | **严禁调用** |
| **`std::sync::mpsc::Receiver::recv_timeout`（高危陷阱！）** | **先调 `std::time::Instant::now()`**（[std/src/sync/mpmc/mod.rs:1090-1095](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sync/mpmc/mod.rs#L1090-L1095)），而 `wasm32-unknown-unknown` 上 `Instant::now()` 直接 `panic!("time not implemented on this platform")`（[std/src/sys/time/unsupported.rs:11](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/time/unsupported.rs#L11)） | **裸调必 Panic！** 限时收件必须统一走 `libos::wait::recv_deadline`（使用 `libos::clock::Instant`），或在受控 `std` 补丁中将 `sys::time::Instant` 桥接到 `host_clock_now`（见 §7 R5） | 禁止 | 禁止 |
| `std::thread::park` / `park_timeout` / `sleep` | `futex_wait` / 栈局部变量 `memory_atomic_wait32`（[thread_parking/futex.rs:47-85](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/sync/thread_parking/futex.rs#L47-L85)、[sys/thread/wasm.rs:4-23](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/thread/wasm.rs#L4-L23)） | **完全安全** | 禁止 | **严禁调用** |
| `Atomics.notify` / `Atomics.load/store/compareExchange` | 共享内存非阻塞原子指令 | 安全 | **完全安全**（`PrimarySupervisor` 唯一允许的共享内存操作） | **完全安全**（如 `markSharedControl`，[engine-control-client.ts:2](file:///data1/baiyifan/workplace/stock_market_game/apps/web/src/host/engine-control-client.ts#L2)） |
| `Atomics.waitAsync` | 异步返回 `{ async, value: Promise }` | 可用（无需） | **安全可用**（已用于 `watchWasmDeath`，[primary-supervisor.ts:434](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/primary-supervisor.ts#L434)） | 安全可用 |

### 5.2 如何从架构与代码两层彻底避免主线程（及 Control Worker）阻塞

1. **物理隔离防线（Zero WASM on Main Thread & Control Worker）**：
   - **UI 主线程**不加载、不实例化任何 `web_wasm_bg.wasm`，甚至不持有 `WebAssembly.Memory` 引用（仅持有通向 Control Worker 和 Engine/Ingress/Publisher Worker 的 `MessagePort`，见 [apps/web/src/host/engine-control-client.ts:76-106](file:///data1/baiyifan/workplace/stock_market_game/apps/web/src/host/engine-control-client.ts#L76-L106)）。因此在类型与能力边界上，UI 主线程**不可能**触发任何 WASM `Mutex`/`Condvar`/`Atomics.wait`。
   - **Control Worker** 只持有 `WebAssembly.Module` 与 `WebAssembly.Memory` 用于向子 Worker 转发和构建 `Int32Array` 监督视图，**自身不调用 `initSync` 实例化 WASM**，只使用 `Atomics.load/store/compareExchange/notify`、`Atomics.waitAsync` 和 `h1_try_lock`（抢锁失败立即登记 `pendingRecovery` 延后重试，绝不等待，见 [packages/libos/browser/facade-supervisor.ts:198-201](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/facade-supervisor.ts#L198-L201)）。
2. **运行时硬守卫（Binding Guard）**：
   - `facade_futex_wait` 保留 `if (!isWorker()) fail("主线程不可 Atomics.wait；仅允许真实 DedicatedWorker")` 强校验（[packages/libos/browser/facade-thread-binding.ts:48-53, 149](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/facade-thread-binding.ts#L48-L53)）。
3. **Primary Worker 事件循环活性边界**：
   - `Primary`（Engine Worker）本身是 Dedicated Worker，允许调用 `Atomics.wait`（如 `World` 单拍 `converge_round` 同步等待和 `spawn` 慢路径等待 Control Worker ACK）。因 `Control Worker` 独立在另一线程，即使 `Primary` 阻塞在 `Atomics.wait` 上，也不会阻碍 `Control Worker` 处理扩池、死亡监控或关停定时器。

---

## 6. 测试与验证设计（遵守 10s 普通单测硬上限与多核纪律）

### 6.1 两端同源契约测试架构

沿用仓库成熟的「纯 Rust 同源契约函数 + 双端薄运行器」范式（参考 [packages/libos/src/wait.rs:55-99](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wait.rs#L55-L99) 与 [agents/libos-server-decouple-20261122/plan.md:215-236](file:///data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/plan.md#L215-L236)）：
- 在 `packages/libos/src/thread/verification.rs`（`#[cfg(any(test, feature = "verification-harness"))]`）编写平台无关契约函数 `pub fn verify_pthread_pool_contract() -> ContractReport`。
- **Native 运行**：`packages/libos/tests/thread_pool_contract.rs` 直接调用该函数，单命令受 `scripts/run-with-deadline.mjs 10000` 门禁约束。
- **WASM 真实浏览器运行**：`apps/web-wasm` 在 `verification-harness` feature 下导出薄入口 `verification_libos_thread_pool_contract(case_id: u32)`，由 Playwright Headless Chromium 在隔离共享内存页面并发分片执行；同时保留 Node 端 `apps/web/src/host/facade-pool-supervisor.test.ts` 用模拟 Worker 对 `PrimarySupervisor` 交错缝（`SEAM-*`）做毫秒级确定性状态机穷举。
- **无跳过门禁**：两端产出的结构化 `ContractFact` 序列经判定脚本比对分类与完成边界，任一端未跑或 `skip` 直接判红。

### 6.2 核心边界与故障用例清单（每项单 case 耗时目标 `< 2s`，硬上限 `≤ 10s`）

| 编号 | 类别 | 用例名称与构造方式（小规模确定性 Fixture） | 核心断言（Native & WASM 一致性 + 池专属不变量） |
|---|---|---|---|
| **T-Pool-01** | 预热与零增长复用 | `baseline = 4` 池预热后，串行执行 `200` 次 `libos::thread::spawn` + `join` | 物理 Worker 构造计数恒为 `4 → 4`（零新增 `new Worker`、零 `facadeSpawn` 消息）；总耗时 `< 1s`；每次返回值所有权指针（`Arc::ptr_eq`）原样移交 |
| **T-Pool-02** | **TLS 隔离与析构（关键红测）** | `baseline = 2` 池连续跑 `20` 次任务，每个任务向 `thread_local!` 存入 `OnExitDrop(Arc<AtomicU32>)` 并读取 `thread::current().id()` 与 `thread::current().name()` | ① 每次 `handle.join()` 返回瞬间，`OnExitDrop` 计数必已递增 1（对齐 [worker_handle_contract.rs:30-66](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/tests/worker_handle_contract.rs#L30-L66)）；② 下一复用任务读到的 `thread_local!` 初值必为 `None`（未串味、未报 `Destroyed` panic）；③ 20 个 `ThreadId` 两两互异；④ `wasm_tombstone` 重复绑定零 panic |
| **T-Pool-03** | **池耗尽按需扩池 + 自动缩容** | `baseline = 2`，使用 `Barrier(6)`（或 `Mutex + Condvar`）同时阻塞挂起 `6` 个子线程；全部释放 `join` 后注入短缩容超时（测试参数 `idle_trim_ms = 100`） | 6 个阻塞线程同时存活并全部通过屏障（证明超池不死锁）；物理 Worker 峰值 `= 6`；静置 `150ms` 后空闲 Worker 自动缩回 `baseline = 2`，且 `4` 个退役 Worker 均收到真实 `facadePoolWorkerExit`，WASM 栈内存可被后续分配重用 |
| **T-Pool-04** | **深度嵌套同步 `spawn + join`** | `baseline = 2`，并发启动 2 个外层线程占满预热池，每个外层线程内部再同步 `spawn` 第 2 层子线程并阻塞 `join`，第 2 层再同步 `spawn` 第 3 层并 `join`（共 6 个并发活跃栈帧） | 外层与中层阻塞不挡 Control Worker 扩池；三层结果逐级返回无死锁；UI 主线程零消息中转 |
| **T-Pool-05** | **Worker 崩溃（Rust `panic!` + WASM `unreachable` hard trap）** | 在 `verification-harness` 独立实例中：Case A 子线程触发 `panic!("boom")`；Case B 子线程触发 `core::arch::wasm32::unreachable()` | ① `handle.join()` 绝不永久挂死，立即返回 `Err`，`into_join_failure` 精确分类为 `WorkerDied(Panic)` / `WorkerDied(HardTrap)`（Native 为 `NativePanic`）；② 故障 Worker 状态置 `Faulted`，**绝不回收到 `POOL_IDLE_HEAD`**；③ Case A 的物理 Worker 独占 `TombstoneRecord` 准确读出 `"boom"`，实例进入 fail-stop |
| **T-Pool-06** | **`JoinHandle` 竞态与 Detach（`Drop` 不 `join`）** | 交错覆盖 4 种时序：① 先 `W2 Done` 后 `join`；② 先进入 `join` 阻塞后 `W2 Done`；③ 任务运行中直接 `drop(handle)`（`Waiting → Detached`）；④ 任务已 `Done` 后 `drop(handle)`（`Done → Consumed`） | 返回值 `DropCounter` 在所有 4 种交错下**恰好析构 1 次**（零内存泄漏、零双重释放）；槽位全部回收到 `FREE_HEAD`，`readAccounts(arena)` 四账恒等式严格成立 |
| **T-Pool-07** | **世代复用、迟到信号与 `gen` 耗尽退休** | 设缩减位宽 `gen_bits = 4`（每槽 16 代即满）、`capacity = 2`，高速循环复用跑满 `32` 次并穿插迟到 `D5 writeDead(old_gen)` 与 `WORKER_CMD_SEQ` 奇偶世代校验 | ① 第 16 次复用后槽 0 准确转 `SlotState::Retired`（`RB = 1`）并切槽 1；② 跑满 32 次后第 33 次显式返回 `SlotPoolExhausted { ra: 0, rb: 2 }`；③ 迟到旧代 `D5` 返回 `LostToStaleGeneration` 零落槽、零崩溃 |
| **T-Pool-08** | **栈大小校验与硬上限拒绝** | ① `Builder::new().stack_size(0)`；② `stack_size(4 * 1024 * 1024)` 特大栈执行深递归后退出；③ `POOL_MAX_WORKERS = 4` 时同时阻塞第 5 个 `spawn` | ① 两端一致返回 `InvalidInput`；② 4 MiB 栈任务成功运行且退出后立即销毁该特大栈 Worker；③ 第 5 个阻塞 `spawn` 立即返回 `WorkerCapExceeded` 结构化错误，不挂死 |

---

## 7. 风险与卡点清单（含最快证伪小实验）

| 排名 | 风险 / 卡点 | 触发机制与代码依据 | 最快证伪小实验（均受进程外 deadline 监督） |
|---|---|---|---|
| **R1** | **Worker 复用导致 `thread_local!` 串味、`Destroyed` panic、`ThreadId` 重复及 `wasm_tombstone` 二次绑定崩溃** | `std` 的 `wasm32` `guard::enable()` 为空（[std/src/sys/thread_local/mod.rs:115](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/thread_local/mod.rs#L115)），`Storage::destroy` 将状态永久置为 `Destroyed`（[lazy.rs:77](file:///home/baiyifan/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src/sys/thread_local/native/lazy.rs#L77)），`wasm_tombstone::bind` 禁止二次绑定（[wasm_tombstone.rs:241](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wasm_tombstone.rs#L241)） | **实验 E1（≤10s 浏览器探针）**：在受控 `std` 补丁 [scripts/wasm-panic/patch-std.mjs](file:///data1/baiyifan/workplace/stock_market_game/scripts/wasm-panic/patch-std.mjs) 中导出 8 行 `wasm_tls_task_cleanup()`（调 `destructors::run()` + `rt::thread_cleanup()`），任务末尾依次调 `wasm_tls_task_cleanup()` → `__wasm_init_tls(__tls_base)`；单 Worker 跑 100 次含 `RefCell<String>` TLS 的闭包，验证析构次数 `== 100` 且零 panic |
| **R2** | **`2 MiB` 默认 WASM 栈使 `N=100` 原地读档重叠期（203 Worker）吃掉 `406 MiB` 线性内存，触碰 `512 MiB` 重载阈值 / `1 GiB` 上限** | 反汇编实证 `web_wasm_bg.wasm` `global[3] = 2097152`（2 MiB）；宿主预算见 [docs/architecture.md:42](file:///data1/baiyifan/workplace/stock_market_game/docs/architecture.md#L42)；读档重叠见 [wasm-session-slot.ts:117](file:///data1/baiyifan/workplace/stock_market_game/apps/web/src/host/wasm-session-slot.ts#L117) | **实验 E2（≤30s）**：测量 `Group` 与 `Desk` 单拍最大真实栈深（在 trampoline 入口将栈底涂哨兵字节 `0xAA`，跑完完整交易日含集合竞价与日结后扫描高水位）。若真实栈深 `< 128 KiB`，将池默认 `thread_stack_size` 设为 `512 KiB`（`initSync` 原生支持 64KiB 倍数，[web_wasm.js:2345](file:///data1/baiyifan/workplace/stock_market_game/apps/web/wasm-pkg/web_wasm.js#L2345)），203 Worker 栈立降 `4×` 至 **`101.5 MiB`**！ |
| **R3** | **16 核跑 `N=50/100` 时 WASM `worker_recv` 的 `500µs` 自旋与 `50ms` 细粒度轮询造成严重核争用** | [packages/libos/src/wait/wasm.rs:174-178](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wait/wasm.rs#L174-L178) 让所有 `Desk` 都在每拍空转 `500µs`，而 Native 的 `worker_recv` 为零自旋直进 `rx.recv()`（[wait/native.rs:32-37](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/src/wait/native.rs#L32-L37)） | **实验 E3（≤60s 16 核绑核 A/B）**：对比 `N=50, 100` 下 `worker_recv` 传 `Duration::ZERO`（对齐 Native，仅 `worker_recv_spin` 自旋）vs 现行 `settings.spin()` 的单拍 `tickNs` p50/p95 与进程树 CPU 时间 |
| **R4** | **`N=100` 开局时第 17~102 个线程串行慢路径扩池耗时偏高（86 次逐个 `new Worker` + `initSync` 串行握手）** | `World::spawn` 循环逐个同步等待 `request_spawn` 返回句柄后才建下一个 Desk（[world.rs:1235-1314](file:///data1/baiyifan/workplace/stock_market_game/packages/engine/src/runtime/world.rs#L1235-L1314)）；单次冷 Worker 创建 p50 约 `25–32ms`，86 次纯串行可达 `~1.5–2.5s` | **实验 E4（≤30s）**：在 Control Worker 慢路径实装**批量预扩（Batch Prefetch）**——每当收到池空 `facadeSpawn` 时，Control Worker 一次并发拉起 `batch = min(8, maxWorkers - live)` 个新 Worker（首个直绑当前 `slot`，其余 7 个直入 `POOL_IDLE_HEAD`），使后续 7 次 `World::spawn` 直接命中热路径！实测 `N=100` `World::spawn` 总墙钟是否压入 `< 350 ms` |
| **R5** | **上层代码若直接调 `mpsc::Receiver::recv_timeout` 或 `std::time::Instant::now()` 会在 WASM 立即 Panic** | `mpmc/mod.rs:1091` 内部调 `std::time::Instant::now()`，而 `wasm32-unknown-unknown` 为 `unsupported.rs:11` 直接 panic | **实验 E5（≤10s 编译与单测核查）**：用静态守卫扫描 `engine`/`server` 是否存在裸 `recv_timeout` / `wait_timeout_while`；或评估在既有 `scripts/wasm-panic/patch-std.mjs` 受控 `std` 中用 10 行代码把 `sys::time::Instant::now()` 对接到 `env::host_clock_now`（需同步核对 `check-web-release-wasm.mjs` 时间导入白名单） |
| **R6** | **Firefox / WebKit 对未显式强引用的共享内存 Worker 的 GC 回收 bug** | 本次实读的 `wasm-bindgen-rayon 1.2.1` 源码注释登记了 Firefox Bug 1702191（共享内存 Worker 若不被宿主 JS 数组强引用会被 GC 提前回收） | **实验 E6（代码审查即证伪）**：本仓库 `PrimarySupervisor` 的 `const resources = new Map<Worker, Resource>()`（[primary-supervisor.ts:95](file:///data1/baiyifan/workplace/stock_market_game/packages/libos/browser/primary-supervisor.ts#L95)）已对全部存活 `Worker` 实例保持强引用直至 `cleanup()`；池化实现继续沿用该 `Map` 强持即可免疫 |

---

## 8. 替代方案对照与选型结论

> **诚实声明（严格基于本次实际读到的内容）**：
> - 本机 `~/.cargo/registry/cache/` 中存在并由我逐文件完整读取了 **`wasm-bindgen-rayon 1.2.1`**（`.crate` 归档内全部 12 个文件）与 **`wasm-bindgen 0.2.93`**，以及 `.worktree/endtoend-smoke-20261122` 内的 **Emscripten 7.0.1 实测报告与日志**。
> - 本机离线缓存与工作区中**不存在** `wasm_thread 0.3.3`、`wasm-bindgen-spawn 0.0.7`、`wasm_safe_thread 0.1.1`、`wasm-mt` 的源码包；按简报纪律，我**不凭记忆编造它们内部的具体文件名或函数签名**，其内部文件结构统一标为“**源码未在本地实读 / 未确认**”，仅依据简报给定事实与公开架构机制做边界对照。

### 8.1 方案横向对比表

| 方案 | 具体复用/改写内容与许可证（基于实读证据） | 核心优势 | 致命短板 / 与项目目标冲突点 | 结论 |
|---|---|---|---|---|
| **方案 1：基于现有 `libos::facade_slot` + `PrimarySupervisor` 自研演进（推荐）** | 改写本仓自有 MIT 代码：`packages/libos/src/{thread.rs(新), thread_facade.rs, wasm_tombstone.rs}`、`packages/libos/src/facade_slot/{arena,codec,roles,platform}.rs`、`packages/libos/browser/{primary-supervisor,facade-supervisor,facade-child-bootstrap,facade-thread-binding,facade-slot-protocol}.ts` 及受控补丁 `scripts/wasm-panic/patch-std.mjs`。**零外部许可证风险**（全仓 MIT，见 [docs/open-questions.md:34](file:///data1/baiyifan/workplace/stock_market_game/docs/open-questions.md#L34)） | ① 100% 契合既有 Control Worker 非主线程拓扑、单复合字 `W` 无 ABA 协议、受控 `std` 早期 panic tombstone、`WasmFinalRelease` 可证明释放门；② 热路径纯共享内存零 `postMessage`，慢路径无死锁按需扩池 + 超时缩容；③ 完全遵守 `wasm-bindgen =0.2.93` 锁版与 Vite 打包契约 | 需要自行补齐池化后的 TLS 析构/重置（约 15 行）与 `PoolWorkerTable` 状态机（约 300 行 Rust + 200 行 TS） | **明确推荐** |
| **方案 2A：采用或复制改写 `wasm-bindgen-rayon 1.2.1`** | **实读包内全部源码**：仅含 `src/lib.rs`（146 行，`wbg_rayon_PoolBuilder` + `crossbeam_channel::bounded` + `rayon::ThreadPoolBuilder`）、`src/workerHelpers.js`（65 行）、`src/workerHelpers.worker.js`（27 行）、`src/workerHelpers.no-bundler.js`（88 行）。许可证为 **`Apache-2.0`**（含 `Copyright 2022 Google Inc.` 声明头与 `LICENSE` 全文；与本项目 MIT 兼容，但复制其 JS/Rust 片段须保留 Apache-2.0 `LICENSE` 与 Google 版权声明及修改说明） | JS 侧 `Promise.all` 并发预热 Worker 的十几行模式直观，且记录了 Firefox Worker GC 强引用注意事项 | ① `src/lib.rs` 硬绑定 `rayon 1.8.1`（`web_spin_lock`）与 `crossbeam-channel`，而本项目已在 [ADR-0043:18-37, 103-109](file:///data1/baiyifan/workplace/stock_market_game/docs/decisions/0043-std-thread-ownership-runtime.md#L18-L37) 因宽度税正式退役 Rayon；② 池大小在 `startWorkers` 时写死，**不支持按需扩池**（阻塞线程 > 池宽即死锁），也无 pthread `JoinHandle`、TLS 重置、tombstone 或 `growthStopped` 释放证明；实质可借鉴代码不足 20 行，而本仓 `primary-supervisor.ts` 已有更严谨的握手与错误分类 | **不采用**（无可值得复制的模块，无需引入 Apache-2.0 声明负担） |
| **方案 2B：采用或改写 `wasm_thread 0.3.3` / `wasm-bindgen-spawn 0.0.7` / `wasm_safe_thread 0.1.1`** | 具体包内模块路径与许可证细则：**源码未在本地实读（未确认）**。据简报已核事实（[agy-carbon-design-brief-20261123.md:16](file:///data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/agy-carbon-design-brief-20261123.md#L16)）：`wasm_thread 0.3.3` 无池、每次 `spawn` 经主线程中转且 2024-10 后停更；`wasm-bindgen-spawn 0.0.7` 绑实验性接口；`wasm_safe_thread 0.1.1` 极早期 | 面向 `std::thread` 形态封装 | ① `wasm_thread` 无预热池且依赖主线程中转（主线程忙或同步等待时易卡死）；② 全部缺失本仓必需的 `wasm_tombstone` 早期死亡通知、四账恒等式、`WasmFinalRelease` 可证明内存回收及 Vite `?worker&url` 静态资产入口（[engine-control-worker.ts:5-8](file:///data1/baiyifan/workplace/stock_market_game/apps/web/src/host/engine-control-worker.ts#L5-L8)） | **不采用** |
| **方案 3：切换编译目标至 `wasm32-unknown-emscripten`（Emscripten 7.0.1 pthread）** | 实测报告已覆盖（[codex-report-emscripten-spike-20261123.md:5-14, 165-167](file:///data1/baiyifan/workplace/stock_market_game/.worktree/endtoend-smoke-20261122/agents/libos-endtoend-collector-20261122/codex-report-emscripten-spike-20261123.md#L5-L14)） | `std::thread` / `Mutex` / `Condvar` / `mpsc` 开箱即用；`PROXY_TO_PTHREAD=1` 下预热池 1000 次 `spawn+join` `54.88 ms` 且超池可自动扩池 | **与现有 Web 宿主契约硬冲突**：`wasm-bindgen 0.2.93` 在 Emscripten 目标运行 `JsValue::from_str` 直接 panic 且 CLI 报 `exceptions proposal not enabled` 拒绝处理；产物变为缺业务导出的 side module，需推翻重写整个 `apps/web-wasm`（1872 行）与 `apps/web/src/host/*` 的序列化桥接、生命周期证明及构建流水线 | **不采用**（仅作性能标杆对照：证明「预热池 + 代理线程扩池」在 Chromium 上的延迟基准为 `~24–55 µs/次`） |

### 8.2 最终选型与推荐演进顺序

明确推荐 **方案 1（在 `packages/libos` 内自研演进「共享内存预热池 + Control Worker 弹性扩缩池 + `libos::thread` 门面」）**。它不引入任何新第三方依赖与许可证风险，不动摇 `wasm-bindgen 0.2.93` 与现有 `apps/web` 宿主契约，完整保留本仓历经多轮复核打磨的 `facade_slot` 单字无 ABA 状态机、`ADR-0044` 早期 panic tombstone 与 `WasmFinalRelease` 释放证明，同时将稳态 `spawn` 降到纯共享内存微秒级并无缝承载 `N = 50 / 100` 的持久阻塞线程拓扑。

建议按小步可回滚 TDD 分四批推进：
1. **Step 0（实验证伪）**：跑完 §0.3 / §7 的 `.tmp` 隔离探针（核清 TLS 重置、Desk 真实栈深与 `worker_recv` 零自旋收益）。
2. **Step 1（TLS + Tombstone 按物理 Worker 化 + `JoinState::Detached`）**：消除每次 `spawn` 的 256B `Box::leak`，打通单 Worker 多任务 TLS 析构与 `__wasm_init_tls` 重置，红→绿通过 `T-Pool-02` / `T-Pool-06`。
3. **Step 2（`PoolWorkerTable` 共享内存热路径 + Control Worker 预热与批量扩缩池）**：落地 `Idle/Reserved/Running/Retiring` 状态机与 `SLOT_EXEC_W` Dekker 槽自回收，红→绿通过 `T-Pool-01` / `T-Pool-03` / `T-Pool-04` / `T-Pool-05` / `T-Pool-07`。
4. **Step 3（`libos::thread` pthread 公开 API + `available_parallelism` + 16 核端到端基准）**：暴露完整 `Builder` / `spawn` / `JoinHandle`，更新 `packages/libos/README.md` 平台矩阵，并在 16 核独占窗口跑 `libos-boundary-cost.mjs`（`≤ 5%`）与 `libos-end-to-end-performance.mjs`（`≤ 30%`）验收。
