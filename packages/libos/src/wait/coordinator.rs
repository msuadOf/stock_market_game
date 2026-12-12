//! 协调者通道：mpsc 负责 FIFO，共享 epoch 负责唤醒 WASM 原子等待。

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, SendError, Sender};
use std::sync::Arc;

/// send、Drop 或 send_error 都推进，供 WASM 等待共享字观察。
/// ```compile_fail,E0616
/// let epoch = libos::wait::coordinator::CoordinatorEpoch::default();
/// epoch.0.store(0, std::sync::atomic::Ordering::Release);
/// ```
#[derive(Debug, Default)]
pub struct CoordinatorEpoch(pub(super) AtomicU32);

impl CoordinatorEpoch {
    #[inline]
    pub fn load(&self) -> u32 {
        self.0.load(Ordering::Acquire)
    }

    /// 共享 Wasm 线性内存中 4 字节对齐的通知字节地址。
    pub fn shared_memory_offset(&self) -> Option<u32> {
        #[cfg(target_arch = "wasm32")]
        {
            Some(self.0.as_ptr() as u32)
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            None
        }
    }

    fn notify(&self) {
        self.0.fetch_add(1, Ordering::AcqRel);
        #[cfg(target_arch = "wasm32")]
        // 对齐由 AtomicU32 保证；调用期间 Arc 保持对象存活。
        unsafe {
            core::arch::wasm32::memory_atomic_notify(self.0.as_ptr().cast::<i32>(), 1);
        }
    }
}

/// 外部调用方不得替换协调通道的通知字。
/// ```compile_fail,E0616
/// let (mut tx, mut rx) = libos::wait::coordinator::coordinator_channel::<()>();
/// tx.epoch = Default::default();
/// ```
pub struct CoordinatorSender<T> {
    inner: Option<Sender<T>>,
    pub(super) epoch: Arc<CoordinatorEpoch>,
}

/// 外部调用方不得替换协调通道的通知字。
/// ```compile_fail,E0616
/// let (mut tx, mut rx) = libos::wait::coordinator::coordinator_channel::<()>();
/// rx.epoch = Default::default();
/// ```
pub struct CoordinatorReceiver<T> {
    pub(super) inner: Receiver<T>,
    pub(super) epoch: Arc<CoordinatorEpoch>,
}

impl<T> Clone for CoordinatorSender<T> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
            epoch: Arc::clone(&self.epoch),
        }
    }
}

pub fn coordinator_channel<T>() -> (CoordinatorSender<T>, CoordinatorReceiver<T>) {
    let (inner_sender, inner_receiver) = mpsc::channel();
    let epoch = Arc::new(CoordinatorEpoch::default());
    (
        CoordinatorSender {
            inner: Some(inner_sender),
            epoch: Arc::clone(&epoch),
        },
        CoordinatorReceiver {
            inner: inner_receiver,
            epoch,
        },
    )
}

impl<T> CoordinatorSender<T> {
    pub fn send(&self, value: T) -> Result<(), SendError<T>> {
        let result = self
            .inner
            .as_ref()
            .expect("CoordinatorSender 已析构")
            .send(value);
        // 失败也要唤醒等待者，让它观察接收端已断连。
        self.epoch.notify();
        result
    }
}

impl<T> Drop for CoordinatorSender<T> {
    fn drop(&mut self) {
        drop(self.inner.take());
        self.epoch.notify();
    }
}

impl<T> CoordinatorReceiver<T> {
    /// 验证线程在接收端移交后仍可观察计数，不能改写或替换通道的通知字。
    #[cfg(feature = "verification-harness")]
    pub fn epoch_observer(&self) -> Arc<CoordinatorEpoch> {
        Arc::clone(&self.epoch)
    }

    #[inline]
    pub fn epoch(&self) -> u32 {
        self.epoch.load()
    }

    pub fn shared_memory_offset(&self) -> Option<u32> {
        self.epoch.shared_memory_offset()
    }

    pub fn try_recv(&self) -> Result<T, mpsc::TryRecvError> {
        self.inner.try_recv()
    }

    pub fn try_iter(&self) -> mpsc::TryIter<'_, T> {
        self.inner.try_iter()
    }
}
