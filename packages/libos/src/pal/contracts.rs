//! 同一组断言运行于独立 Native 进程或全新的共享 WASM 内存。
use super::*;
use std::cell::{Cell, OnceCell};
use std::sync::{
    atomic::{AtomicU32, AtomicU64, Ordering, Ordering::*},
    Arc,
};
use std::time::Duration;

fn spawn(f: impl FnOnce() + Send + 'static) -> <Platform as RawThread>::Handle {
    Platform::spawn(Default::default(), Box::new(f)).unwrap()
}

pub fn pal_case(case: u32) -> u32 {
    match case {
        0 => {
            let word = AtomicU32::new(0);
            assert_eq!(
                Platform::wait32(&word, 1, None),
                Ok(FutexWaitOutcome::ValueMismatch)
            );
            assert_eq!(
                Platform::wait32(&word, 0, Some(Duration::ZERO)),
                Ok(FutexWaitOutcome::TimedOut)
            );
            let start = Platform::now_ns();
            Platform::sleep(Duration::from_millis(2)).unwrap();
            assert!(Platform::now_ns() - start >= 2_000_000);
        }
        1 => {
            struct Flag(Arc<AtomicU32>);
            impl Drop for Flag {
                fn drop(&mut self) {
                    self.0.fetch_add(1, Release);
                }
            }
            thread_local! {
                static FLAG: OnceCell<Flag> = const { OnceCell::new() };
                static COUNTER: Cell<u32> = const { Cell::new(0) };
            }
            let dropped = Arc::new(AtomicU32::new(0));
            let mut last = 0;
            for _ in 0..8 {
                let d = dropped.clone();
                let t = spawn(move || {
                    assert_eq!(COUNTER.replace(73), 0);
                    FLAG.with(|v| assert!(v.set(Flag(d)).is_ok()));
                });
                assert!(t.thread_id() > last);
                last = t.thread_id();
                t.join().unwrap();
            }
            assert_eq!(dropped.load(Acquire), 8);
        }
        2 => {
            let ready = Arc::new(AtomicU32::new(0));
            let child = ready.clone();
            let sleeping = spawn(move || {
                child.store(1, Release);
                Platform::wake_one(&child);
                assert!(matches!(
                    Platform::sleep(Duration::from_secs(60)),
                    Err(SleepFailure::WorldAborted(_))
                ));
            });
            while ready.load(Acquire) == 0 {
                Platform::wait32(&ready, 0, None).unwrap();
            }
            let root = FaultRecord {
                code: FaultCode(23),
                thread_id: u64::MAX,
                cascade: 0,
            };
            Platform::report(root);
            Platform::report(root);
            let expected = FaultRecord { cascade: 1, ..root };
            assert_eq!(Platform::poll(), Some(expected));
            assert!(
                matches!(sleeping.join(), Err(RawJoinFailure::WorldAborted(f)) if f.thread_id == root.thread_id)
            );
            assert!(
                matches!(Platform::spawn(Default::default(), Box::new(|| {})), Err(SpawnFailure::WorldAborted(f)) if f == expected)
            );
        }
        3 => {
            let h = spawn(|| panic!("PAL 合同注入"));
            let id = h.thread_id();
            assert!(matches!(h.join(), Err(RawJoinFailure::Panicked(f)) if f.thread_id == id));
            #[cfg(target_family = "wasm")]
            {
                assert_eq!(
                    Platform::poll(),
                    None,
                    "有 join owner 的 panic 不得升级为整池故障"
                );
                let survivor = spawn(|| {});
                assert!(survivor.join().is_ok(), "本地 panic 后池必须继续执行任务");
            }
        }
        4 => {
            let h = spawn(|| {});
            let id = h.thread_id();
            h.join().unwrap();
            assert!(id > 0);
        }
        5 => {
            assert_eq!(
                Platform::wait32(&AtomicU32::new(0), 0, None),
                Err(WaitForbidden)
            );
            assert_eq!(
                Platform::sleep(Duration::ZERO),
                Err(SleepFailure::Forbidden(WaitForbidden))
            );
        }
        6 => {
            let mut last = 0;
            for batch in 0..63 {
                let count = (1000 - batch * 16).min(16);
                let gate = Arc::new(AtomicU32::new(0));
                let handles: Vec<_> = (0..count)
                    .map(|_| {
                        let gate = gate.clone();
                        spawn(move || {
                            if gate.fetch_add(1, AcqRel) + 1 == count {
                                Platform::wake_all(&gate);
                            }
                            loop {
                                let n = gate.load(Acquire);
                                if n == count {
                                    break;
                                }
                                Platform::wait32(&gate, n, None).unwrap();
                            }
                        })
                    })
                    .collect();
                for h in handles {
                    assert!(h.thread_id() > last);
                    last = h.thread_id();
                    h.join().unwrap();
                }
            }
        }
        20 => futex_value_mismatch_returns_without_blocking(),
        21 => futex_zero_timeout_only_compares(),
        22 => futex_short_timeout_reports_timed_out(),
        23 => test_thread_can_block(),
        24 => clock_is_monotonic_across_threads(),
        25 => clock_sleep_lasts_at_least_duration(),
        26 => thread_runs_entry_and_joins(),
        27 => thread_ids_are_unique_and_increasing(),
        28 => thread_zero_stack_is_structured_error(),
        29 => thread_accepts_minimal_nonzero_stack(),
        30 => thread_successful_join_observes_tls_destruction(),
        31 => self_join(),
        32..=35 => ordered_exit(case >= 34, !case.is_multiple_of(2)),
        36 => interrupt_destructor(),
        37 => concurrent_reports(),
        38 => {
            for requested in [0, usize::MAX] {
                assert!(
                    matches!(Platform::spawn(RawThreadConfig {name: None, stack_size: Some(requested)}, Box::new(||{})),
                    Err(SpawnFailure::InvalidStackSize {requested: seen}) if seen == requested)
                );
            }
        }
        39 => {
            assert!(matches!(
                Platform::spawn(Default::default(), Box::new(|| {})),
                Err(SpawnFailure::SubmissionFailed { detail, truncated: false })
                    if detail.contains("pal_submit") && detail.contains("注入：同步提交被拒绝")
            ));
            spawn(|| {}).join().unwrap();
        }
        40 => assert!(matches!(
            Platform::spawn(Default::default(), Box::new(|| {})),
            Err(SpawnFailure::PoolNotInitialized)
        )),
        41..=43 => {
            let target = spawn(|| {});
            let id = target.thread_id();
            let root = FaultRecord {
                code: FaultCode(if case == 43 { 3 } else { 2 }),
                thread_id: id,
                cascade: 0,
            };
            assert_eq!(target.join(), Err(RawJoinFailure::WorldAborted(root)));
            assert_eq!(Platform::poll(), Some(root));
        }
        44 => {
            let target = spawn(|| {
                #[cfg(target_arch = "wasm32")]
                core::arch::wasm32::unreachable()
            });
            let id = target.thread_id();
            assert!(matches!(target.join(), Err(RawJoinFailure::Trapped(f)) if f.thread_id == id));
        }
        45 => {
            let first = FaultRecord {
                code: FaultCode(19),
                thread_id: u64::MAX,
                cascade: 0,
            };
            PAUSE_AT.store(4, Release);
            let h = spawn(move || Platform::report(first));
            wait(&EXIT_GATE, 1);
            Platform::report(FaultRecord {
                thread_id: 6,
                ..first
            });
            assert_eq!(
                Platform::poll(),
                Some(FaultRecord {
                    cascade: 1,
                    ..first
                })
            );
            EXIT_GATE.store(2, Release);
            Platform::wake_one(&EXIT_GATE);
            drop(h);
        }
        46 => {
            let started = Arc::new(AtomicU32::new(0));
            let flag = started.clone();
            let h = spawn(move || {
                wait(&flag, 1);
                panic!("后到的本地 panic");
            });
            let original = FaultRecord {
                code: FaultCode(77),
                thread_id: u64::MAX,
                cascade: 0,
            };
            Platform::report(original);
            started.store(1, Release);
            Platform::wake_one(&started);
            while Platform::poll().unwrap().cascade == 0 {
                Platform::yield_now();
            }
            assert!(matches!(h.join(), Err(RawJoinFailure::Panicked(_))));
            assert_eq!(
                Platform::poll(),
                Some(FaultRecord {
                    cascade: 1,
                    ..original
                })
            );
        }
        #[cfg(target_arch = "wasm32")]
        53 | 54 => {
            use crate::thread_facade::{JoinFailure, WorkerHandle};
            // 53 阻塞在 stamp 之后，54 阻塞在 STAMPING 写入之后。
            PAUSE_AT.store(if case == 53 { 2 } else { 5 }, Release);
            let target = WorkerHandle::spawn("physical-exit".into(), || 42).unwrap();
            wait(&EXIT_GATE, 1);
            let root = FaultRecord {
                code: FaultCode(18),
                thread_id: 42,
                cascade: 0,
            };
            Platform::report(root);
            let joined = target.join();
            assert_eq!(PHYSICAL.load(Acquire), 0);
            EXIT_GATE.store(2, Release);
            Platform::wake_one(&EXIT_GATE);
            assert!(matches!(joined, Err(JoinFailure::Transport(_))));
            assert_eq!(Platform::poll(), Some(root));
        }
        #[cfg(target_arch = "wasm32")]
        59 | 60 => fault_during_stamp(case == 59),
        #[cfg(target_arch = "wasm32")]
        61 | 64 => control_lost_during_report(case == 61),
        #[cfg(target_arch = "wasm32")]
        62 => worker_startup_receipt(),
        #[cfg(target_arch = "wasm32")]
        63 => {
            use crate::thread_facade::{
                JoinFailureClass, WorkerDeath, WorkerDeathKind, WorkerHandle,
            };

            let task = WorkerHandle::<()>::spawn("hard-trap".into(), || {
                core::arch::wasm32::unreachable();
            })
            .unwrap();
            assert_eq!(
                task.join().unwrap_err().class(),
                JoinFailureClass::WorkerDied(WorkerDeath::new(WorkerDeathKind::HardTrap, 4)),
            );
        }
        #[cfg(target_arch = "wasm32")]
        65 | 66 => startup_fault_order(case == 66),
        47 => interrupt_two_joiners(),
        #[cfg(target_arch = "wasm32")]
        48 | 49 => {
            let (ready, started) = std::sync::mpsc::sync_channel(0);
            let (_hold_open, blocked) = std::sync::mpsc::channel::<()>();
            let _blocked_worker = spawn(move || {
                ready.send(()).unwrap();
                blocked.recv().unwrap();
            });
            started.recv().unwrap();
            let _receipt_target = spawn(|| {});
            loop {
                Platform::sleep(Duration::from_secs(60)).ok();
                if Platform::poll().is_some() {
                    break;
                }
            }
        }
        50 => public_handle_contract(),
        51 => {
            let gate = Arc::new(std::sync::Barrier::new(8));
            let handles: Vec<_> = (0..8)
                .map(|_| {
                    let gate = gate.clone();
                    spawn(move || {
                        gate.wait();
                        let mut previous = crate::clock::Instant::now();
                        for _ in 0..4096 {
                            let current = crate::clock::Instant::now();
                            assert!(current >= previous);
                            previous = current;
                        }
                    })
                })
                .collect();
            for handle in handles {
                handle.join().unwrap();
            }
        }
        _ => panic!("未知的 PAL 合同"),
    }
    1
}

