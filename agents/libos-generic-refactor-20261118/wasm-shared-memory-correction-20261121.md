# WASM 共享内存多线程：口径更正与证据（2026-11-21）

> 工作主题：LibOS 通用化重构（`agents/libos-generic-refactor-20261118/`）。
> 本文件只登记**口径更正**与**证据**，以及更正后"推进循环归属"重新讨论的 blocker
> 清单。此前该错误表述只出现在 L0 与用户的对话里，**未写入任何已提交文档**，
> 因此无需回溯修改既有文档；本文件即为该结论的正式记录。

## 1. 被更正的错误表述

L0 在架构讨论中说过：浏览器 WASM 侧"Worker 很重"，跨线程通信开销大，
因此不适合做并行计算密集的推进循环。

**这是错的。** 错误性质：把 **Worker 的一次性实例化成本（毫秒级）** 误述成了
**每次通信的成本**。用户指出"有人用浏览器多线程做并行计算，要的就是共享内存"，
该批评成立。

## 2. 证据链

### 2.1 Rust std 在 wasm32 + atomics 下就是共享内存 futex

 pinned 工具链 `nightly-2026-09-05` 的 std 源码
（`~/.rustup/toolchains/nightly-2026-09-05-x86_64-unknown-linux-gnu/lib/rustlib/src/rust/library/std/src`）：

| std 原语 | wasm32 + `target_feature="atomics"` 的落地 | 底层 |
| --- | --- | --- |
| `sync::Mutex` | `sys/sync/mutex/mod.rs` → `mod futex`（与 Linux 同一实现） | `memory_atomic_wait32` / `memory_atomic_notify` |
| `sync::Condvar` | `sys/sync/condvar/mod.rs:11` → futex 臂 | 同上 |
| `sync::RwLock` | `sys/sync/rwlock/mod.rs:10` → futex 臂 | 同上 |
| `thread::park` | `sys/sync/thread_parking/mod.rs:15` → `futex::Parker` | 同上 |
| `sync::mpsc`（mpmc array flavor） | `sync/mod.rs:194` 无条件编译，建在上述 Mutex/Condvar/Parker 上 | 同上（共享内存原子队列） |
| `thread::sleep` | `sys/thread/wasm.rs` | `memory_atomic_wait32` 栈地址 |

即：**wasm 侧的锁、条件变量、通道、睡眠与 native 走同一族原语，
全部是共享线性内存上的原子操作 + futex 等待，不经结构化克隆。**

### 2.2 本仓 wasm 目标就是共享内存线程制品

`apps/web-wasm/.cargo/config.toml`：

- `-C target-feature=+atomics,+bulk-memory,+mutable-globals`
- `-C link-arg=--import-memory` / `--shared-memory` / `--max-memory=2147483648`
- `[unstable] build-std = ["core", "std"]`（+atomics 线程前提）

### 2.3 本仓数据平面已在共享内存上跑，且 worker 长驻

| 事实 | 位置 |
| --- | --- |
| group/desk 收件箱 = `std::sync::mpsc::channel`（wasm 下即共享内存 futex 队列） | `packages/engine/src/runtime/group.rs:7716-7718`、`9490-9492`、`9570-9572` |
| 线程长驻、跨 tick 存活，`while 1` 形态收件 | `packages/engine/src/runtime/desk.rs:3664` `loop { worker_recv(&rx,&watchdog,&shutdown,who) }` |
| 线程由宿主显式 spawn，wasm 侧为真实子 Worker | `packages/engine/src/runtime/world.rs:1202`/`1279` `WorkerHandle::spawn("rt-group-{g}" / "rt-desk-{s}")` |
| 阻塞等待 = `Atomics.wait`（经宿主 env import 的 `memory.atomic.wait32` 等价实现） | `packages/libos/src/wait/wasm.rs`、`packages/libos/src/facade_slot/platform.rs` |
| spawn 载荷不经 postMessage：`SpawnJob.closure: *mut u8` 裸指针写入共享 arena 槽 | `packages/libos/src/facade_slot/roles.rs:20-30` |
| 子 Worker 与宿主共享同一份 `WebAssembly.Memory`（`SharedArrayBuffer`） | `packages/libos/browser/facade-child-bootstrap.ts:56` |
| 共享 substrate 通道用 `Atomics.waitAsync` + 同一份 shared memory | `packages/libos/browser/shared-substrate-publisher.ts` |
| wasm module **编译一次**，`WebAssembly.Module` 句柄传给各 child（不重复编译） | `packages/libos/browser/facade-child-bootstrap.ts:12`（`readonly module: WebAssembly.Module`） |

