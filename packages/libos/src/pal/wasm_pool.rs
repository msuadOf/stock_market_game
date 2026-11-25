//! 浏览器 WASM 后端（`wasm32-unknown-unknown` + atomics + 共享内存）。
//!
//! 骨架阶段只声明端口实现；池内部结构**待 0a/0b 结论**，暂不写占位代码：
//! - R/S：Worker 复用，还是"预热但不复用"（每个 Worker 只跑一个逻辑线程）。
//! - M/C：扩池宿主放主线程，还是放专用 Control Worker。
//! - G2：std / wasm-bindgen 线程局部状态在 Worker 复用时的残留范围。
//! - G4：threads-xform 为每个实例分配的栈/TLS 是否足以避免踩栈。

use core::num::NonZeroUsize;
use core::sync::atomic::{
    AtomicU32, AtomicU64,
    Ordering::{AcqRel, Acquire, Relaxed, Release},
};
use core::time::Duration;

use super::ports::{
    FaultCode, FaultRecord, FutexWaitOutcome, RawClock, RawEntry, RawFault, RawFutex, RawJoin,
    RawJoinFailure, RawThread, RawThreadConfig, SleepFailure, SpawnFailure, WaitForbidden,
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
    #[inline]
    fn now_ns() -> u64 {
        // 宿主先减同一页面原点，避免把 epoch 毫秒转换为纳秒时损失低位。
        #[link(wasm_import_module = "libos_pal")]
        extern "C" {
            fn pal_clock_ns() -> f64;
        }
        static LAST: AtomicU64 = AtomicU64::new(0);
        let local = unsafe { pal_clock_ns() } as u64;
        local.max(LAST.fetch_max(local, Relaxed))
    }

    fn sleep(duration: Duration) -> Result<(), SleepFailure> {
        if !Self::can_block_current_thread() {
            return Err(SleepFailure::Forbidden(WaitForbidden));
        }
        let start = Self::now_ns();
        loop {
            if let Some(root) = Self::poll() {
                return Err(SleepFailure::WorldAborted(root));
            }
            let remaining = duration.saturating_sub(Duration::from_nanos(Self::now_ns() - start));
            if remaining.is_zero() {
                return Ok(());
            }
            Self::wait_while_healthy(Some(remaining)).map_err(SleepFailure::Forbidden)?;
        }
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

// 每个故障码占一个永久候选槽，使竞争方可以代为发布已填好的根因。
// 线程号 0 直接编码在公布字的高位，保留完整 u64 编号范围。
const CODES: u32 = 1 << 16;
static CANDIDATES: [AtomicU64; CODES as usize] = [const { AtomicU64::new(0) }; CODES as usize];
static FAULT: AtomicU32 = AtomicU32::new(0);
static REPORTS: AtomicU64 = AtomicU64::new(0);

impl RawFault for WasmPoolPal {
    fn report(record: FaultRecord) {
        REPORTS
            .try_update(Relaxed, Relaxed, |n| {
                Some((n + 1).min(1 + u64::from(u32::MAX)))
            })
            .unwrap();
        if FAULT.load(Acquire) == 0 {
            let code = u32::from(record.code.0);
            let slot = if record.thread_id == 0 {
                CODES + code
            } else {
                let _ = CANDIDATES[code as usize].compare_exchange(
                    0,
                    record.thread_id,
                    AcqRel,
                    Acquire,
                );
                code
            };
            let _ = FAULT.compare_exchange(0, slot + 1, AcqRel, Acquire);
        }
        Self::wake_all(&FAULT);
    }

    fn poll() -> Option<FaultRecord> {
        let value = FAULT.load(Acquire).checked_sub(1)?;
        let code = value as u16;
        Some(FaultRecord {
            code: FaultCode(code),
            thread_id: if value < CODES {
                CANDIDATES[usize::from(code)].load(Relaxed)
            } else {
                0
            },
            cascade: (REPORTS.load(Relaxed) - 1) as u32,
        })
    }

    fn wait_while_healthy(timeout: Option<Duration>) -> Result<FutexWaitOutcome, WaitForbidden> {
        Self::wait32(&FAULT, 0, timeout)
    }
}
