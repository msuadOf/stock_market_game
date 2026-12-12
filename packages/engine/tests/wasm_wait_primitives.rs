//! W2 wasm 收件纯机制合同；独立运行不代表 engine 或浏览器整链通过。

#[path = "../../libos/src/wait/coordinator.rs"]
mod coordinator;
#[path = "../../libos/src/pal/wasm_mechanism.rs"]
mod wasm_wait;

use coordinator::{coordinator_channel, CoordinatorEpoch};

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;
use wasm_wait::{
    recv_coordinator, recv_coordinator_notified, WaitConfig, WaitFailure, WaitRuntime,
};

type SleepHook<'a> = Box<dyn FnMut(Duration) + 'a>;
type DuringSleep<'a> = (Duration, SleepHook<'a>);
type HostCheck<'a> = Box<dyn FnMut(usize) -> bool + 'a>;

const COORDINATOR_SOURCE: &str = include_str!("../../libos/src/wait/coordinator.rs");

fn coordinator_sender_drop_body() -> String {
    let impl_start = COORDINATOR_SOURCE
        .find("impl<T> Drop for CoordinatorSender<T>")
        .expect("CoordinatorSender 必须实现 Drop");
    let fn_start = COORDINATOR_SOURCE[impl_start..]
        .find("fn drop(&mut self)")
        .expect("CoordinatorSender Drop 必须包含 drop 方法");
    let body_start = impl_start + fn_start + "fn drop(&mut self)".len();
    let open = COORDINATOR_SOURCE[body_start..]
        .find('{')
        .expect("CoordinatorSender::drop 必须包含函数体");
    let open = body_start + open;
    let mut depth = 0usize;
    for (offset, ch) in COORDINATOR_SOURCE[open..].char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return COORDINATOR_SOURCE[open + 1..open + offset].to_owned();
                }
            }
            _ => {}
        }
    }
    panic!("CoordinatorSender::drop 函数体缺少结束大括号");
}

fn drop_releases_inner_before_notify(body: &str) -> bool {
    let (Some(inner), Some(notify)) = (
        body.find("drop(self.inner.take())"),
        body.find("self.epoch.notify()"),
    ) else {
        return false;
    };
    inner < notify
}

fn recv_worker<T, R: WaitRuntime>(
    rx: &Receiver<T>,
    shutdown: &AtomicBool,
    config: &WaitConfig,
    runtime: &R,
) -> Result<Option<T>, WaitFailure> {
    wasm_wait::recv_worker(rx, shutdown, config, config.spin(), runtime)
}

fn us(value: u64) -> Duration {
    Duration::from_micros(value)
}
fn config() -> WaitConfig {
    WaitConfig::new(us(2), us(4), us(1), us(3)).unwrap()
}

struct FakeRuntime<'a> {
    now: Cell<Duration>,
    sleeps: RefCell<Vec<Duration>>,
    spins: Cell<usize>,
    abort: Cell<bool>,
    after_sleep: RefCell<Option<Box<dyn FnMut() + 'a>>>,
    during_sleep: RefCell<Option<DuringSleep<'a>>>,
    clock_samples: RefCell<Option<VecDeque<Duration>>>,
    host_checks: Cell<usize>,
    on_host_check: RefCell<Option<HostCheck<'a>>>,
    overshoot: Duration,
    abort_after_sleep: bool,
    rewind_after_sleep: Option<Duration>,
    abort_after_wait32: bool,
    rewind_after_wait32: Option<Duration>,
    waits32: RefCell<Vec<(u32, Duration)>>,
    on_wait32: RefCell<Option<Box<dyn FnOnce() + 'a>>>,
}