pub(super) fn futex_value_mismatch_returns_without_blocking() {
    let word = AtomicU32::new(1);
    let outcome = Platform::wait32(&word, 0, Some(Duration::from_secs(2))).expect("测试线程可阻塞");
    assert_eq!(outcome, FutexWaitOutcome::ValueMismatch);
}

pub(super) fn futex_zero_timeout_only_compares() {
    let word = AtomicU32::new(0);
    let outcome = Platform::wait32(&word, 0, Some(Duration::ZERO)).expect("测试线程可阻塞");
    assert_eq!(outcome, FutexWaitOutcome::TimedOut);
    let mismatch = Platform::wait32(&word, 1, Some(Duration::ZERO)).expect("测试线程可阻塞");
    assert_eq!(mismatch, FutexWaitOutcome::ValueMismatch);
}

pub(super) fn futex_short_timeout_reports_timed_out() {
    let word = AtomicU32::new(0);
    let start = Platform::now_ns();
    let outcome = Platform::wait32(&word, 0, Some(Duration::from_millis(20))).expect("可阻塞");
    assert_eq!(outcome, FutexWaitOutcome::TimedOut);
    assert!(Platform::now_ns() - start >= 20_000_000, "超时不得提前返回");
}

pub(super) fn test_thread_can_block() {
    assert!(Platform::can_block_current_thread());
}

