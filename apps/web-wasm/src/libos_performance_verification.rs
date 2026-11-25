//! 仅验证制品：两臂运行于同一真实 WASM Worker 底座，产品不能访问探针。
use libos::clock::Instant;
use libos::deferred_drop::{self, Submission};
#[path = "../../../packages/libos/tests/pal-browser/channel_bench.rs"]
mod channel_bench;
use channel_bench::{handoff, shutdown_wake};
use libos::thread_facade::{Builder, WorkerHandle};
use std::hint::black_box;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

const JOIN_NAME: &str = "libos-perf-join";
const DROP_NAME: &str = "libos-perf-drop";

fn clock_ns(start: Instant) -> u64 {
    u64::try_from(start.elapsed().as_nanos()).expect("测量窗超出纳秒范围")
}

#[wasm_bindgen]
pub fn verification_libos_boundary_timer_resolution() -> f64 {
    let mut previous = Instant::now();
    let mut minimum = u64::MAX;
    for _ in 0..100_000 {
        let cursor = Instant::now();
        let delta = cursor
            .checked_duration_since(previous)
            .expect("实测 Worker 时钟倒退");
        if !delta.is_zero() {
            minimum = minimum.min(u64::try_from(delta.as_nanos()).expect("定时器一次跳变溢出"));
        }
        previous = cursor;
    }
    assert_ne!(minimum, u64::MAX, "缺少实测 Worker 定时器分辨率");
    minimum as f64
}

fn spawn_join(wrapped: bool) -> u64 {
    let task = || black_box(0x594_u32);
    // Builder + raw JoinHandle 与 WorkerHandle 共用真实 slot、ACK 与 join 实现。
    let start = Instant::now();
    let value = if wrapped {
        WorkerHandle::spawn(JOIN_NAME.to_owned(), task)
            .expect("门面未启动真实 worker")
            .join()
            .expect("门面未取得 worker 结果")
    } else {
        Builder::new()
            .name(JOIN_NAME.to_owned())
            .spawn(task)
            .expect("直连未启动真实 worker")
            .join()
            .expect("直连未取得 worker 结果")
    };
    let elapsed = clock_ns(start);
    assert_eq!(value, 0x594);
    elapsed
}

struct Probe(Arc<AtomicU32>, u32);
impl Drop for Probe {
    fn drop(&mut self) {
        let expected = self.1;
        assert_eq!(
            self.0.fetch_add(1, Ordering::SeqCst),
            expected,
            "析构必须保持 FIFO 且恰好一次"
        );
    }
}

fn deferred(wrapped: bool, operations: u32) -> Result<(u64, u64), JsValue> {
    type Job = Box<dyn FnOnce() + Send>;
    // 只比较同样的 Box / 有界 try_send / 独立 Worker 与正常排队路径，不测满队列分支。
    let direct = if wrapped {
        None
    } else {
        let (tx, rx) = mpsc::sync_channel::<Job>(64);
        let handle = Builder::new()
            .name(DROP_NAME.to_owned())
            .spawn(move || {
                while let Ok(job) = rx.recv() {
                    job();
                }
            })
            .expect("直连必须创建真实后台 Worker");
        Some((tx, handle))
    };
    let count = Arc::new(AtomicU32::new(0));
    let (ack_tx, ack_rx) = mpsc::channel();
    let probes: Vec<_> = (0..operations)
        .map(|i| Probe(Arc::clone(&count), i))
        .collect();
    let start = Instant::now();
    for probe in probes {
        let probe = black_box(probe);
        if let Some((tx, _handle)) = &direct {
            tx.try_send(Box::new(move || drop(probe)))
                .unwrap_or_else(|_| panic!("直连后端必须排队"));
        } else if deferred_drop::defer(probe) != Submission::Queued {
            return Err(JsValue::from_str(
                "未提供同语义 WASM 后台排队；禁止同步析构对照",
            ));
        }
    }
    let submitted = clock_ns(start);
    // 独立标记排在动作后：不能用最后一个被测 Drop 内发出的回执证明同一 Drop 已返回。
    struct Completion(mpsc::Sender<()>);
    impl Drop for Completion {
        fn drop(&mut self) {
            self.0.send(()).expect("报告独立 FIFO 完成标记");
        }
    }
    let marker = Completion(ack_tx);
    if let Some((tx, _handle)) = &direct {
        tx.try_send(Box::new(move || drop(marker)))
            .unwrap_or_else(|_| panic!("为真实 FIFO 完成标记保留一槽"));
    } else if deferred_drop::defer(marker) != Submission::Queued {
        return Err(JsValue::from_str("独立 FIFO 完成标记也必须排队"));
    }
    ack_rx.recv().expect("缺少真实 FIFO 完成标记");
    let completed = clock_ns(start);
    assert_eq!(count.load(Ordering::SeqCst), operations);
    if let Some((tx, handle)) = direct {
        drop(tx);
        handle.join().expect("必须消费直连后台 Worker 结果");
    }
    Ok((submitted, completed))
}

#[wasm_bindgen]
pub fn verification_libos_boundary_cost(
    case_name: &str,
    wrapped: bool,
    operations: u32,
) -> Result<String, JsValue> {
    let (elapsed_ns, completed_ns) = match case_name {
        "spawn-join" if operations == 1 => (spawn_join(wrapped), None),
        "message-handoff" if (1..=2048).contains(&operations) => {
            (handoff(wrapped, operations), None)
        }
        "shutdown-wake" if operations == 1 => (shutdown_wake(wrapped), None),
        "deferred" if (1..=63).contains(&operations) => {
            let (submitted, completed) = deferred(wrapped, operations)?;
            (submitted, Some(completed))
        }
        _ => return Err(JsValue::from_str("未知或非法的性能夹具操作")),
    };
    Ok(serde_json::json!({ "elapsedNs": elapsed_ns, "completedNs": completed_ns }).to_string())
}
