//! 永久停止的执行层协议。调用方决定何时永久停止并提供唤醒消息；
//! LibOS 不了解任何业务阶段或可重试 Abort。
//! Native 线程和 WASM Worker 使用同一套停止及清理协议。清理中的诊断不能覆盖正在展开的原始 payload。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;

/// 一组同类型的永久停止消息。不同类型的组可共用同一个停止标记。
pub struct WakeGroup<T> {
    senders: Vec<Sender<T>>,
    wake: fn() -> T,
}

impl<T> WakeGroup<T> {
    pub fn new(senders: &[Sender<T>], wake: fn() -> T) -> Self {
        Self {
            senders: senders.to_vec(),
            wake,
        }
    }

    /// 先置位，再逐个唤醒并释放登记的发送端。已经退出的接收者不阻断其他唤醒。
    pub fn signal(&mut self, shutdown: &AtomicBool) {
        shutdown.store(true, Ordering::SeqCst);
        self.drain();
    }

    fn drain(&mut self) {
        for sender in self.senders.drain(..) {
            let _ = sender.send((self.wake)());
        }
    }
}

struct WakeSenders<A, B> {
    first: WakeGroup<A>,
    second: WakeGroup<B>,
}

/// 裸 recv 在两端均需独立唤醒发送端，构造 guard 也可在 unwind 中通知 worker。
pub struct ShutdownWake<A, B> {
    retained: Option<WakeSenders<A, B>>,
}

impl<A, B> Default for ShutdownWake<A, B> {
    fn default() -> Self {
        Self { retained: None }
    }
}

impl<A, B> ShutdownWake<A, B> {
    pub fn for_workers(
        first: &[Sender<A>],
        second: &[Sender<B>],
        wake_first: fn() -> A,
        wake_second: fn() -> B,
    ) -> Self {
        Self {
            retained: Some(WakeSenders {
                first: WakeGroup::new(first, wake_first),
                second: WakeGroup::new(second, wake_second),
            }),
        }
    }

    /// 在 Native 测试中按裸 recv 所需协议检验真正的通道和唤醒。
    #[doc(hidden)]
    #[cfg(feature = "verification-harness")]
    pub fn with_explicit_wake_for_verification(
        first: Vec<Sender<A>>,
        second: Vec<Sender<B>>,
        wake_first: fn() -> A,
        wake_second: fn() -> B,
    ) -> Self {
        Self {
            retained: Some(WakeSenders {
                first: WakeGroup {
                    senders: first,
                    wake: wake_first,
                },
                second: WakeGroup {
                    senders: second,
                    wake: wake_second,
                },
            }),
        }
    }

    #[doc(hidden)]
    #[cfg(feature = "verification-harness")]
    pub fn is_drained_for_verification(&self) -> bool {
        self.retained.is_none()
    }

    fn signal(&mut self, shutdown: &AtomicBool) {
        shutdown.store(true, Ordering::SeqCst);
        if let Some(mut wake) = self.retained.take() {
            wake.first.drain();
            wake.second.drain();
        }
    }

    /// 永久断开：先通知，必要时唤醒，再释放协调者发送端。
    pub fn sever(
        &mut self,
        shutdown: &AtomicBool,
        first: &mut Vec<Sender<A>>,
        second: &mut Vec<Sender<B>>,
    ) {
        self.signal(shutdown);
        first.clear();
        second.clear();
    }

    /// 灾难收尾：唤醒已登记 worker，并释放协调者的发送端。
    pub fn start_fatal_stop(
        &mut self,
        shutdown: &AtomicBool,
        first: &mut Vec<Sender<A>>,
        second: &mut Vec<Sender<B>>,
    ) {
        if self.retained.is_some() {
            self.sever(shutdown, first, second);
        } else {
            self.signal(shutdown);
        }
    }

    /// 构造失败：无独立唤醒端时在 join 前释放原发送端。
    pub fn abort_construction(
        &mut self,
        shutdown: &AtomicBool,
        first: &mut Vec<Sender<A>>,
        second: &mut Vec<Sender<B>>,
    ) {
        if self.retained.is_some() {
            self.signal(shutdown);
        } else {
            self.sever(shutdown, first, second);
        }
    }

    /// 析构前准备唤醒。未登记 guard 时仍尝试已知发送端。
    pub fn drop_wake(
        &mut self,
        shutdown: &AtomicBool,
        first: &mut Vec<Sender<A>>,
        second: &mut Vec<Sender<B>>,
        wake_first: fn() -> A,
        wake_second: fn() -> B,
    ) {
        if self.retained.is_some() {
            self.sever(shutdown, first, second);
        } else {
            self.signal(shutdown);
            for sender in first.iter() {
                let _ = sender.send(wake_first());
            }
            for sender in second.iter() {
                let _ = sender.send(wake_second());
            }
        }
    }

