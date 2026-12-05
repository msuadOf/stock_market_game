//! workspace 外的最小消费者：只用 libos 的公开 API，不引用本仓库任何其他包。
//! 目的是证明 libos 的公开面自洽到「离开本项目也能用」。

use std::num::NonZeroUsize;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{channel, Sender};
use std::time::Duration;

use libos::deferred_drop::{defer, DeferredDropDegradation};
use libos::lifecycle::ShutdownWake;
use libos::observer_mailbox;
use libos::wait::{recv_deadline, WaitFailure};
use libos::wake_epoch::WakeEpoch;

/// 只依赖公开 API 的一次端到端使用：建通道 → 限时收件 → 唤醒字 → 后台析构。
pub fn exercise_public_surface() -> Result<String, WaitFailure> {
    // 有界观察邮箱：只转移值，不等待消费者确认。
    let (observer_tx, observer_rx) = observer_mailbox::channel::<u32>(NonZeroUsize::new(4).expect("容量非零"));
    observer_tx.try_send(7).expect("邮箱未满应可投递");

    // 协调者限时收件：只有协调者有 deadline。
    let (tx, rx) = channel::<u32>();
    tx.send(7).expect("发送不应失败");
    let received = recv_deadline(&rx, Duration::from_millis(50), false)?;

    // 独立唤醒字：生产者先发布状态再 notify。
    let epoch = WakeEpoch::new();
    epoch.notify();

    // 有界后台析构：只移交所有权。
    defer(format!("drop-{received}"));

    // 永久停止协议：析构前经 guard 准备唤醒端（未登记 guard 时仍尝试已知发送端）。
    let mut wake: ShutdownWake<(), ()> = ShutdownWake::default();
    let shutdown = AtomicBool::new(false);
    let mut first: Vec<Sender<()>> = Vec::new();
    let mut second: Vec<Sender<()>> = Vec::new();
    wake.drop_wake(&shutdown, &mut first, &mut second, || (), || ());

    match libos::deferred_drop::degradation() {
        Some(DeferredDropDegradation::SpawnFailed { .. }) | Some(DeferredDropDegradation::UnexpectedDisconnected) => {
            // 后端退化是正常行为，显式观测而非静默忽略。
        }
        None => {}
    }

    Ok(format!("received={received} observer={:?}", observer_rx.try_recv()))
}
