//! # LibOS —— Native / WASM 共用的执行设施
//!
//! LibOS 是一个**通用封装库**：把「OS 线程 + std」与「共享内存 + Worker +
//! Atomics」两种执行底座的差异，收敛到同一套 API 之后。它只处理时钟、线程、
//! 阻塞等待、死亡通知与有界后台析构，**不依赖撮合、游戏会话或具体宿主**——
//! 同一份代码可以在本仓库之外独立消费。
//!
//! ## 通用职责
//!
//! - 时钟：`clock::Instant` 在两端是同一个类型。
//! - 线程：`thread_facade` 提供 `spawn` / `join` / `available_parallelism`。
//! - 阻塞：`wait` 统一收件、deadline 与失败分类。
//! - 停止：`lifecycle` 提供永久停止协议与唤醒。
//! - 通知：`observer_mailbox` / `wake_epoch` 做有界转移与独立唤醒。
//! - 析构：`deferred_drop` 提供有界后台回收队列。
//! - 分配：`allocator` 只做选型，不注册全局分配器。
//!
//! ## 平台矩阵
//!
//! | 目标 | 时钟 | 线程 | 阻塞等待 | 后台析构 |
//! | --- | --- | --- | --- | --- |
//! | Native（`target_family` 非 wasm） | `std::time::Instant` | `std::thread` | OS 线程阻塞 + 自旋窗口 | 专用后台线程 FIFO |
//! | `wasm32-unknown-unknown` | `env.host_clock_now` 共享时间线 | R+C 池 | 共享内存 `Atomics.wait` | 专用后台 Worker FIFO |
//!
//! 各模块的 `//!` 文档都写明了本模块的两端差异；**调用方不需要写平台条件编译**。
//!
//! ## feature
//!
//! - `verification-harness`：启用四合同（wait_api / deferred_reclamation /
//!   worker_handle / construction_cleanup）的同源验证夹具。默认关闭，
//!   不影响生产二进制。
//! - `native-async`：Native 侧异步等待支持（`wake_epoch` 的 tokio 后端）。
//!   仅在非 wasm 目标可用。
//!
//! ## 硬约束
//!
//! - **不静默吞错**：错误分类显式暴露给调用方，不用默认值掩盖异常。
//! - **窄面**：除上表所列，LibOS 不为 std 原语另包一层。
//! - **零业务语义**：不引入任何交易、结算、存档或撮合概念。

#![cfg_attr(target_arch = "wasm32", feature(stdarch_wasm_atomic_wait))]

pub mod allocator;
pub mod clock;
pub mod deferred_drop;
pub mod lifecycle;
#[cfg(all(not(target_family = "wasm"), feature = "native-async"))]
pub mod native_async;
pub mod observer_mailbox;
// 平台适配层：唯一的平台选择点。
mod pal;
pub mod thread_facade;
pub mod tls;
pub mod wait;
pub mod wake_epoch;

// Native 产品使用 std 线程，不把浏览器槽协议编入 Native 生产代码。
#[cfg(any(target_family = "wasm", test))]
mod facade_slot;
#[cfg(any(target_arch = "wasm32", test))]
mod wasm_tombstone;

#[cfg(all(target_arch = "wasm32", feature = "pal-probe"))]
#[doc(hidden)]
pub use pal::{
    contracts::{
        assert_failure_root, exit_hook as pal_exit_hook, pal_case,
        physical_receipt as pal_physical_receipt,
    },
    measure::{
        boundary as pal_boundary, cold_queue as pal_cold_queue, direct_complete, direct_run,
        wake as pal_wake,
    },
};

// 将快速入门交给 workspace doctest，避免在 crate 首页重复整篇 README。
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
mod readme_examples {}
