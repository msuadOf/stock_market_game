use std::time::Duration;

use libos_consumer_probe::exercise_public_surface;
use libos::wait::WaitFailure;

#[test]
fn workspace_外消费者可只用公开API完成端到端使用() {
    let outcome = exercise_public_surface();
    assert!(outcome.is_ok(), "公开面应足以完成端到端使用，实际失败：{outcome:?}");
    assert_eq!(outcome.expect("已断言成功"), "received=7 observer=Ok(7)");
}

#[test]
fn deadline_失败分类对消费者可见且不静默() {
    let (_tx, rx) = std::sync::mpsc::channel::<u32>();
    let failure = libos::wait::recv_deadline(&rx, Duration::from_millis(20), false);
    assert!(matches!(failure, Err(WaitFailure::Deadline { .. })), "超时必须显式归类为 Deadline，实际：{failure:?}");
}

#[test]
fn 独立消费者能停止线程并观察已移交对象的析构() {
    use libos::deferred_drop::{try_defer, Submission};
    use libos::lifecycle::WakeGroup;
    use libos::thread_facade::WorkerHandle;
    use libos::wait::coordinator::{coordinator_channel, CoordinatorSender};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    struct Receipt(CoordinatorSender<u32>);
    impl Drop for Receipt {
        fn drop(&mut self) {
            self.0.send(19).expect("接收端须存活到析构完成");
        }
    }

    let (completed, rx) = coordinator_channel();
    let (stop, inbox) = std::sync::mpsc::channel();
    let mut wake = WakeGroup::new(&[stop], || ());
    let stopped = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stopped);
    let worker = WorkerHandle::spawn_ready("consumer".into(), move || {
        inbox.recv().expect("必须收到永久停止消息");
        assert!(flag.load(Ordering::SeqCst));
        try_defer(Receipt(completed)).map_err(|(reason, _)| reason)
    })
    .expect("启动工作线程");
    wake.signal(&stopped);
    assert!(matches!(
        worker.join().expect("工作线程必须正常退出"),
        Ok(Submission::Queued | Submission::FullInline)
    ));
    assert_eq!(rx.recv_deadline(Duration::from_secs(1), false), Ok(19));
    assert_eq!(
        rx.recv_deadline(Duration::from_secs(1), false),
        Err(WaitFailure::Disconnected)
    );
}