pub(super) fn clock_is_monotonic_across_threads() {
    let published = Arc::new(AtomicU64::new(0));
    let writer = Arc::clone(&published);
    spawn(move || writer.store(Platform::now_ns(), Ordering::Release))
        .join()
        .expect("写入线程应正常结束");
    let t1 = published.load(Ordering::Acquire);
    assert!(Platform::now_ns() >= t1, "跨线程因果单调被破坏");
}

pub(super) fn clock_sleep_lasts_at_least_duration() {
    let start = Platform::now_ns();
    Platform::sleep(Duration::from_millis(15)).expect("测试线程可休眠");
    assert!(Platform::now_ns() - start >= 15_000_000);
}

pub(super) fn thread_runs_entry_and_joins() {
    let ran = Arc::new(AtomicU32::new(0));
    let flag = Arc::clone(&ran);
    let handle = spawn(move || {
        flag.store(7, Ordering::Release);
    });
    handle.join().expect("应正常结束");
    assert_eq!(ran.load(Ordering::Acquire), 7);
}

pub(super) fn thread_ids_are_unique_and_increasing() {
    let a = spawn(|| {});
    let b = spawn(|| {});
    assert!(b.thread_id() > a.thread_id(), "线程编号必须严格递增");
    a.join().expect("a");
    b.join().expect("b");
}

