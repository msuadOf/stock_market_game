# LibOS

**Native / WASM 共用的执行设施。** 把「OS 线程 + std」与「共享内存 + Worker +
Atomics」两种执行底座的差异收敛到同一套 API 之后：调用方写一份代码，
不需要为平台写条件编译。

LibOS 只处理执行设施——时钟、线程、阻塞等待、死亡通知、有界后台析构与
分配器选型。**它不依赖撮合、游戏会话或具体宿主**，可以在本仓库之外独立消费。

## 平台矩阵

| 目标 | 时钟 | 线程 | 阻塞等待 | 后台析构 |
| --- | --- | --- | --- | --- |
| Native（`target_family` 非 wasm） | `std::time::Instant` | `std::thread` | OS 线程阻塞 + 热态自旋窗口 | 专用后台线程 FIFO |
| `wasm32-unknown-unknown` | `env.host_clock_now` 协调者共享时间线 | R+C 池（共享内存 + Atomics） | 共享内存 `Atomics.wait` | 专用后台 Worker FIFO |

- 线程入口的普通 Rust panic 可以经 unwind 将 payload 交给 join。WASM 宿主 trap 由 Worker 故障协议上报，可能缺少 payload。
- 逻辑完成由任务退出标记确认。WASM 池的线程入口返回后还要完成 TLS 析构与栈释放；池可复用执行 Worker，物理 Worker 销毁由宿主确认。
- 两端的 `WaitFailure::Deadline { waited }` 均回报调用方传入的超时预算。需要测量实际耗时时，由调用方在接收前后读取单调时钟。
- `WorkerHandle::spawn_ready` 在两端都以 `io::Result` 交付句柄。Native 在线程创建成功时返回，创建失败保留 OS 错误码。WASM 在可阻塞的角色上等待入口回执，禁止阻塞返回 `WouldBlock`，10 秒内未取得回执且取消成功返回 `TimedOut`；若入口先取得启动权，重读启动状态后交付句柄。故障域终止可返回 `Other`。调用方可统一处理启动失败；依赖具体错误种类的恢复逻辑须考虑底座机制。
- 两端的普通任务 panic 均归入 `PanicPayload`，可取回原载荷。Native 的 std join 同步到线程退出。WASM 单独确认执行资源释放；逻辑完成后遇到域故障且释放仍未确认时，PAL 返回 `PhysicalExitUnconfirmed`，公开门面归入 `Transport`。若宿主记录了硬 trap，门面交付 `WorkerDied(HardTrap, code)`。Native 致命进程故障可能直接结束进程，无法通过线程 join 提供同类回执。

## 快速开始

### 1. 依赖

```toml
[dependencies]
libos = { path = "../libos" }   # 同仓库消费；workspace 外用法见下
```

### 2. Native：安装进程分配器（可选，但推荐）

LibOS **不注册**全局分配器，由使用者显式安装：

```rust
#[global_allocator]
static ALLOC: libos::allocator::PROCESS_ALLOCATOR = libos::allocator::PROCESS_ALLOCATOR;
```

### 3. 等待与超时（两端同一套 API）

```rust
use libos::wait::{Receiver, WaitFailure};
use std::time::Duration;

// 只有协调者有 deadline；正常 worker 空闲不构成故障。
match receiver.recv_deadline(Duration::from_millis(50)) {
    Ok(value) => { /* 交付 */ }
    Err(WaitFailure::Deadline { waited }) => { /* 显式超时， waited 是诊断值 */ }
    Err(WaitFailure::Disconnected) => { /* 非关停断连仍交付缓冲 */ }
    Err(other) => { /* 其余失败分类显式处理，不得静默吞掉 */ }
}
```

### 4. 后台析构（两端同一套提交面）