impl Default for FakeRuntime<'_> {
    fn default() -> Self {
        Self {
            now: Cell::new(Duration::ZERO),
            sleeps: RefCell::new(Vec::new()),
            spins: Cell::new(0),
            abort: Cell::new(false),
            after_sleep: RefCell::new(None),
            during_sleep: RefCell::new(None),
            clock_samples: RefCell::new(None),
            host_checks: Cell::new(0),
            on_host_check: RefCell::new(None),
            overshoot: Duration::ZERO,
            abort_after_sleep: false,
            rewind_after_sleep: None,
            abort_after_wait32: false,
            rewind_after_wait32: None,
            waits32: RefCell::new(Vec::new()),
            on_wait32: RefCell::new(None),
        }
    }
}
impl WaitRuntime for FakeRuntime<'_> {
    fn now(&self) -> Duration {
        match self.clock_samples.borrow_mut().as_mut() {
            Some(samples) => samples.pop_front().expect("clock fixture 的样本不足"),
            None => self.now.get(),
        }
    }
    fn sleep(&self, duration: Duration) {
        self.sleeps.borrow_mut().push(duration);
        let started = self.now.get();
        if let Some((offset, mut action)) = self.during_sleep.borrow_mut().take() {
            assert!(offset < duration, "测试事件应明确定在唤醒前");
            self.now.set(started + offset);
            action(self.now.get());
        }
        self.now.set(started + duration + self.overshoot);
        if self.abort_after_sleep {
            self.abort.set(true);
        }
        if let Some(now) = self.rewind_after_sleep {
            self.now.set(now);
        }
        if let Some(action) = self.after_sleep.borrow_mut().as_mut() {
            action();
        }
    }
    fn wait32(&self, atom: &AtomicU32, expected: u32, timeout: Duration) {
        self.waits32.borrow_mut().push((expected, timeout));
        if atom.load(Ordering::Acquire) != expected {
            return;
        }
        if let Some(action) = self.on_wait32.borrow_mut().take() {
            action();
        }
        atom.fetch_add(1, Ordering::SeqCst);
        self.now.set(self.now.get() + timeout);
        if self.abort_after_wait32 {
            self.abort.set(true);
        }
        if let Some(now) = self.rewind_after_wait32 {
            self.now.set(now);
        }
    }
    fn spin(&self) {
        self.spins.set(self.spins.get() + 1);
        self.now.set(self.now.get() + us(1));
    }
    fn host_aborted(&self) -> bool {
        let checks = self.host_checks.get() + 1;
        self.host_checks.set(checks);
        let injected = self
            .on_host_check
            .borrow_mut()
            .as_mut()
            .is_some_and(|action| action(checks));
        self.abort.get() || injected
    }
}

#[test]
fn coordinator_preserves_fifo_before_disconnection() {
    let (tx, rx) = channel();
    tx.send(11).unwrap();
    tx.send(22).unwrap();
    drop(tx);
    let runtime = FakeRuntime::default();
    assert_eq!(
        recv_coordinator(&rx, us(5), &config(), false, &runtime),
        Ok(11)
    );
    assert_eq!(
        recv_coordinator(&rx, us(5), &config(), false, &runtime),
        Ok(22)
    );
    assert_eq!(
        recv_coordinator(&rx, us(5), &config(), false, &runtime),
        Err(WaitFailure::Disconnected)
    );
    assert!(runtime.sleeps.borrow().is_empty());
}

#[test]
fn coordinator_uses_coarse_slice_and_remaining_deadline() {
    let (_tx, rx) = channel::<()>();
    let runtime = FakeRuntime::default();
    assert_eq!(
        recv_coordinator(&rx, us(8), &config(), true, &runtime),
        Err(WaitFailure::Deadline { waited: us(8) })
    );
    assert_eq!(*runtime.sleeps.borrow(), [us(3), us(3), us(2)]);
}

#[test]
fn oversleep_empty_channel_reports_actual_wait() {
    let (_tx, rx) = channel::<()>();
    let runtime = FakeRuntime {
        overshoot: us(4),
        ..FakeRuntime::default()
    };
    assert_eq!(
        recv_coordinator(&rx, us(3), &config(), false, &runtime),
        Err(WaitFailure::Deadline { waited: us(5) })
    );
}