pub(super) fn thread_zero_stack_is_structured_error() {
    let config = RawThreadConfig {
        name: None,
        stack_size: Some(0),
    };
    let result = Platform::spawn(config, Box::new(|| {}));
    assert!(matches!(
        result,
        Err(SpawnFailure::InvalidStackSize { requested: 0 })
    ));
}

pub(super) fn thread_accepts_minimal_nonzero_stack() {
    Platform::spawn(
        RawThreadConfig {
            name: None,
            stack_size: Some(1),
        },
        Box::new(|| {}),
    )
    .expect("Builder 应接收 1 字节并提升到宿主最小栈")
    .join()
    .expect("最小栈线程应正常结束");
}

pub(super) fn thread_successful_join_observes_tls_destruction() {
    struct FlagOnDrop(Arc<AtomicU32>);
    impl Drop for FlagOnDrop {
        fn drop(&mut self) {
            self.0.store(1, Ordering::Release);
        }
    }
    thread_local! {
        static FLAG: std::cell::OnceCell<FlagOnDrop> = const { std::cell::OnceCell::new() };
    }
    let done = Arc::new(AtomicU32::new(0));
    let thread_flag = Arc::clone(&done);
    spawn(move || FLAG.with(|flag| assert!(flag.set(FlagOnDrop(thread_flag)).is_ok())))
        .join()
        .expect("线程应该正常完成");
    assert_eq!(
        done.load(Ordering::Acquire),
        1,
        "join 成功时 TLS 析构已完成"
    );
}