    pub fn drop_untransferred(
        &mut self,
        shutdown: &AtomicBool,
        has_handles: bool,
    ) -> Option<UntransferredCleanup> {
        let explicit_wake = self.retained.is_some();
        if !explicit_wake && !has_handles {
            return None;
        }
        self.signal(shutdown);
        Some(UntransferredCleanup)
    }
}

pub struct UntransferredCleanup;

impl UntransferredCleanup {
    pub fn report(self, joined: usize, errors: &[String]) {
        use std::io::Write;
        let _ = writeln!(
            std::io::stderr(),
            "construction 未显式移交，已 join {joined} 个 worker；错误={errors:?}"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{channel, TryRecvError};

    #[test]
    fn 前组最后一个发送端在后组哨兵构造前释放() {
        thread_local! {
            static FIRST: std::cell::RefCell<Option<std::sync::mpsc::Receiver<()>>> =
                const { std::cell::RefCell::new(None) };
        }
        let (first, first_rx) = channel();
        let (second, _second_rx) = channel();
        FIRST.with(|receiver| receiver.replace(Some(first_rx)));
        let mut wake = ShutdownWake::for_workers(
            &[first],
            &[second],
            || (),
            || {
                FIRST.with(|receiver| {
                    let receiver = receiver.borrow_mut().take().unwrap();
                    assert_eq!(receiver.try_recv(), Ok(()));
                    assert_eq!(receiver.try_recv(), Err(TryRecvError::Disconnected));
                });
            },
        );
        wake.signal(&AtomicBool::new(false));
    }

    #[test]
    fn 未登记发送端的灾难收尾暂不插入消息() {
        let shutdown = AtomicBool::new(false);
        let (tx, rx) = channel();
        let mut first = vec![tx];
        let mut second = Vec::<Sender<()>>::new();
        let mut wake = ShutdownWake::default();
        first[0].send(1).unwrap();

        wake.start_fatal_stop(&shutdown, &mut first, &mut second);
        assert!(shutdown.load(Ordering::SeqCst));
        assert_eq!(first.len(), 1);
        assert_eq!(rx.try_recv(), Ok(1));
        assert_eq!(rx.try_recv(), Err(TryRecvError::Empty));

        wake.drop_wake(&shutdown, &mut first, &mut second, || 2, || ());
        assert_eq!(first.len(), 1);
        assert_eq!(rx.try_recv(), Ok(2));
    }

    #[test]
    fn 生产构造登记两组裸接收唤醒端() {
        let shutdown = AtomicBool::new(false);
        let (group, group_rx) = channel();
        let (desk, desk_rx) = channel();
        // 模拟各方交叉持有。仅清空协调者发送端不能令裸接收断连。
        let mut groups = vec![group.clone()];
        let mut desks = vec![desk.clone()];
        let mut wake = ShutdownWake::for_workers(&groups, &desks, || 11, || 22);
        wake.sever(&shutdown, &mut groups, &mut desks);
        assert!(shutdown.load(Ordering::SeqCst));
        assert!(groups.is_empty() && desks.is_empty());
        assert_eq!(group_rx.try_recv(), Ok(11));
        assert_eq!(desk_rx.try_recv(), Ok(22));
        assert_eq!(group_rx.try_recv(), Err(TryRecvError::Empty));
        assert_eq!(desk_rx.try_recv(), Err(TryRecvError::Empty));
    }

    #[test]
    fn 裸等待的灾难收尾只追加一次唤醒并断开原发送端() {
        let shutdown = AtomicBool::new(false);
        let (tx, rx) = channel();
        let mut first = vec![tx];
        let mut second = Vec::<Sender<()>>::new();
        let mut wake = ShutdownWake {
            retained: Some(WakeSenders {
                first: WakeGroup::new(&first, || 2),
                second: WakeGroup::new(&[], || ()),
            }),
        };
        first[0].send(1).unwrap();

        wake.start_fatal_stop(&shutdown, &mut first, &mut second);
        wake.drop_wake(&shutdown, &mut first, &mut second, || 3, || ());
        assert!(shutdown.load(Ordering::SeqCst));
        assert!(first.is_empty());
        assert_eq!(rx.try_recv(), Ok(1));
        assert_eq!(rx.try_recv(), Ok(2));
        assert_eq!(rx.try_recv(), Err(TryRecvError::Disconnected));
    }
}
