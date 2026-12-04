//! 共享内存 Worker 池的平台端口。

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

#[cfg_attr(feature = "pal-probe", link(wasm_import_module = "libos_pal"))]
#[cfg_attr(not(feature = "pal-probe"), link(wasm_import_module = "env"))]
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
        if atom.load(Acquire) != expected {
            return Ok(FutexWaitOutcome::ValueMismatch);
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
        let local = crate::clock::shared_line_nanos();
        static LAST: AtomicU64 = AtomicU64::new(0);
        let mut last = LAST.load(Relaxed);
        while local > last {
            match LAST.compare_exchange_weak(last, local, Relaxed, Relaxed) {
                Ok(_) => return local,
                Err(current) => last = current,
            }
        }
        last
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

mod thread;
pub(crate) use thread::{early_panic, is_pal_executor, record_panic_message, record_panic_payload};

// 每个故障码占一个永久候选槽，使竞争方可以代为发布已填好的根因。
// 线程号 0 直接编码在公布字的高位，保留完整 u64 编号范围。
const CODES: u32 = 1 << 16;
static CANDIDATES: [AtomicU64; CODES as usize] = [const { AtomicU64::new(0) }; CODES as usize];
// 低 32 位为根因槽 + 1，高 32 位为级联次数。一次原子读取得完整发布快照。
pub(super) static ROOT: AtomicU64 = AtomicU64::new(0);
static FAULT_SIGNAL: AtomicU32 = AtomicU32::new(0);

#[cfg(feature = "pal-probe")]
pub(super) fn probe_fault_word() -> *mut u32 {
    FAULT_SIGNAL.as_ptr()
}

fn wake_fault_waiters() {
    FAULT_SIGNAL.store(1, Release);
    WasmPoolPal::wake_all(&FAULT_SIGNAL);
    thread::interrupt_joins();
}

impl RawFault for WasmPoolPal {
    fn report(record: FaultRecord) {
        crate::wait::abort_receivers();
        let mut snapshot = ROOT.load(Acquire);
        let mut first = 0;
        if snapshot == 0 {
            let code = u32::from(record.code.0);
            let slot = if record.thread_id == 0 {
                CODES + code
            } else {
                // 此槽只可能有一次成功写入（0 → 非零）。CAS 失败的一方也取得发布关系。
                let _ = CANDIDATES[code as usize].compare_exchange(
                    0,
                    record.thread_id,
                    AcqRel,
                    Acquire,
                );
                code
            };
            first = u64::from(slot + 1);
        }
        loop {
            let next = if snapshot == 0 {
                first
            } else if snapshot >> 32 == u64::from(u32::MAX) {
                snapshot
            } else {
                snapshot + (1_u64 << 32)
            };
            match ROOT.compare_exchange_weak(snapshot, next, AcqRel, Acquire) {
                Ok(_) => {
                    #[cfg(feature = "pal-probe")]
                    if snapshot == 0 {
                        super::contracts::exit_hook(4);
                    }
                    break;
                }
                Err(actual) => snapshot = actual,
            }
        }
        wake_fault_waiters();
    }

    #[inline]
    fn is_healthy() -> bool {
        ROOT.load(Acquire) == 0
    }

    #[inline]
    fn poll() -> Option<FaultRecord> {
        let snapshot = ROOT.load(Acquire);
        let value = (snapshot as u32).checked_sub(1)?;
        let code = value as u16;
        let thread_id = if value < CODES {
            // SAFETY：此非零 ID 已由 ROOT 的发布链同步，槽永不重置。
            // 迟到的 CAS 只能失败（按 Rust 的原子内存模型是读操作）。
            // 冻结后所有并发访问均为读取，调用方只检查 Option 时可省略此载荷读取。
            unsafe { CANDIDATES[usize::from(code)].as_ptr().read() }
        } else {
            0
        };
        Some(FaultRecord {
            code: FaultCode(code),
            thread_id,
            cascade: (snapshot >> 32) as u32,
        })
    }

    fn wait_while_healthy(timeout: Option<Duration>) -> Result<FutexWaitOutcome, WaitForbidden> {
        if !Self::can_block_current_thread() {
            return Err(WaitForbidden);
        }
        if !Self::is_healthy() {
            return Ok(FutexWaitOutcome::ValueMismatch);
        }
        Self::wait32(&FAULT_SIGNAL, 0, timeout)
    }
}