pub(super) fn assert_join_order(
    result: Result<(), RawJoinFailure>,
    fault_first: bool,
    root: FaultRecord,
) {
    let expected = if fault_first {
        Err(RawJoinFailure::WorldAborted(root))
    } else {
        Ok(())
    };
    assert_eq!(result, expected);
}

pub(super) fn self_join() {
    let (tx, rx) = std::sync::mpsc::channel::<<Platform as RawThread>::Handle>();
    let (done, result) = std::sync::mpsc::channel();
    let h = spawn(move || {
        let own = rx.recv().unwrap();
        done.send(own.join()).unwrap();
    });
    assert!(tx.send(h).is_ok());
    assert_eq!(result.recv().unwrap(), Err(RawJoinFailure::SelfJoin));
}

fn wait(word: &AtomicU32, expected: u32) {
    loop {
        let n = word.load(Acquire);
        if n >= expected {
            return;
        }
        Platform::wait32(word, n, None).unwrap();
    }
}

static EXIT_GATE: AtomicU32 = AtomicU32::new(0);
static PAUSE_AT: AtomicU32 = AtomicU32::new(0);

pub fn exit_hook(stage: u32) {
    if PAUSE_AT.load(Acquire) == stage {
        EXIT_GATE.store(1, Release);
        Platform::wake_one(&EXIT_GATE);
        wait(&EXIT_GATE, 2);
    }
}

fn ordered_exit(after_marker: bool, release_first: bool) {
    PAUSE_AT.store(if after_marker { 2 } else { 1 }, Release);
    let target = spawn(|| {});
    wait(&EXIT_GATE, 1);
    let root = FaultRecord {
        code: FaultCode(u16::MAX),
        thread_id: 0,
        cascade: 0,
    };
    Platform::report(root);
    let release = || {
        EXIT_GATE.store(2, Release);
        Platform::wake_one(&EXIT_GATE);
    };
    if release_first {
        release();
        // 第 3 阶段在工作栈确实释放后由 Control Worker 确认。
        wait(&PHYSICAL, 1);
    }
    assert_join_order(target.join(), !after_marker, root);
    if !release_first {
        release();
    }
}
#[cfg(target_arch = "wasm32")]
fn fault_during_stamp(join_first: bool) {
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn probe_wait_for_peer(word: *mut u32);
    }

    PAUSE_AT.store(6, Release);
    let target = spawn(|| {});
    wait(&EXIT_GATE, 1);
    let root = FaultRecord {
        code: FaultCode(18),
        thread_id: 42,
        cascade: 0,
    };
    let release = || {
        EXIT_GATE.store(2, Release);
        Platform::wake_all(&EXIT_GATE);
    };
    if join_first {
        let word = target.probe_wait_word();
        let (tx, rx) = std::sync::mpsc::channel();
        let _joiner = spawn(move || {
            tx.send(target.join()).unwrap();
            wait(&EXIT_GATE, 2);
        });
        // 地址在目标执行引用释放前有效。测试探针只观察 futex 等待者，不发通知。
        unsafe { probe_wait_for_peer(word) };
        Platform::report(root);
        assert_eq!(rx.recv().unwrap(), Err(RawJoinFailure::WorldAborted(root)));
        assert_eq!(PHYSICAL.load(Acquire), 0);
        release();
    } else {
        Platform::report(root);
        release();
        wait(&PHYSICAL, 1);
        assert_eq!(target.join(), Err(RawJoinFailure::WorldAborted(root)));
    }
}

