//! 浏览器 WASM 后端（`wasm32-unknown-unknown` + atomics + 共享内存）。
//!
//! 骨架阶段只声明端口实现；池内部结构**待 0a/0b 结论**，暂不写占位代码：
//! - R/S：Worker 复用，还是"预热但不复用"（每个 Worker 只跑一个逻辑线程）。
//! - M/C：扩池宿主放主线程，还是放专用 Control Worker。
//! - G2：std / wasm-bindgen 线程局部状态在 Worker 复用时的残留范围。
//! - G4：threads-xform 为每个实例分配的栈/TLS 是否足以避免踩栈。

use core::num::NonZeroUsize;
use core::sync::atomic::AtomicU32;
use core::time::Duration;

use super::ports::{
    FaultRecord, FutexWaitOutcome, RawClock, RawEntry, RawFault, RawFutex, RawJoin, RawJoinFailure,
    RawThread, RawThreadConfig, SleepFailure, SpawnFailure, WaitForbidden,
};

/// 浏览器 WASM 平台后端（零大小类型）。
pub(crate) struct WasmPoolPal;

impl RawFutex for WasmPoolPal {
    fn can_block_current_thread() -> bool {
        todo!("主线程返回 false；判定方式由填充者实测确定并登记")
    }

    fn wait32(
        _atom: &AtomicU32,
        _expected: u32,
        _timeout: Option<Duration>,
    ) -> Result<FutexWaitOutcome, WaitForbidden> {
        todo!("core::arch::wasm32::memory_atomic_wait32；主线程返回 WaitForbidden")
    }

    fn wake_one(_atom: &AtomicU32) -> u32 {
        todo!("memory_atomic_notify(_, 1)")
    }

    fn wake_all(_atom: &AtomicU32) -> u32 {
        todo!("memory_atomic_notify(_, u32::MAX)")
    }
}

impl RawClock for WasmPoolPal {
    fn now_ns() -> u64 {
        todo!(
            "performance.now + 每个 Worker 的 timeOrigin 偏移 + 全局 fetch_max 夹紧（Carbon §5.1）"
        )
    }

    fn sleep(_duration: Duration) -> Result<(), SleepFailure> {
        todo!("通过 wait_while_healthy 休眠，熔断可以打断休眠")
    }
}

/// WASM 线程句柄，内部结构待 0a 结论。
pub(crate) struct WasmJoin {}

impl RawJoin for WasmJoin {
    fn thread_id(&self) -> u64 {
        todo!()
    }

    fn is_finished(&self) -> bool {
        todo!()
    }

    fn join(self) -> Result<(), RawJoinFailure> {
        todo!()
    }
}

impl RawThread for WasmPoolPal {
    type Handle = WasmJoin;

    fn available_parallelism() -> Result<NonZeroUsize, SpawnFailure> {
        todo!("预热基数 = navigator.hardwareConcurrency")
    }

    fn spawn(_config: RawThreadConfig, _entry: RawEntry) -> Result<WasmJoin, SpawnFailure> {
        todo!("待 0a 结论")
    }

    fn yield_now() {
        todo!()
    }
}

impl RawFault for WasmPoolPal {
    fn report(_record: FaultRecord) {
        todo!()
    }

    fn poll() -> Option<FaultRecord> {
        todo!()
    }

    fn wait_while_healthy(_timeout: Option<Duration>) -> Result<FutexWaitOutcome, WaitForbidden> {
        todo!("对共享内存里的熔断字等待")
    }
}