#[test]
fn worker_permanent_shutdown_does_not_process_buffered_message() {
    let (tx, rx) = channel();
    tx.send(9).unwrap();
    assert_eq!(
        recv_worker(
            &rx,
            &AtomicBool::new(true),
            &config(),
            &FakeRuntime::default()
        ),
        Ok(None)
    );
    assert_eq!(rx.try_recv().unwrap(), 9);
}

#[test]
fn worker_hot_spin_and_quiet_sleep_use_separate_budgets() {
    let (tx, rx) = channel();
    let runtime = FakeRuntime::default();
    *runtime.after_sleep.borrow_mut() = Some(Box::new(move || tx.send(6).unwrap()));
    assert_eq!(
        recv_worker(&rx, &AtomicBool::new(false), &config(), &runtime),
        Ok(Some(6))
    );
    assert_eq!(runtime.spins.get(), 2);
    assert_eq!(*runtime.sleeps.borrow(), [us(1)]);
}

#[test]
fn zero_poll_slices_are_rejected_explicitly() {
    assert!(WaitConfig::new(us(0), us(0), us(0), us(1)).is_err());
    assert!(WaitConfig::new(us(0), us(0), us(1), us(0)).is_err());
    assert!(WaitConfig::new(us(0), us(0), us(1), us(1)).is_ok());
}

#[test]
fn host_abort_has_priority_over_simultaneous_permanent_shutdown() {
    let (tx, rx) = channel();
    tx.send(9).unwrap();
    let runtime = FakeRuntime::default();
    runtime.abort.set(true);
    assert_eq!(
        recv_worker(&rx, &AtomicBool::new(true), &config(), &runtime),
        Err(WaitFailure::HostAborted)
    );
    assert_eq!(rx.try_recv().unwrap(), 9);
}

#[test]
fn coordinator_observes_abort_during_slice() {
    let (_tx, rx) = channel::<()>();
    let runtime = FakeRuntime {
        abort_after_sleep: true,
        ..FakeRuntime::default()
    };
    assert_eq!(
        recv_coordinator(&rx, us(9), &config(), false, &runtime),
        Err(WaitFailure::HostAborted)
    );
    assert_eq!(*runtime.sleeps.borrow(), [us(1)]);
}

#[test]
fn clock_regression_is_explicit() {
    let (_tx, rx) = channel::<()>();
    let runtime = FakeRuntime {
        rewind_after_sleep: Some(us(7)),
        ..FakeRuntime::default()
    };
    runtime.now.set(us(8));
    assert_eq!(
        recv_coordinator(&rx, us(9), &config(), false, &runtime),
        Err(WaitFailure::ClockRegressed {
            previous: us(8),
            observed: us(7)
        })
    );
}

#[test]
fn zero_deadline_polls_buffered_empty_and_disconnected_queue_without_sleep() {
    let (tx, rx) = channel();
    tx.send(7).unwrap();
    let runtime = FakeRuntime::default();
    assert_eq!(
        recv_coordinator(&rx, us(0), &config(), false, &runtime),
        Ok(7)
    );
    assert_eq!(
        recv_coordinator(&rx, us(0), &config(), false, &runtime),
        Err(WaitFailure::Deadline { waited: us(0) })
    );
    drop(tx);
    assert_eq!(
        recv_coordinator(&rx, us(0), &config(), false, &runtime),
        Err(WaitFailure::Disconnected)
    );
    assert!(runtime.sleeps.borrow().is_empty());
}

// 超时限制空队列的等待，不把超时判定点已可见的数据/断连抹成超时。
#[test]
fn coordinator_delivers_message_observable_at_deadline_decision() {
    for overshoot in [us(0), us(4)] {
        let (tx, rx) = channel();
        let runtime = FakeRuntime {
            overshoot,
            after_sleep: RefCell::new(Some(Box::new(move || tx.send(45).unwrap()))),
            ..FakeRuntime::default()
        };
        assert_eq!(
            recv_coordinator(&rx, us(1), &config(), false, &runtime),
            Ok(45)
        );
        assert!(rx.try_recv().is_err(), "同一个值只能交付一次");
    }
}