#[cfg(target_arch = "wasm32")]
fn control_lost_during_report(joiner: bool) {
    #[link(wasm_import_module = "env")]
    extern "C" {
        fn probe_control_gap(wait_word: *mut u32, report_gate: *mut u32, root_published: *mut u32);
    }
    PAUSE_AT.store(4, Release);
    let root = FaultRecord {
        code: FaultCode(19),
        thread_id: 42,
        cascade: 0,
    };
    let gate = Arc::new(AtomicU32::new(0));
    let reporter_gate = gate.clone();
    let _reporter = spawn(move || {
        wait(&reporter_gate, 1);
        Platform::report(root);
    });
    let target = joiner.then(|| spawn(|| wait(&EXIT_GATE, 2)));
    let word = target
        .as_ref()
        .map_or_else(super::wasm_pool::probe_fault_word, |target| {
            target.probe_wait_word()
        });
    // Control 在实际 wait32 入队后放行报告者，在其发布 ROOT 后强制退场。
    unsafe { probe_control_gap(word, gate.as_ptr(), EXIT_GATE.as_ptr()) };
    if let Some(target) = target {
        assert_eq!(target.join(), Err(RawJoinFailure::WorldAborted(root)));
    } else {
        assert_eq!(
            Platform::wait_while_healthy(Some(Duration::from_secs(60))),
            Ok(FutexWaitOutcome::Woken)
        );
        assert_eq!(Platform::poll(), Some(root));
    }
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn probe_release_ready();
}

#[cfg(target_arch = "wasm32")]
fn worker_startup_receipt() {
    use crate::thread_facade::WorkerHandle;
    use std::sync::atomic::AtomicBool;

    let ran = Arc::new(AtomicBool::new(false));
    let entered = ran.clone();
    let handle = Platform::submit(
        RawThreadConfig {
            name: Some("late-ready".into()),
            stack_size: None,
        },
        Box::new(move || entered.store(true, Release)),
        true,
    )
    .unwrap();
    let error = handle.wait_ready(Duration::from_millis(20)).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
    drop(handle);
    unsafe { probe_release_ready() };
    wait(&PHYSICAL, 1);
    assert!(!ran.load(Acquire), "超时返回后的任务不可进入业务闭包");

    let worker = WorkerHandle::spawn_ready("confirmed-ready".into(), || 42).unwrap();
    assert_eq!(worker.join().unwrap(), 42);
}

#[cfg(target_arch = "wasm32")]
static RUN_READY_BEFORE_CANCEL: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(target_arch = "wasm32")]
pub(super) fn ready_cancel_hook() {
    if RUN_READY_BEFORE_CANCEL.swap(false, AcqRel) {
        // 等目标在赢得 READY 后发布自己的 panic，再恢复持有旧快照的等待者。
        unsafe { probe_release_ready() };
        while Platform::poll().unwrap().cascade == 0 {
            Platform::yield_now();
        }
    }
}

#[cfg(target_arch = "wasm32")]
fn startup_fault_order(ready_wins: bool) {
    PAUSE_AT.store(4, Release);
    RUN_READY_BEFORE_CANCEL.store(ready_wins, Release);
    let root = FaultRecord {
        code: FaultCode(19),
        thread_id: 42,
        cascade: 0,
    };
    let report = Arc::new(AtomicU32::new(0));
    let report_gate = report.clone();
    let _reporter = spawn(move || {
        wait(&report_gate, 1);
        Platform::report(root);
    });
    let ran = Arc::new(AtomicU32::new(0));
    let entered = ran.clone();
    let target = Platform::submit(
        RawThreadConfig {
            name: Some("late-ready".into()),
            stack_size: None,
        },
        Box::new(move || {
            entered.store(1, Release);
            if ready_wins {
                panic!("READY 已确认后任务立即失败");
            }
        }),
        true,
    )
    .unwrap();

    report.store(1, Release);
    Platform::wake_one(&report);
    wait(&EXIT_GATE, 1);
    let result = target.wait_ready(Duration::from_secs(10));
    if !ready_wins {
        unsafe { probe_release_ready() };
        wait(&PHYSICAL, 1);
    }
    EXIT_GATE.store(2, Release);
    Platform::wake_all(&EXIT_GATE);

    if ready_wins {
        result.unwrap();
        assert!(matches!(target.join(), Err(RawJoinFailure::Panicked(_))));
        assert_eq!(ran.load(Acquire), 1);
        assert!(
            !RUN_READY_BEFORE_CANCEL.load(Acquire),
            "等待方未消费旧快照钩子"
        );
    } else {
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Worker 启动时故障域已终止"));
        assert_eq!(ran.load(Acquire), 0);
    }
}

