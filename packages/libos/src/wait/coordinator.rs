//! 协调者通道：mpsc 负责 FIFO，共享 epoch 负责唤醒 WASM 原子等待。

use std::ops::Deref;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, SendError, Sender};
use std::sync::Arc;

/// send、Drop 或 send_error 都推进，供 WASM 等待共享字观察。
#[derive(Debug, Default)]
pub struct CoordinatorEpoch(pub AtomicU32);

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

pub struct CoordinatorSender<T> {
    inner: Option<Sender<T>>,
    pub epoch: Arc<CoordinatorEpoch>,
}

pub struct CoordinatorReceiver<T> {
    inner: Receiver<T>,
    pub epoch: Arc<CoordinatorEpoch>,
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
    #[inline]
    pub fn epoch(&self) -> u32 {
        self.epoch.load()
    }

    pub fn shared_memory_offset(&self) -> Option<u32> {
        self.epoch.shared_memory_offset()
    }
}

impl<T> Deref for CoordinatorReceiver<T> {
    type Target = Receiver<T>;

    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}
