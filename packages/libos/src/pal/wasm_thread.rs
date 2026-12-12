use crate::pal::{Platform, RawFutex, RawJoinFailure, RawThread, RawThreadConfig};
use crate::thread_facade::{JoinFailure, WorkerDeath, WorkerDeathKind};
use std::cell::UnsafeCell;
use std::io;
use std::sync::Arc;

impl From<RawJoinFailure> for JoinFailure {
    fn from(failure: RawJoinFailure) -> Self {
        match failure {
            RawJoinFailure::Panicked(record) => Self::WorkerDied(WorkerDeath::new(
                WorkerDeathKind::Panic,
                u32::from(record.code.0),
            )),
            RawJoinFailure::Trapped(record) => Self::WorkerDied(WorkerDeath::new(
                WorkerDeathKind::HardTrap,
                u32::from(record.code.0),
            )),
            other => Self::Transport(io::Error::other(format!("{other:?}"))),
        }
    }
}

// 只有子线程写入。持有句柄的一方必须在 RawJoin 取得完成回执后才可读取。
struct Packet<T>(UnsafeCell<Option<std::thread::Result<T>>>);
unsafe impl<T: Send> Sync for Packet<T> {}

pub struct JoinHandle<T> {
    thread: <Platform as RawThread>::Handle,
    result: Arc<Packet<T>>,
}

impl<T: Send + 'static> JoinHandle<T> {
    pub(crate) fn spawn(
        name: String,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> io::Result<Self> {
        Self::submit(name, work, false)
    }

    pub(crate) fn spawn_ready(
        name: String,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> io::Result<Self> {
        if !Platform::can_block_current_thread() {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "当前宿主线程禁止等待 Worker 启动",
            ));
        }
        let handle = Self::submit(name, work, true)?;
        handle
            .thread
            .wait_ready(std::time::Duration::from_secs(10))?;
        Ok(handle)
    }

    fn submit(
        name: String,
        work: impl FnOnce() -> T + Send + 'static,
        requires_ready: bool,
    ) -> io::Result<Self> {
        let result = Arc::new(Packet(UnsafeCell::new(None)));
        let writer = result.clone();
        let thread = Platform::submit(
            RawThreadConfig {
                name: Some(name),
                stack_size: None,
            },
            Box::new(move || {
                let value = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work));
                // 即使发生 unwind，此 FnOnce 仍独占写权限。
                unsafe { *writer.0.get() = Some(value) };
            }),
            requires_ready,
        )
        .map_err(|e| io::Error::other(format!("{e:?}")))?;
        Ok(Self { thread, result })
    }

    pub fn join(self) -> Result<T, JoinFailure> {
        self.thread.join_released()?;
        Arc::into_inner(self.result)
            .expect("物理退出前必须释放线程的结果引用")
            .0
            .into_inner()
            .expect("完成回执必须晚于结果发布")
            .map_err(JoinFailure::PanicPayload)
    }
}
