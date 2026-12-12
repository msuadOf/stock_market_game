//! # 平台适配层（PAL）：LibOS 唯一的平台选择点
//!
//! 依据：`agents/libos-server-decouple-20261122/direction-carbon-greenfield-20261123.md`
//! 与 `agy-carbon-greenfield-20261123.md` §1.2、§2.2。
//!
//! 把 Native 与浏览器 WASM 的差异压缩成四个最小、正交的端口（Port），定义在 [`ports`]：
//!
//! | Port | 职责 | Native | WASM |
//! | --- | --- | --- | --- |
//! | [`RawFutex`] | 32 位原子字上的等待/唤醒 | `SYS_futex` | `memory.atomic.wait32/notify` |
//! | [`RawClock`] | 跨线程单调纳秒时钟与休眠 | `CLOCK_MONOTONIC` | `performance.now` + `timeOrigin` 对齐 |
//! | [`RawThread`] | 1:1 阻塞线程的创建与汇合 | `std::thread` | Control Worker 扩池并复用 DedicatedWorker |
//! | [`RawFault`] | 结构化故障记录与全员熔断唤醒 | panic hook / `catch_unwind` | Worker trap 捕获 |
//!
//! ## 分发方式
//!
//! 所有端口方法都是**关联函数**（没有 `self`），通过类型别名 [`Platform`] 做编译期
//! 静态分发：不经过虚表，不在调用方传播泛型参数。本文件为 PAL 端口选择后端。
//! LibOS 门面也在宿主接线处使用条件编译，例如 `WorkerHandle::spawn_ready` 在 WASM 等待启动回执。
//!
//! ## 现状
//!
//! - Native 门面的 std 兼容面由 `native_facade` 提供，保持既有类型与所有权合同。
//! - Linux GNU 64 位的受管端口另提供裸 futex、退出标记及进程级熔断。
//! - Linux GNU 64 位启用 Native 后端与 `contract_tests`。其他 Native 目标待补后端。
//! - std 优先（用户 2026-11-23 批准）：`Mutex`/`Condvar`/`mpsc` 不在本层重写；
//!   是否自写，要等 Step 0b 的 Native A/B 结论（门禁 G1）。

// Native 生产门面目前通过 native_facade 直接使用 std，ports 与 NativePal 主要在测试/WASM 路径消费。
#![allow(dead_code, unused_imports)]

mod ports;

#[cfg(target_family = "wasm")]
pub(crate) mod wasm_facade;
#[cfg(target_family = "wasm")]
mod wasm_mechanism;
#[cfg(target_family = "wasm")]
pub(crate) mod wasm_thread;
#[cfg(target_family = "wasm")]
pub(crate) mod wasm_wait;

#[cfg(not(target_family = "wasm"))]
pub(crate) mod native_facade;
#[cfg(not(target_family = "wasm"))]
pub(crate) mod native_wait;

pub(crate) use ports::{
    FaultCode, FaultRecord, FutexWaitOutcome, RawClock, RawEntry, RawFault, RawFutex, RawJoin,
    RawJoinFailure, RawThread, RawThreadConfig, SleepFailure, SpawnFailure, WaitForbidden,
};

// 回收依赖 glibc 的非阻塞 tryjoin 和 detach。复核探针将目标停在 SYS_exit 时，
// musl 1.2.5 的 tryjoin 阻塞约 699 ms，glibc 2.43 立即返回 EBUSY。
// musl 的 detach 在退出竞态下也可能进入 join。
// 致命退场依赖 abort() 不冲刷 stdio，最低支持 glibc 2.27。
// target_env = "gnu" 仅选择 libc 家族，glibc 版本由部署环境保证。
#[cfg(all(target_os = "linux", target_pointer_width = "64", target_env = "gnu"))]
mod native;
/// 当前编译目标的平台后端。
#[cfg(all(target_os = "linux", target_pointer_width = "64", target_env = "gnu"))]
pub(crate) type Platform = native::NativePal;

#[cfg(target_family = "wasm")]
pub(crate) mod wasm_pool;
/// 当前编译目标的平台后端。
#[cfg(target_family = "wasm")]
pub(crate) type Platform = wasm_pool::WasmPoolPal;

// 其他目标待补后端，届时接入各自的契约运行器。
#[cfg(all(
    test,
    target_os = "linux",
    target_pointer_width = "64",
    target_env = "gnu"
))]
mod contract_tests;

#[cfg(any(
    all(
        test,
        target_os = "linux",
        target_env = "gnu",
        target_pointer_width = "64"
    ),
    all(feature = "pal-probe", target_arch = "wasm32")
))]
pub(crate) mod contracts;

#[cfg(all(target_arch = "wasm32", feature = "pal-probe"))]
#[path = "../../tests/pal-browser/measure.rs"]
pub(crate) mod measure;
