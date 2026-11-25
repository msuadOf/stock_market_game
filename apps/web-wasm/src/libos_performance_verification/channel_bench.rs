//! 在两个真实 Worker 间测量 std 形态门面与等价的直接通道协议。
use libos::{clock::Instant, lifecycle::ShutdownWake, thread_facade::WorkerHandle, wait};
use std::{
    hint::black_box,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver},
        Arc,
    },
};

const STOP: u32 = 0;
const HANDOFF_NAME: &str = "libos-perf-handoff";
const STOP_NAME: &str = "libos-perf-stop";

fn clock_ns(start: Instant) -> u64 {
    start.elapsed().as_nanos().try_into().unwrap()
}

fn host_stop_word() -> &'static AtomicBool {
    let layout = wait::wasm_wait_abort_layout().expect("同一宿主 abort 字必须就绪");
    assert_eq!(layout.bytes, 1);
    // 布局公布真实共享 static 的 AtomicBool 地址；只读取，不写入或复位。
    unsafe { &*(layout.address as *const AtomicBool) }
}

fn direct_recv(rx: &Receiver<u32>, stop: &AtomicBool, abort: &AtomicBool) -> Option<u32> {
    // 直连与门面均要求宿主正常、同一永久标志、FIFO 和断连。
    // baseline 只覆盖 spin=quiet=0 的正常宿主；它仍先 try_recv 一次，再进入裸 recv。
    let start = Instant::now();
    let observed = Instant::now();
    assert!(observed.checked_duration_since(start).is_some());
    assert!(!abort.load(Ordering::SeqCst));
    if stop.load(Ordering::SeqCst) {
        return None;
    }
    let message = match rx.try_recv() {
        Ok(item) => Some(item),
        Err(mpsc::TryRecvError::Empty) => {
            let spin_end = Instant::now();
            assert!(spin_end.checked_duration_since(observed).is_some());
            assert!(!abort.load(Ordering::SeqCst));
            if stop.load(Ordering::SeqCst) {
                return None;
            }
            let quiet_end = Instant::now();
            assert!(quiet_end.checked_duration_since(spin_end).is_some());
            assert!(!abort.load(Ordering::SeqCst));
            if stop.load(Ordering::SeqCst) {
                return None;
            }
            rx.recv().ok()
        }
        Err(mpsc::TryRecvError::Disconnected) => return None,
    };
    assert!(!abort.load(Ordering::SeqCst));
    message.filter(|_| !stop.load(Ordering::SeqCst))
}

fn facade_recv(rx: &Receiver<u32>, stop: &AtomicBool) -> Option<u32> {
    wait::worker_recv(rx, stop).expect("正常宿主不应进入异常失败路径")
}

pub fn handoff(wrapped: bool, operations: u32) -> u64 {
    let abort = host_stop_word();
    let receive = move |rx: &Receiver<u32>, stop: &AtomicBool| {
        if wrapped {
            facade_recv(rx, stop)
        } else {
            direct_recv(rx, stop, abort)
        }
    };
    let (tx, rx) = mpsc::channel();
    let (ready_tx, ready_rx) = mpsc::channel();
    let (out_tx, out_rx) = mpsc::channel();
    let handle = WorkerHandle::spawn(HANDOFF_NAME.to_owned(), move || {
        let stop = AtomicBool::new(false);
        ready_tx.send(()).expect("报告接收线程就绪");
        for _ in 0..operations {
            out_tx
                .send(receive(&rx, &stop).expect("消息必须完整交付"))
                .expect("交付回执");
        }
        assert_eq!(receive(&rx, &stop), None, "普通断连后必须退出");
    })
    .expect("必须启动真实 Worker");
    ready_rx.recv().expect("接收线程未就绪");
    let start = Instant::now();
    for item in 1..=operations {
        tx.send(black_box(item)).expect("真实 Worker 仍存活");
        assert_eq!(out_rx.recv().expect("缺少真实 Worker 回执"), item);
    }
    let elapsed = clock_ns(start);
    drop(tx);
    handle.join().expect("必须消费结果");
    elapsed
}

enum StopDelivery {
    Facade(ShutdownWake<u32, u32>),
    Direct(Vec<mpsc::Sender<u32>>, Vec<mpsc::Sender<u32>>),
}

pub fn shutdown_wake(wrapped: bool) -> u64 {
    shutdown_wake_observed(wrapped, |ready| ready.send(0).unwrap(), |_| {}, || {})
}

/// Observers in the standalone Chromium probe bracket the real stop protocol.
pub fn shutdown_wake_observed(
    wrapped: bool,
    receiver_ready: impl Fn(&mpsc::Sender<usize>) + Copy + Send + 'static,
    before_stop: impl FnOnce([usize; 2]),
    after_stop: impl FnOnce(),
) -> u64 {
    let abort = host_stop_word();
    let receive = move |rx: &Receiver<u32>, stop: &AtomicBool| {
        if wrapped {
            facade_recv(rx, stop)
        } else {
            direct_recv(rx, stop, abort)
        }
    };
    let (tx_a, rx_a) = mpsc::channel();
    let (tx_b, rx_b) = mpsc::channel();
    let keepalive = (tx_a.clone(), tx_b.clone());
    let (mut a, mut b) = (vec![tx_a], vec![tx_b]);
    let mut delivery = if wrapped {
        StopDelivery::Facade(ShutdownWake::for_workers(&a, &b, || STOP, || STOP))
    } else {
        StopDelivery::Direct(a.clone(), b.clone())
    };
    let stop = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let handles = [rx_a, rx_b].map(|rx| {
        let (ready, done, stop) = (ready_tx.clone(), done_tx.clone(), stop.clone());
        WorkerHandle::spawn(STOP_NAME.to_owned(), move || {
            receiver_ready(&ready);
            assert_eq!(receive(&rx, &stop), None, "哨兵不能作为业务值交付");
            done.send(rx).expect("报告硬停止完成");
        })
        .expect("必须启动真实 Worker")
    });
    before_stop([0, 1].map(|_| ready_rx.recv().expect("未取得双 worker 就绪")));
    let start = Instant::now();
    match &mut delivery {
        StopDelivery::Facade(wake) => wake.sever(&stop, &mut a, &mut b),
        StopDelivery::Direct(first, second) => {
            stop.store(true, Ordering::SeqCst);
            for tx in std::mem::take(first)
                .into_iter()
                .chain(std::mem::take(second))
            {
                tx.send(STOP).expect("哨兵必须发送给保持连接的通道");
            }
            a.clear();
            b.clear();
        }
    }
    after_stop();
    let stopped = [0, 1].map(|_| done_rx.recv().expect("缺少停止回执"));
    let elapsed = clock_ns(start);
    assert!(stop.load(Ordering::SeqCst) && a.is_empty() && b.is_empty());
    for rx in stopped {
        assert!(matches!(
            rx.try_recv(),
            Ok(STOP) | Err(mpsc::TryRecvError::Empty)
        ));
        assert_eq!(rx.try_recv(), Err(mpsc::TryRecvError::Empty), "重复哨兵");
    }
    drop(keepalive);
    for handle in handles {
        handle.join().expect("必须消费停止结果");
    }
    elapsed
}
