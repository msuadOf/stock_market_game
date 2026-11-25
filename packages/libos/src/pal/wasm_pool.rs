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

#[link(wasm_import_module = "libos_pal")]
extern "C" {
    fn pal_blocking_worker() -> i32;
}

thread_local! {
    // 宿主角色在实例生命周期内固定。主线程和 Control Worker 均不可阻塞。
    static BLOCKABLE: bool = unsafe { pal_blocking_worker() != 0 };
}

impl RawFutex for WasmPoolPal {
    #[inline]
    fn can_block_current_thread() -> bool {
        BLOCKABLE.with(|allowed| *allowed)
    }

    #[inline]
    fn wait32(
        atom: &AtomicU32,
        expected: u32,
        timeout: Option<Duration>,
    ) -> Result<FutexWaitOutcome, WaitForbidden> {
        if !Self::can_block_current_thread() {
            return Err(WaitForbidden);
        }
        let nanos = timeout.map_or(-1, |d| i64::try_from(d.as_nanos()).unwrap_or(i64::MAX));
        // SAFETY：AtomicU32 位于本实例共享线性内存中，地址满足 wait32 对齐要求。
        Ok(
            match unsafe {
                core::arch::wasm32::memory_atomic_wait32(
                    atom.as_ptr().cast(),
                    expected as i32,
                    nanos,
                )
            } {
                0 => FutexWaitOutcome::Woken,
                1 => FutexWaitOutcome::ValueMismatch,
                2 => FutexWaitOutcome::TimedOut,
                _ => unreachable!("wait32 返回无效状态"),
            },
        )
    }

    #[inline]
    fn wake_one(atom: &AtomicU32) -> u32 {
        unsafe { core::arch::wasm32::memory_atomic_notify(atom.as_ptr().cast(), 1) }
    }

    #[inline]
    fn wake_all(atom: &AtomicU32) -> u32 {
        unsafe { core::arch::wasm32::memory_atomic_notify(atom.as_ptr().cast(), u32::MAX) }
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