#[test]
fn coordinator_delivers_when_receiver_resumes_after_predeadline_publication() {
    let (tx, rx) = channel();
    let runtime = FakeRuntime {
        during_sleep: RefCell::new(Some((
            us(3),
            Box::new(move |at| {
                assert_eq!(at, us(3));
                tx.send(48).unwrap();
            }),
        ))),
        overshoot: us(2),
        ..FakeRuntime::default()
    };
    let cfg = WaitConfig::new(us(0), us(0), us(5), us(5)).unwrap();
    assert_eq!(recv_coordinator(&rx, us(5), &cfg, false, &runtime), Ok(48));
    assert_eq!(runtime.now.get(), us(7));
    assert_eq!(*runtime.sleeps.borrow(), [us(5)]);
}

#[test]
fn coordinator_reports_disconnect_observable_at_deadline_decision() {
    let (tx, rx) = channel::<()>();
    let mut sender = Some(tx);
    let runtime = FakeRuntime {
        after_sleep: RefCell::new(Some(Box::new(move || drop(sender.take())))),
        ..FakeRuntime::default()
    };
    assert_eq!(
        recv_coordinator(&rx, us(1), &config(), false, &runtime),
        Err(WaitFailure::Disconnected)
    );
}

#[test]
fn coordinator_timeout_does_not_consume_a_message_published_after_decision() {
    let (tx, rx) = channel();
    let runtime = FakeRuntime::default();
    assert_eq!(
        recv_coordinator(&rx, us(1), &config(), false, &runtime),
        Err(WaitFailure::Deadline { waited: us(1) })
    );
    tx.send(46).unwrap();
    assert_eq!(
        recv_coordinator(&rx, us(0), &config(), false, &runtime),
        Ok(46)
    );
}

#[test]
fn coordinator_host_abort_still_wins_when_message_is_observable_at_deadline() {
    let (tx, rx) = channel();
    let runtime = FakeRuntime {
        abort_after_sleep: true,
        after_sleep: RefCell::new(Some(Box::new(move || tx.send(47).unwrap()))),
        ..FakeRuntime::default()
    };
    assert_eq!(
        recv_coordinator(&rx, us(1), &config(), false, &runtime),
        Err(WaitFailure::HostAborted)
    );
    assert_eq!(rx.try_recv(), Ok(47));
}

#[test]
fn fake_runtime_wait32_expected_mismatch_returns_without_hook_or_clock_advance() {
    let atom = AtomicU32::new(1);
    let hook_called = AtomicBool::new(false);
    let runtime = FakeRuntime::default();
    *runtime.on_wait32.borrow_mut() = Some(Box::new(|| {
        hook_called.store(true, Ordering::SeqCst);
    }));

    runtime.wait32(&atom, 0, us(9));

    assert_eq!(*runtime.waits32.borrow(), [(0, us(9))]);
    assert!(!hook_called.load(Ordering::SeqCst));
    assert_eq!(runtime.now.get(), Duration::ZERO);
    assert_eq!(atom.load(Ordering::Acquire), 1);
}

#[test]
fn coordinator_empty_channel_uses_wait32_once() {
    let (_tx, rx) = channel::<()>();
    let epoch = CoordinatorEpoch::default();
    let runtime = FakeRuntime::default();
    assert_eq!(
        recv_coordinator_notified(&rx, &epoch.0, us(1), &config(), false, &runtime),
        Err(WaitFailure::Deadline { waited: us(1) })
    );
    assert_eq!(*runtime.waits32.borrow(), [(0, us(1))]);
    assert!(runtime.sleeps.borrow().is_empty());
}