```rust
use libos::deferred_drop::{defer, DeferredDropDegradation};

defer(expensive_value);                       // 只移交所有权，不重试
match libos::deferred_drop::degradation() {
    Some(DeferredDropDegradation::SpawnFailed { os_errno }) => { /* Native 专用线程创建失败，已退化为同步释放 */ }
    Some(DeferredDropDegradation::UnexpectedDisconnected) => { /* 后端曾退出，已退化为同步释放 */ }
    None => { /* 正常 */ }
}
```

### 5. WASM：宿主必须提供的能力

WASM 端没有 OS 线程，宿主需经 env import 提供：

- `env.host_clock_now() -> f64`：绝对毫秒（`performance.timeOrigin +
  performance.now()`），用于协调者共享时间线。启动需要有限的 `performance.timeOrigin`；缺失时报告 `hostClockDegradation=no-time-origin`。跨 Worker 对齐用于诊断。
- futex 导入：供共享内存 `Atomics.wait` 阻塞使用。
- `facade_slot_init(容量)`：在首次 `spawn` 之前由 bootstrap 调用。

TypeScript 侧对应实现在本仓库 `packages/libos/browser/`（Worker 装配、
共享槽协议、时钟绑定），**不属于本 crate 的编译单元**。

## feature

| feature | 默认 | 作用 |
| --- | --- | --- |
| `verification-harness` | 关 | 启用四合同（`wait_api` / `deferred_reclamation` / `worker_handle` / `construction_cleanup`）的同源验证夹具。不影响生产二进制。 |
| `native-async` | 关 | Native 侧异步等待支持（`wake_epoch` 的 tokio 后端）。仅在非 wasm 目标可用。 |

## 设计约束

- **不静默吞错**：所有失败都有显式分类并暴露给调用方；禁止空 `catch`、
  禁止用默认值掩盖异常。
- **窄面**：除平台矩阵所列，LibOS 不为 std 原语另包一层。
- **零业务语义**：不引入交易、结算、存档或撮合概念。
- **去项目化**：公开 API、错误文本与文档不使用任何单一项目的内部术语。

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/` | Rust crate：时钟、线程、等待、停止、通知、析构、分配器 |
| `browser/` | TypeScript 执行机制（WASM 宿主侧）；Native 不使用本目录 |
| `examples/` | 边界成本与 wait_api 合同示例 |
| `tests/` | 四合同 + 术语守卫 + 通用库品质守卫 |
| `consumer-probe/` | workspace 外的独立消费证明（最小 crate） |

## 验证边界

2026-12-10，本仓库的 LibOS 收尾分支已合并到本地 `main`，WS2 combo/reuse 已通过；
CPU v2 分宿主绝对预算与 5% boundary 已正式通过。最终正式性能
[Action `48607394677`](https://github.com/msuadOf/stock_market_game/actions/runs/48607394677)
状态为 `success`。Native CPU 指 server 进程 CPU，Browser CPU 指 Chromium 进程组 CPU，
两者都不是 WASM engine-only CPU。当前证据见
[testing.md §9](../../docs/testing.md#9-libos-跨宿主验收的证据边界)
和 [work-status.md 最终章节](../../docs/work-status.md#2026-12-10-libos-收尾合并与最终门禁状态cpu-v2-与-5-boundary-正式通过)。

2026-12-08 历史快照：当时 WS2 combo/reuse 与规范完整回归均已通过，但性能 30% 正式
Action 未重跑、5% boundary 为 `not-asserted`，最终验收尚未收口。该快照保留当时的
失败与未验收记录，不代表当前状态，见
[2026-12-08 最终门禁台账](../../docs/work-status.md#2026-12-08-libos-最终门禁状态blocked--不可收口)。
这些是本仓库的验证状态，不改变本文描述的公开 API 或执行契约。

## 相关文档

- 各模块的 `//!`  rustdoc：`cargo doc -p libos --no-deps --open`
- 浏览器执行后端：`browser/README.md`
- 四合同定义：本仓库 `agents/libos-contract/`
