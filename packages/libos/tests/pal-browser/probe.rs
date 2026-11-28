use wasm_bindgen::prelude::*;
#[wasm_bindgen]
pub fn pal_case(case: u32) -> u32 {
    use libos::wait::{init_wasm_wait, recv_deadline, worker_recv, WaitFailure};
    use std::sync::{atomic::AtomicBool, mpsc};
    use std::time::Duration;

    if case == 58 {
        let duration = Duration::from_millis(20);
        let started = libos::clock::Instant::now();
        libos::thread_facade::sleep_current(duration);
        assert!(started.elapsed() >= duration);
        return 1;
    }
    if !matches!(case, 55..=57) {
        return libos::pal_case(case);
    }
    init_wasm_wait(0, 0, 1000, 1000).unwrap();
    let limit = Duration::from_millis(1);
    match case {
        55 => {
            let (_tx, rx) = mpsc::channel();
            let _anchor = libos::clock::Instant::now();
            assert_eq!(recv_deadline::<()>(&rx, limit, false), Err(WaitFailure::ClockRegressed {
                previous: Duration::from_millis(10),
                observed: Duration::from_millis(9),
            }));
        }
        56 => {
            let (tx, rx) = mpsc::channel();
            tx.send(42).unwrap();
            assert_eq!(worker_recv(&rx, &AtomicBool::new(false)), Ok(Some(42)));
        }
        57 => {
            let (_tx, rx) = mpsc::channel();
            assert_eq!(recv_deadline::<()>(&rx, limit, false), Err(WaitFailure::Deadline { waited: limit }));
        }
        _ => unreachable!(),
    }
    1
}
#[wasm_bindgen]
pub fn check_control_sleep_forbidden() {
    let failure = std::panic::catch_unwind(|| {
        libos::thread_facade::sleep_current(std::time::Duration::from_millis(20));
    })
    .expect_err("Control Worker 必须拒绝正时长的公开休眠");
    assert_eq!(
        failure.downcast_ref::<&str>(),
        Some(&"当前宿主线程禁止阻塞休眠"),
    );
}

#[wasm_bindgen]
pub fn boundary(op: u32, facade: bool, count: u32) -> u64 {
    libos::pal_boundary(op, facade, count)
}
#[no_mangle]
pub extern "C" fn wake(count: u32) -> *const u32 {
    // 验证实例只取一次；指针保持到本次页面销毁。
    let samples = if count == 1 {
        libos::pal_cold_queue()
    } else {
        libos::pal_wake(count)
    };
    Box::leak(samples.into_boxed_slice()).as_ptr()
}

#[wasm_bindgen]
pub fn exit_hook(stage: u32) {
    libos::pal_exit_hook(stage);
}
#[wasm_bindgen]
pub fn physical_receipt() {
    libos::pal_physical_receipt();
}

#[wasm_bindgen]
pub fn direct_run() {
    libos::direct_run();
}
#[wasm_bindgen]
pub fn direct_complete() {
    libos::direct_complete();
}

#[wasm_bindgen]
pub fn verify_failure_root(code: u16, id: u64) {
    libos::assert_failure_root(code, id);
}

#[allow(dead_code, unexpected_cfgs)]
#[path = "../../examples/libos_boundary_cost.rs"]
mod clock_queue_deadline;

#[path = "../../../../apps/web-wasm/src/libos_performance_verification/channel_bench.rs"]
mod channel_bench;

#[no_mangle]
pub extern "C" fn channel_batch(op: u32, wrapped: bool, count: u32) -> f64 {
    if op == 4 {
        channel_bench::handoff(wrapped, count) as f64
    } else {
        assert!(matches!(op, 5 | 6));
        (0..count).map(|_| shutdown_sample(wrapped, op == 5) as f64).sum()
    }
}

#[no_mangle]
pub extern "C" fn init_channel_bench() {
    libos::wait::init_wasm_wait(0, 0, 500, 500).unwrap();
}

fn shutdown_sample(wrapped: bool, parked: bool) -> u64 {
    use std::sync::atomic::{AtomicBool, Ordering};
    extern "C" {
        fn probe_current_wait_word() -> usize;
    }
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn probe_check_waiters(first: usize, second: usize, parked: bool);
    }
    // One coordinator per probe memory; shutdown_wake_observed joins both
    // receivers before the next sample. Spin only in the unparked fixture.
    static MAY_RECEIVE: AtomicBool = AtomicBool::new(false);
    MAY_RECEIVE.store(false, Ordering::Relaxed);
    channel_bench::shutdown_wake_observed(
        wrapped,
        move |ready| {
            ready.send(unsafe { probe_current_wait_word() }).unwrap();
            if !parked {
                while !MAY_RECEIVE.load(Ordering::Acquire) {
                    std::hint::spin_loop();
                }
            }
        },
        |[a, b]| unsafe { probe_check_waiters(a, b, parked) },
        || {
            if !parked {
                MAY_RECEIVE.store(true, Ordering::Release);
            }
        },
    )
}

// Keep a real std receiver parked until the entire execution domain exits.
#[no_mangle]
pub extern "C" fn receipt_fault_with_peer() {
    use libos::thread_facade::WorkerHandle;
    use std::sync::mpsc;
    extern "C" { fn probe_current_wait_word() -> usize; }
    #[link(wasm_import_module = "env")]
    extern "C" { fn probe_wait_for_peer(word: usize); }
    let (ready, peer) = mpsc::channel();
    let (_keep_open, blocked) = mpsc::channel::<()>();
    let _handle = WorkerHandle::spawn("blocked-peer".into(), move || {
        ready.send(unsafe { probe_current_wait_word() }).unwrap();
        blocked.recv().unwrap();
    }).unwrap();
    unsafe { probe_wait_for_peer(peer.recv().unwrap()) };
    libos::pal_case(41);
}