static PHYSICAL: AtomicU32 = AtomicU32::new(0);
pub fn physical_receipt() {
    PHYSICAL.store(1, Release);
    Platform::wake_one(&PHYSICAL);
}

fn interrupt_destructor() {
    struct Gated;
    impl Drop for Gated {
        fn drop(&mut self) {
            exit_hook(3);
        }
    }
    thread_local! {static GATE: OnceCell<Gated> = const { OnceCell::new() };}
    PAUSE_AT.store(3, Release);
    let target = spawn(|| GATE.with(|g| assert!(g.set(Gated).is_ok())));
    wait(&EXIT_GATE, 1);
    let root = FaultRecord {
        code: FaultCode(18),
        thread_id: 42,
        cascade: 0,
    };
    Platform::report(root);
    assert_eq!(target.join(), Err(RawJoinFailure::WorldAborted(root)));
    EXIT_GATE.store(2, Release);
    Platform::wake_one(&EXIT_GATE);
}

fn concurrent_reports() {
    let gate = Arc::new(AtomicU32::new(0));
    let finished = Arc::new(AtomicU32::new(0));
    let mut handles = Vec::new();
    for i in 0..32 {
        let gate = gate.clone();
        let finished = finished.clone();
        handles.push(spawn(move || {
            wait(&gate, 1);
            Platform::report(FaultRecord {
                code: FaultCode(i % 4),
                thread_id: u64::from(i),
                cascade: u32::MAX,
            });
            finished.fetch_add(1, AcqRel);
            Platform::wake_one(&finished);
        }));
    }
    gate.store(1, Release);
    Platform::wake_all(&gate);
    wait(&finished, 32);
    let root = Platform::poll().unwrap();
    assert!(root.thread_id < 32);
    assert_eq!(u64::from(root.code.0), root.thread_id % 4);
    assert_eq!(root.cascade, 31);
    for h in handles {
        let _ = h.join();
    }
}

pub fn assert_failure_root(code: u16, thread_id: u64) {
    assert_eq!(
        Platform::poll(),
        Some(FaultRecord {
            code: FaultCode(code),
            thread_id,
            cascade: 0
        })
    );
}

pub(super) fn interrupt_two_joiners() {
    let gate = Arc::new(AtomicU32::new(0));
    let entered = Arc::new(AtomicU32::new(0));
    let joining = Arc::new(AtomicU32::new(0));
    let interrupted = Arc::new(AtomicU32::new(0));
    let root = FaultRecord {
        code: FaultCode(17),
        thread_id: 22,
        cascade: 0,
    };
    let mut joiners = Vec::new();
    for _ in 0..2 {
        let (started, release) = (entered.clone(), gate.clone());
        let target = spawn(move || {
            started.fetch_add(1, AcqRel);
            Platform::wake_one(&started);
            wait(&release, 1);
        });
        let (joining, interrupted) = (joining.clone(), interrupted.clone());
        joiners.push(spawn(move || {
            joining.fetch_add(1, AcqRel);
            Platform::wake_one(&joining);
            assert_join_order(target.join(), true, root);
            interrupted.fetch_add(1, AcqRel);
            Platform::wake_one(&interrupted);
        }));
    }
    wait(&entered, 2);
    wait(&joining, 2);
    Platform::sleep(Duration::from_millis(2)).unwrap();
    Platform::report(root);
    wait(&interrupted, 2);
    gate.store(1, Release);
    Platform::wake_all(&gate);
    for joiner in joiners {
        drop(joiner);
    }
}

pub(super) use crate::thread_facade::public_handle_contract;