#[test]
fn coordinator_wait32_uses_min_slice_and_remaining_deadline() {
    for (coarse, expected) in [
        (false, vec![us(1), us(1), us(1), us(1), us(1)]),
        // 首个 coarse 等待推进到 3µs 后只剩 2µs，不能再等待完整 3µs。
        (true, vec![us(3), us(2)]),
    ] {
        let (_tx, rx) = channel::<()>();
        let epoch = CoordinatorEpoch::default();
        let runtime = FakeRuntime::default();
        assert_eq!(
            recv_coordinator_notified(&rx, &epoch.0, us(5), &config(), coarse, &runtime),
            Err(WaitFailure::Deadline { waited: us(5) })
        );
        let waits = runtime.waits32.borrow();
        let durations: Vec<_> = waits.iter().map(|(_, duration)| *duration).collect();
        assert_eq!(durations, expected);
        assert!(runtime.sleeps.borrow().is_empty());
    }
}

#[test]
fn coordinator_wait32_publication_ends_receive_before_timeout() {
    let (tx, rx) = coordinator_channel();
    let runtime = FakeRuntime::default();
    *runtime.on_wait32.borrow_mut() = Some(Box::new(move || tx.send(52).unwrap()));
    assert_eq!(
        recv_coordinator_notified(&rx.inner, &rx.epoch.0, us(9), &config(), false, &runtime),
        Ok(52)
    );
    assert_eq!(runtime.now.get(), us(1), "发送须发生在等待推进时钟之前");
    assert_eq!(*runtime.waits32.borrow(), [(0, us(1))]);
}

#[test]
fn coordinator_notified_observes_abort_during_wait32() {
    let (_tx, rx) = channel::<()>();
    let epoch = CoordinatorEpoch::default();
    let runtime = FakeRuntime {
        abort_after_wait32: true,
        ..FakeRuntime::default()
    };
    assert_eq!(
        recv_coordinator_notified(&rx, &epoch.0, us(9), &config(), false, &runtime),
        Err(WaitFailure::HostAborted)
    );
    assert_eq!(*runtime.waits32.borrow(), [(0, us(1))]);
}

#[test]
fn coordinator_notified_rejects_clock_regression_after_wait32() {
    let (_tx, rx) = channel::<()>();
    let epoch = CoordinatorEpoch::default();
    let runtime = FakeRuntime {
        rewind_after_wait32: Some(us(0)),
        ..FakeRuntime::default()
    };
    runtime.now.set(us(8));
    assert_eq!(
        recv_coordinator_notified(&rx, &epoch.0, us(9), &config(), false, &runtime),
        Err(WaitFailure::ClockRegressed {
            previous: us(8),
            observed: us(0)
        })
    );
}

#[test]
fn coordinator_notified_reports_disconnect_during_wait32() {
    let (tx, rx) = channel::<()>();
    let epoch = CoordinatorEpoch::default();
    let mut sender = Some(tx);
    let runtime = FakeRuntime::default();
    *runtime.on_wait32.borrow_mut() = Some(Box::new(move || drop(sender.take())));
    assert_eq!(
        recv_coordinator_notified(&rx, &epoch.0, us(9), &config(), false, &runtime),
        Err(WaitFailure::Disconnected)
    );
}

#[test]
fn coordinator_notified_delivers_message_observable_at_deadline() {
    let (tx, rx) = channel();
    let epoch = CoordinatorEpoch::default();
    let runtime = FakeRuntime::default();
    *runtime.on_wait32.borrow_mut() = Some(Box::new(move || tx.send(53).unwrap()));
    assert_eq!(
        recv_coordinator_notified(&rx, &epoch.0, us(1), &config(), false, &runtime),
        Ok(53)
    );
    assert_eq!(*runtime.waits32.borrow(), [(0, us(1))]);
}

#[test]
fn coordinator_sender_send_advances_epoch() {
    let (tx, _rx) = coordinator_channel();
    assert_eq!(tx.epoch.0.load(Ordering::SeqCst), 0);
    tx.send(1).unwrap();
    assert_eq!(tx.epoch.0.load(Ordering::SeqCst), 1);
}