### 2.4 正确的成本表述

- **一次性**：`new Worker` + 实例化（毫秒级）。module 已编译一次，memory 已共享，
  故不重复编译、不复制堆。
- **每线程一次**：H5 `facadeSpawn` 通知消息，固定小消息
  （`slot` / `gen` / `name` / `record_addr`），不是业务 payload。
- **业务 payload：零次 postMessage**，全部在共享内存里。

结论：**长驻 worker 把一次性启动成本摊薄到可忽略**。"浏览器 WASM 多线程 +
共享内存 + Atomics"正是用户所说的并行计算形态，且本仓生产路径已在跑。

## 3. 更正后"推进循环是否搬进专用线程"的 blocker 清单

此前 L0 把"wasm 跨线程通信贵/不可行"列为 blocker 之一，**该条作废**。
剩余 blocker 全部是**所有权 / 生命周期**问题，不是性能问题：

| # | Blocker | 现状 | 说明 |
| --- | --- | --- | --- |
| a | session 注册表是 primary 的 `thread_local!` | `apps/web-wasm/src/market_runner.rs:76` | 搬进专用线程需提升为 `static ... Mutex<...>`；`market_runner.rs:75` 的 `static OUTBOUND: Mutex<Option<HashMap<u32, SharedOutbound>>>` 已证明该路径可行 |
| b | `market_runner_turn` 与 `market_runner_step_once` 目前同线程、`Drive` 单所有者 | `apps/web/src/host/wasm-authority-runtime.ts:124` `turn()` | 搬走后需显式所有权状态机，明确谁允许推进、谁只等候唤醒 |
| c | 线程容量 `2×(G+N+2)` → `G+N+3` | 槽协议容量账 | 需重算并更新容量断言 |
| d | 退出必须可证明 | drain + 同槽世代 `childExit` + `join` | WS4 已为 deferred reclaimer 建立同类合同，可复用方法论 |

**先量后改**：`scripts/performance/libos-end-to-end-performance.mjs` 已能分别产出
`tickNs` / `elapsedNs` / `startupNs`，因此"启动成本一次性"这一条可以被测量证实或证伪，
不需要靠论证。

## 4. 与用户裁定的关系

用户裁定"WASM 相关差异只应出现在 LibOS 内，改 WASM 实现只改 LibOS，
回归测试兜底"已由 `scripts/libos-platform-boundary.test.mjs` 固化为被测不变量
（见 `platform-boundary-20261121.md`）。本文件的口径更正**不改变该边界**：
共享内存 futex 的选型仍完全收敛在 `packages/libos` 与 `apps/web-wasm` 内，
消费方（`packages/engine` / `apps/server` / `apps/desktop`）产品路径零平台分支。

## 5. 下一步

1. 待用户协调 16 核独占窗口后跑 WS5 阶段二正式采样（本机 load 37~57，采样无效；
   未取得窗口前不开跑）。
2. 采样数据回来后，再决定"推进循环搬进专用线程"是否值得做（blocker a/b/c/d
   均为工程成本，无性能收益证据前不动）。
3. 独立复核门禁仍缺可用 subagent（`step-5-preview` 被 runtime 拒绝），
   整批 `batch.sh` 非 deferred 场景与 `full-host.mjs` 未跑，release profile 未复跑。
