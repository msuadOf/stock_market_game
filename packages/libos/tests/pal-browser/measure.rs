//! 真实 PAL 与同一实例内的指令直连对照；返回值被 JS 检查，防止热循环被删除。
use super::*;
use core::arch::wasm32::{memory_atomic_notify, memory_atomic_wait32};
use std::hint::black_box;
use std::sync::{
    atomic::{AtomicU32, AtomicU64, Ordering::*},
    Arc,
};
use std::time::Duration;

pub fn boundary(op: u32, facade: bool, count: u32) -> u64 {
    let word = AtomicU32::new(1);
    #[inline(always)]
    fn batch(count: u32, mut operation: impl FnMut() -> u64) -> u64 {
        let mut sum = 0_u64;
        for _ in 0..count {
            sum = sum.wrapping_add(black_box(operation()));
        }
        sum
    }
    match (op, facade) {
        (0, true) => batch(count, || {
            u64::from(
                Platform::wait32(black_box(&word), 0, None).unwrap()
                    == FutexWaitOutcome::ValueMismatch,
            )
        }),
        (0, false) => batch(count, || {
            u64::from(unsafe { memory_atomic_wait32(black_box(&word).as_ptr().cast(), 0, -1) } == 1)
        }),
        (1, true) => batch(count, || u64::from(Platform::wake_all(black_box(&word)))),
        (1, false) => batch(count, || {
            u64::from(unsafe { memory_atomic_notify(black_box(&word).as_ptr().cast(), u32::MAX) })
        }),
        (2, true) => batch(count, Platform::now_ns),
        (2, false) => batch(count, crate::clock::shared_line_nanos),
        (3, true) => batch(count, || u64::from(Platform::poll().is_some())),
        (3, false) => batch(count, || {
            u64::from(super::wasm_pool::ROOT.load(Acquire) as u32 != 0)
        }),
        (5, true) => batch(count, || u64::from(!Platform::is_healthy())),
        (5, false) => batch(count, || {
            u64::from(super::wasm_pool::ROOT.load(Acquire) as u32 != 0)
        }),
        (4, true) => batch(count, || {
            Platform::spawn(Default::default(), Box::new(direct_run))
                .unwrap()
                .join()
                .unwrap();
            1
        }),
        (6, true) => batch(count, || {
            crate::thread_facade::WorkerHandle::spawn(String::new(), || {
                EXECUTED.fetch_add(1, Relaxed);
            })
            .unwrap()
            .join()
            .unwrap();
            1
        }),
        (4 | 6, false) => batch(count, || {
            #[link(wasm_import_module = "libos_pal")]
            extern "C" {
                fn pal_submit(
                    token: usize,
                    stack: u32,
                    name: *const u8,
                    len: usize,
                    error: *mut u8,
                    capacity: usize,
                ) -> i32;
            }
            DIRECT.store(0, Release);
            // 奇数只在验证适配器中用作直连对照；正式 TCB 指针至少 4 字节对齐。
            assert_eq!(
                unsafe { pal_submit(1, 1024 * 1024, std::ptr::null(), 0, std::ptr::null_mut(), 0) },
                1
            );
            while DIRECT.load(Acquire) == 0 {
                unsafe {
                    memory_atomic_wait32(DIRECT.as_ptr().cast(), 0, -1);
                }
            }
            1
        }),
        _ => unreachable!(),
    }
}

// 每拍都使用同一个 wait32 集合，先报到，再留出 1 ms 入睡窗口。
// 首值是实际唤醒的人次；随后是每一拍的末位响应，排除初始化与 join。
pub fn wake(count: u32) -> Vec<u32> {
    assert!(matches!(count, 1 | 101));
    let phase = Arc::new(AtomicU32::new(0));
    let ready = Arc::new(AtomicU32::new(0));
    let start = Arc::new(AtomicU64::new(0));
    let mut handles = Vec::new();
    let mut results = Vec::new();
    for _ in 0..count {
        let (phase, ready, start) = (phase.clone(), ready.clone(), start.clone());
        let row = Arc::new((0..64).map(|_| AtomicU32::new(0)).collect::<Vec<_>>());
        results.push(row.clone());
        handles.push(
            Platform::spawn(
                Default::default(),
                Box::new(move || {
                    for epoch in 1..=64 {
                        if ready.fetch_add(1, AcqRel) + 1 == count * epoch {
                            Platform::wake_one(&ready);
                        }
                        while phase.load(Acquire) < epoch {
                            Platform::wait32(&phase, epoch - 1, None).unwrap();
                        }
                        let delta = Platform::now_ns() - start.load(Acquire);
                        row[epoch as usize - 1].store(delta.try_into().unwrap(), Relaxed);
                    }
                }),
            )
            .unwrap(),
        );
    }
    let mut woke = 0;
    for epoch in 1..=64 {
        loop {
            let n = ready.load(Acquire);
            if n == count * epoch {
                break;
            }
            Platform::wait32(&ready, n, None).unwrap();
        }
        Platform::sleep(Duration::from_millis(1)).unwrap();
        start.store(Platform::now_ns(), Relaxed);
        phase.store(epoch, Release);
        woke += if count == 1 {
            Platform::wake_one(&phase)
        } else {
            Platform::wake_all(&phase)
        };
    }
    for handle in handles {
        handle.join().unwrap();
    }
    let mut out = vec![woke];
    out.extend((0..64).map(|i| {
        results
            .iter()
            .map(|row| row[i].load(Acquire))
            .max()
            .unwrap()
    }));
    out
}

// 空队列接收者完成空检后停车；发送者入队一个带序号的载荷并定向通知。
pub fn cold_queue() -> Vec<u32> {
    use std::sync::mpsc;
    let (tx, rx) = mpsc::sync_channel::<(u32, u64)>(1);
    let ready = Arc::new(AtomicU32::new(0));
    let bell = Arc::new(AtomicU32::new(0));
    let row = Arc::new((0..64).map(|_| AtomicU32::new(0)).collect::<Vec<_>>());
    let (seen, notify, samples) = (ready.clone(), bell.clone(), row.clone());
    let child = Platform::spawn(
        Default::default(),
        Box::new(move || {
            for seq in 1..=64 {
                assert!(matches!(rx.try_recv(), Err(mpsc::TryRecvError::Empty)));
                seen.store(seq, Release);
                Platform::wake_one(&seen);
                while notify.load(Acquire) < seq {
                    Platform::wait32(&notify, seq - 1, None).unwrap();
                }
                let (actual, start) = rx.try_recv().unwrap();
                assert_eq!(actual, seq);
                samples[(seq - 1) as usize]
                    .store((Platform::now_ns() - start).try_into().unwrap(), Relaxed);
            }
        }),
    )
    .unwrap();
    let mut woke = 0;
    for seq in 1..=64 {
        while ready.load(Acquire) < seq {
            Platform::wait32(&ready, seq - 1, None).unwrap();
        }
        Platform::sleep(Duration::from_millis(1)).unwrap();
        tx.try_send((seq, Platform::now_ns())).unwrap();
        bell.store(seq, Release);
        woke += Platform::wake_one(&bell);
    }
    child.join().unwrap();
    let mut out = vec![woke];
    out.extend(row.iter().map(|v| v.load(Acquire)));
    out
}

static DIRECT: AtomicU32 = AtomicU32::new(0);
static EXECUTED: AtomicU32 = AtomicU32::new(0);
pub fn direct_run() {
    EXECUTED.fetch_add(1, Relaxed);
}
pub fn direct_complete() {
    DIRECT.store(1, Release);
    unsafe {
        memory_atomic_notify(DIRECT.as_ptr().cast(), 1);
    }
}