#[test]
fn coordinator_sender_drop_releases_inner_before_notifying_epoch() {
    assert!(drop_releases_inner_before_notify(
        &coordinator_sender_drop_body()
    ));
}

#[test]
fn coordinator_sender_drop_source_guard_rejects_legacy_notify_first_order() {
    let legacy = r#"
        fn drop(&mut self) {
            self.epoch.notify();
        }
    "#;
    assert!(!drop_releases_inner_before_notify(legacy));
    let legacy_explicit = r#"
        fn drop(&mut self) {
            self.epoch.notify();
            drop(self.inner.take());
        }
    "#;
    assert!(!drop_releases_inner_before_notify(legacy_explicit));
}

#[test]
fn coordinator_sender_drop_advances_epoch_and_immediately_disconnects_receiver() {
    let (tx, rx) = coordinator_channel::<()>();
    drop(tx);
    assert_eq!(rx.epoch(), 1);
    assert_eq!(
        rx.try_recv(),
        Err(std::sync::mpsc::TryRecvError::Disconnected)
    );
}

#[test]
fn coordinator_drop_preserves_buffered_fifo_before_disconnection() {
    let (tx, rx) = coordinator_channel();
    tx.send(11).unwrap();
    tx.send(22).unwrap();
    drop(tx);
    assert_eq!(rx.epoch(), 3);
    let runtime = FakeRuntime::default();
    assert_eq!(
        recv_coordinator_notified(&rx.inner, &rx.epoch.0, us(5), &config(), false, &runtime),
        Ok(11)
    );
    assert_eq!(
        recv_coordinator_notified(&rx.inner, &rx.epoch.0, us(5), &config(), false, &runtime),
        Ok(22)
    );
    assert_eq!(
        recv_coordinator_notified(&rx.inner, &rx.epoch.0, us(5), &config(), false, &runtime),
        Err(WaitFailure::Disconnected)
    );
    assert!(runtime.waits32.borrow().is_empty());
}

#[test]
fn coordinator_sender_send_error_advances_epoch() {
    let (tx, rx) = coordinator_channel();
    drop(rx);
    assert!(tx.send(1).is_err());
    assert_eq!(tx.epoch.0.load(Ordering::SeqCst), 1);
}

#[test]
fn coordinator_receiver_exposes_shared_epoch_and_cloned_sender_notifies_on_drop() {
    let (tx, rx) = coordinator_channel::<()>();
    assert_eq!(rx.epoch(), 0);
    assert_eq!(tx.epoch.load(), 0);
    assert_eq!(rx.shared_memory_offset(), tx.epoch.shared_memory_offset());
    let cloned = tx.clone();
    drop(tx);
    assert_eq!(rx.epoch(), 1);
    drop(cloned);
    assert_eq!(rx.epoch(), 2);
    assert_eq!(
        rx.try_recv(),
        Err(std::sync::mpsc::TryRecvError::Disconnected)
    );
}

fn regressing_runtime(samples: &[u64]) -> FakeRuntime<'static> {
    FakeRuntime {
        clock_samples: RefCell::new(Some(samples.iter().copied().map(us).collect())),
        ..FakeRuntime::default()
    }
}

fn regression_above_start() -> WaitFailure {
    WaitFailure::ClockRegressed {
        previous: us(12),
        observed: us(10),
    }
}

#[test]
fn coordinator_rejects_clock_regression_above_start() {
    let (_tx, rx) = channel::<()>();
    let runtime = regressing_runtime(&[8, 12, 10]);
    assert_eq!(
        recv_coordinator(&rx, us(20), &config(), false, &runtime),
        Err(regression_above_start())
    );
}

#[test]
fn worker_rejects_clock_regression_during_spin() {
    let (_tx, rx) = channel::<()>();
    let runtime = regressing_runtime(&[8, 12, 10]);
    let cfg = WaitConfig::new(us(20), us(4), us(1), us(3)).unwrap();
    assert_eq!(
        recv_worker(&rx, &AtomicBool::new(false), &cfg, &runtime),
        Err(regression_above_start())
    );
    assert_eq!(runtime.spins.get(), 1);
    assert!(runtime.sleeps.borrow().is_empty());
}

#[test]
fn worker_rejects_clock_regression_during_quiet_sleep() {
    let (_tx, rx) = channel::<()>();
    let runtime = regressing_runtime(&[8, 8, 12, 10]);
    let cfg = WaitConfig::new(us(0), us(20), us(1), us(3)).unwrap();
    assert_eq!(
        recv_worker(&rx, &AtomicBool::new(false), &cfg, &runtime),
        Err(regression_above_start())
    );
    assert_eq!(runtime.spins.get(), 0);
    assert_eq!(*runtime.sleeps.borrow(), [us(1)]);
}

#[test]
fn coordinator_rechecks_host_abort_before_returning_buffered_message() {
    let (tx, rx) = channel();
    tx.send(9).unwrap();
    let runtime = FakeRuntime {
        on_host_check: RefCell::new(Some(Box::new(|checks| checks == 2))),
        ..FakeRuntime::default()
    };
    assert_eq!(
        recv_coordinator(&rx, us(5), &config(), false, &runtime),
        Err(WaitFailure::HostAborted)
    );
}

#[test]
fn worker_rechecks_host_abort_before_returning_buffered_message() {
    let (tx, rx) = channel();
    tx.send(9).unwrap();
    let runtime = FakeRuntime {
        on_host_check: RefCell::new(Some(Box::new(|checks| checks == 2))),
        ..FakeRuntime::default()
    };
    assert_eq!(
        recv_worker(&rx, &AtomicBool::new(false), &config(), &runtime),
        Err(WaitFailure::HostAborted)
    );
}

#[test]
fn worker_rechecks_shutdown_before_returning_buffered_message() {
    let (tx, rx) = channel();
    tx.send(9).unwrap();
    let shutdown = AtomicBool::new(false);
    let runtime = FakeRuntime {
        on_host_check: RefCell::new(Some(Box::new(|checks| {
            if checks == 2 {
                shutdown.store(true, Ordering::SeqCst);
            }
            false
        }))),
        ..FakeRuntime::default()
    };
    assert_eq!(recv_worker(&rx, &shutdown, &config(), &runtime), Ok(None));
    assert!(shutdown.load(Ordering::SeqCst));
}

#[test]
fn coordinator_notified_closes_lost_wakeup_window_when_send_races_before_wait32() {
    let (tx, rx) = coordinator_channel::<u32>();
    struct RaceRuntime<'a> {
        tx: Option<coordinator::CoordinatorSender<u32>>,
        now_calls: Cell<usize>,
        now: Cell<Duration>,
        wait32_saw_mismatch: Cell<bool>,
        epoch_ref: &'a AtomicU32,
    }
    impl WaitRuntime for RaceRuntime<'_> {
        fn now(&self) -> Duration {
            let call = self.now_calls.get() + 1;
            self.now_calls.set(call);
            // 第 3 次 now() 位于 epoch.load() 之后、wait32 之前：注入并发 send 触发 atom != expected。
            if call == 3 {
                if let Some(sender) = &self.tx {
                    sender.send(777).unwrap();
                }
            }
            self.now.get()
        }
        fn sleep(&self, _: Duration) {
            panic!("notified 路径不得回退到 sleep");
        }
        fn wait32(&self, atom: &AtomicU32, expected: u32, timeout: Duration) {
            assert_eq!(
                atom as *const AtomicU32, self.epoch_ref as *const AtomicU32,
                "wait32 必须等待共享 epoch"
            );
            if atom.load(Ordering::Acquire) != expected {
                self.wait32_saw_mismatch.set(true);
                return;
            }
            self.now.set(self.now.get() + timeout);
        }
        fn spin(&self) {}
        fn host_aborted(&self) -> bool {
            false
        }
    }

    let runtime = RaceRuntime {
        tx: Some(tx),
        now_calls: Cell::new(0),
        now: Cell::new(Duration::ZERO),
        wait32_saw_mismatch: Cell::new(false),
        epoch_ref: &rx.epoch.0,
    };
    assert_eq!(
        recv_coordinator_notified(&rx.inner, &rx.epoch.0, us(50), &config(), false, &runtime),
        Ok(777)
    );
    assert!(
        runtime.wait32_saw_mismatch.get(),
        "并发 send 推进 epoch 后，wait32 必须观测到 atom != expected 并立即返回"
    );
    assert_eq!(runtime.now.get(), Duration::ZERO);
}

#[test]
fn coordinator_notified_concurrent_multi_producer_stress() {
    use std::time::Instant;

    struct RealWaitRuntime {
        started: Instant,
    }
    impl WaitRuntime for RealWaitRuntime {
        fn now(&self) -> Duration {
            self.started.elapsed()
        }
        fn sleep(&self, duration: Duration) {
            std::thread::sleep(duration);
        }
        fn wait32(&self, atom: &AtomicU32, expected: u32, timeout: Duration) {
            if atom.load(Ordering::Acquire) != expected {
                return;
            }
            // 短暂让出/休眠等待并发生产者推进 epoch。
            std::thread::sleep(timeout.min(Duration::from_micros(100)));
        }
        fn spin(&self) {
            std::thread::yield_now();
        }
        fn host_aborted(&self) -> bool {
            false
        }
    }

    const PRODUCERS: usize = 4;
    const PER_PRODUCER: usize = 250;
    let (tx, rx) = coordinator_channel::<(usize, usize)>();
    let mut handles = Vec::with_capacity(PRODUCERS);
    for producer_id in 0..PRODUCERS {
        let sender = tx.clone();
        handles.push(std::thread::spawn(move || {
            for seq in 0..PER_PRODUCER {
                sender.send((producer_id, seq)).unwrap();
                if seq % 17 == 0 {
                    std::thread::yield_now();
                }
            }
        }));
    }
    drop(tx);

    let cfg = WaitConfig::new(us(10), us(500), us(50), us(200)).unwrap();
    let runtime = RealWaitRuntime {
        started: Instant::now(),
    };
    let mut next_seq = [0usize; PRODUCERS];
    let mut total = 0usize;
    loop {
        match recv_coordinator_notified(
            &rx.inner,
            &rx.epoch.0,
            Duration::from_secs(5),
            &cfg,
            false,
            &runtime,
        ) {
            Ok((producer_id, seq)) => {
                assert_eq!(seq, next_seq[producer_id], "同一生产者消息必须保持 FIFO");
                next_seq[producer_id] += 1;
                total += 1;
            }
            Err(WaitFailure::Disconnected) => break,
            Err(other) => panic!("并发压测不应失败：{other:?}"),
        }
    }
    for handle in handles {
        handle.join().unwrap();
    }
    assert_eq!(total, PRODUCERS * PER_PRODUCER);
    assert_eq!(next_seq, [PER_PRODUCER; PRODUCERS]);
}

#[cfg(feature = "verification-harness")]
#[test]
fn coordinator_observer_survives_receiver_handoff() {
    let (tx, rx) = coordinator_channel::<u32>();
    let observer = rx.epoch_observer();
    assert_eq!(observer.load(), 0);
    std::thread::spawn(move || {
        tx.send(42).unwrap();
        assert_eq!(rx.try_recv().unwrap(), 42);
        assert_eq!(rx.try_iter().next(), None);
    })
    .join()
    .unwrap();
    // 两端都已析构，观察者仍保留 send 和最后一个 Sender 释放的两次通知。
    assert_eq!(observer.load(), 2);
}
