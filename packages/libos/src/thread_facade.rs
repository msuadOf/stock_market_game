//! 线程门面：向 LibOS 与宿主提供同一套 `spawn` / `join` /
//! `available_parallelism` 生产使用面，屏蔽两端线程模型差异。
//!
//! 通用入口为 `WorkerHandle`。Builder 和 JoinHandle 保留为 std 兼容接口，
//! 不需要为平台写条件编译。
//!
//! 两端差异：
//! - **Native**：`pub use std::thread::{Builder, JoinHandle,
//!   available_parallelism}`——编译期符号别名，零运行期间接。
//! - **WASM**：由 R+C 池执行闭包，join 等待独立实例释放后的完成回执。

// ---------------------------------------------------------------------------
// native：编译期符号别名（§0——零运行期间接；asm 对照留证于 agents 台账）。
// ---------------------------------------------------------------------------
#[cfg(not(target_family = "wasm"))]
pub use crate::pal::native_facade::{available_parallelism, Builder, JoinHandle};

use std::{any::Any, fmt, io};

/// facade arena 既有 slot 上限，供宿主在分配前显式校验容量。
pub const FACADE_SLOT_MAX_CAPACITY: u32 = 1 << 20;

/// Shared slot 中实际观察到的终态，不等同于可重抛的 Rust panic payload。
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkerDeathKind {
    Panic,
    HardTrap,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WorkerDeath {
    pub kind: WorkerDeathKind,
    pub code: u32,
}

impl WorkerDeath {
    pub const fn new(kind: WorkerDeathKind, code: u32) -> Self {
        Self { kind, code }
    }
}

impl fmt::Display for WorkerDeath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let kind = match self.kind {
            WorkerDeathKind::Panic => "PANIC",
            WorkerDeathKind::HardTrap => "HARDTRAP",
        };
        write!(
            f,
            "FACADE_DEAD_{kind}:0x{:X}（worker 死亡信号，§8.2.2）",
            self.code
        )
    }
}

impl std::error::Error for WorkerDeath {}

/// 已返回的业务结果仍是 T。只有 PanicPayload 携带能原样重抛的 payload。
#[derive(Debug)]
pub enum JoinFailure {
    PanicPayload(Box<dyn Any + Send>),
    WorkerDied(WorkerDeath),
    Transport(io::Error),
}

/// 共同控制流需要的失败分类，不把 panic 载荷是否可重抛绑定到宿主名。
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum JoinFailureClass {
    PanicPayload,
    WorkerDied(WorkerDeath),
    Transport,
}

impl JoinFailure {
    pub fn class(&self) -> JoinFailureClass {
        match self {
            Self::PanicPayload(_) => JoinFailureClass::PanicPayload,
            Self::WorkerDied(death) => JoinFailureClass::WorkerDied(*death),
            Self::Transport(_) => JoinFailureClass::Transport,
        }
    }

    /// 只有可重抛的任务 panic 才移交实际 payload；其余错误原样退还调用方。
    pub fn into_panic_payload(self) -> Result<Box<dyn Any + Send>, Self> {
        match self {
            Self::PanicPayload(payload) => Ok(payload),
            other => Err(other),
        }
    }
}

impl fmt::Display for JoinFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PanicPayload(payload) => {
                if let Some(message) = payload.downcast_ref::<String>() {
                    f.write_str(message)
                } else if let Some(message) = payload.downcast_ref::<&str>() {
                    f.write_str(message)
                } else {
                    write!(
                        f,
                        "非字符串 panic payload，type_id={:?}",
                        payload.as_ref().type_id()
                    )
                }
            }
            Self::WorkerDied(death) => fmt::Display::fmt(death, f),
            Self::Transport(error) => write!(f, "kind={:?}；{error}", error.kind()),
        }
    }
}

impl std::error::Error for JoinFailure {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::PanicPayload(_) => None,
            Self::WorkerDied(death) => Some(death),
            Self::Transport(error) => Some(error),
        }
    }
}

impl From<io::Error> for JoinFailure {
    fn from(error: io::Error) -> Self {
        match error
            .get_ref()
            .and_then(|source| source.downcast_ref::<WorkerDeath>())
        {
            Some(death) => Self::WorkerDied(*death),
            None => Self::Transport(error),
        }
    }
}

/// 消费线程句柄。Native 保留 std 句柄，不为归一 join 增加调度或堆分配。
#[inline]
pub fn join_worker<T: Send + 'static>(handle: JoinHandle<T>) -> Result<T, JoinFailure> {
    #[cfg(not(target_family = "wasm"))]
    return handle.join().map_err(JoinFailure::PanicPayload);
    #[cfg(target_family = "wasm")]
    return handle.join();
}

/// 跨宿主的 worker 所有权句柄。底层句柄不暴露给 runtime，join 只可消费一次。
#[repr(transparent)]
pub struct WorkerHandle<T>(JoinHandle<T>);

#[cfg(target_family = "wasm")]
use crate::pal::wasm_thread as pooled;

impl<T: Send + 'static> WorkerHandle<T> {
    /// 两端分别交给 OS 线程和 R+C 池；本层不分配或另加调度。
    #[inline]
    pub fn spawn(name: String, work: impl FnOnce() -> T + Send + 'static) -> io::Result<Self> {
        Builder::new().name(name).spawn(work).map(Self)
    }

    /// 构造边界需要启动保证时使用；WASM 等待入口回执，最长 10 秒。
    #[inline]
    pub fn spawn_ready(
        name: String,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> io::Result<Self> {
        #[cfg(not(target_family = "wasm"))]
        return Self::spawn(name, work);
        #[cfg(target_family = "wasm")]
        return pooled::JoinHandle::spawn_ready(name, work).map(Self);
    }

    #[inline]
    pub fn join(self) -> Result<T, JoinFailure> {
        join_worker(self.0)
    }

    /// Native 验证通过 std 观察线程是否退出；生产 runtime 无需轮询句柄。
    #[cfg(all(not(target_family = "wasm"), feature = "verification-harness"))]
    pub fn is_finished(&self) -> bool {
        self.0.is_finished()
    }

    /// R+C 完成回执与 Native 句柄都没有共享 arena 槽号。
    #[cfg(feature = "verification-harness")]
    pub fn join_index(&self) -> Option<u32> {
        None
    }
}

/// 内联计算兼容层的逻辑分块宽度，不是实际线程数，也不用于规划宿主容量。
/// Native 保留按 OS 资源提示分块的历史行为；Browser 内联执行，不报告虚构的硬件宽度。
pub fn default_inline_chunk_width() -> io::Result<std::num::NonZeroUsize> {
    #[cfg(not(target_family = "wasm"))]
    return available_parallelism();
    #[cfg(target_family = "wasm")]
    return Ok(std::num::NonZeroUsize::MIN);
}

/// 当前 Worker 的阻塞睡眠；Browser 须由支持原子等待的 Worker 调用。
#[cfg(not(target_family = "wasm"))]
pub use crate::pal::native_facade::sleep_current;
/// 检查宿主角色后，按 std 的语义至少睡满指定时长。
#[cfg(target_family = "wasm")]
pub fn sleep_current(duration: std::time::Duration) {
    use crate::pal::{Platform, RawFutex};
    assert!(
        Platform::can_block_current_thread(),
        "当前宿主线程禁止阻塞休眠"
    );
    std::thread::sleep(duration);
}
/// 请求底座调度器让位；只是调度提示，不保证其他任务被执行，不用于协议正确性。
#[cfg(not(target_family = "wasm"))]
pub use crate::pal::native_facade::yield_hint;
#[cfg(target_family = "wasm")]
pub fn yield_hint() {
    <crate::pal::Platform as crate::pal::RawThread>::yield_now()
}
/// 当前线程是否正处于 panic 展开中（编译期符号别名，零运行期间接）。
#[cfg(not(target_family = "wasm"))]
pub use crate::pal::native_facade::panicking;
#[cfg(target_family = "wasm")]
pub use std::thread::panicking;

/// 借用任务的内联执行器。两端均在调用线程立即完成，不创建池、不分配或隐式派发。
/// 需要并发进度的业务应使用独立的持久 `WorkerHandle`，不能假定这里另有消费线程。
pub struct InlineScope<'scope>(std::marker::PhantomData<&'scope ()>);

impl<'scope> InlineScope<'scope> {
    #[inline]
    pub fn spawn<F>(&self, work: F)
    where
        F: FnOnce(&Self) + Send + 'scope,
    {
        work(self);
    }

    /// 短借用在调用返回前结束，可直接写入调用线程持有的 FIFO。
    #[inline]
    pub fn run<R>(&self, work: impl FnOnce() -> R) -> R {
        work()
    }
}

#[inline]
pub fn inline_scope<'scope, R>(work: impl FnOnce(&InlineScope<'scope>) -> R) -> R {
    work(&InlineScope(std::marker::PhantomData))
}

// ---------------------------------------------------------------------------
// wasm32：槽协议接线（R4a 阶段 2，设计 §12-14）。native 侧零影响——本段
// 仅 wasm 编译；协议核心见 crate::facade_slot。
// ---------------------------------------------------------------------------
#[cfg(target_family = "wasm")]
use crate::pal::wasm_facade as wasm_impl;

#[cfg(target_family = "wasm")]
pub use wasm_impl::{
    auxiliary_tombstone, available_parallelism, bind_auxiliary_tombstone, bind_tombstone_ingress,
    bind_tombstone_publisher, child_trampoline, facade_layout, init_tombstone_primary,
    init_wasm_facade, Builder, JoinHandle,
};
#[cfg(all(target_family = "wasm", feature = "verification-harness"))]
#[doc(hidden)]
pub use wasm_impl::{verification_pool_fault, verification_spawn_detached_death};

#[cfg(any(test, feature = "verification-harness", feature = "pal-probe"))]
pub fn public_handle_contract() {
    use crate::thread_facade::WorkerHandle;
    #[derive(Debug, PartialEq)]
    struct SessionError(u32);
    struct OnExit(std::sync::mpsc::Sender<()>);
    impl Drop for OnExit {
        fn drop(&mut self) {
            let mut guard =
                crate::lifecycle::ShutdownWake::<(), ()>::for_workers(&[], &[], || (), || ());
            guard
                .drop_untransferred(&std::sync::atomic::AtomicBool::new(false), true)
                .unwrap()
                .report(1, &["cleanup".into()]);
            self.0.send(()).unwrap();
        }
    }
    let (finished, observed) = std::sync::mpsc::channel();
    let detached =
        WorkerHandle::spawn("detached".into(), move || finished.send(73).unwrap()).unwrap();
    drop(detached);
    assert_eq!(observed.recv().unwrap(), 73);
    let (tx, rx) = std::sync::mpsc::channel();
    let survivor =
        WorkerHandle::spawn("second-session".into(), move || rx.recv().unwrap()).unwrap();
    let (cleaned, cleanup) = std::sync::mpsc::channel();
    let failing = WorkerHandle::spawn("first-session".into(), move || {
        let _cleanup = OnExit(cleaned);
        std::panic::panic_any(SessionError(73));
    })
    .unwrap();
    let error = failing.join().unwrap_err().into_panic_payload().unwrap();
    assert_eq!(*error.downcast::<SessionError>().unwrap(), SessionError(73));
    cleanup.recv().unwrap();
    tx.send(42).unwrap();
    assert_eq!(survivor.join().unwrap(), 42);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// §0 合同：native 门面的三个符号就是 std::thread 本体（re-export，
    /// 非包装类型/包装函数）。
    #[cfg(not(target_family = "wasm"))]
    #[test]
    fn native_门面即std_thread本体() {
        assert_eq!(
            std::any::type_name::<Builder>(),
            std::any::type_name::<std::thread::Builder>()
        );
        assert_eq!(
            std::any::type_name::<JoinHandle<u8>>(),
            std::any::type_name::<std::thread::JoinHandle<u8>>()
        );
        // 函数指针同一：available_parallelism 是同一个静态符号。
        let facade_fn: fn() -> std::io::Result<std::num::NonZeroUsize> = available_parallelism;
        let std_fn: fn() -> std::io::Result<std::num::NonZeroUsize> =
            std::thread::available_parallelism;
        assert_eq!(facade_fn as usize, std_fn as usize);
    }

    /// spawn/join 经统一的 WorkerHandle，spawn 失败面保持 io::Result。
    #[cfg(not(target_family = "wasm"))]
    #[test]
    fn 命名spawn_join经门面往返() {
        let handle = WorkerHandle::spawn("facade-probe".to_owned(), || 41 + 1)
            .expect("native spawn 经门面不应失败");
        assert_eq!(handle.join().expect("join 不应失败"), 42);
    }

    #[cfg(not(target_family = "wasm"))]
    #[test]
    fn 原生join保留真实panic载荷() {
        let handle: WorkerHandle<()> =
            WorkerHandle::spawn("facade-panic".to_owned(), || std::panic::panic_any(42_u32))
                .expect("native spawn 不应失败");
        let Err(JoinFailure::PanicPayload(payload)) = handle.join() else {
            panic!("只有真实 Native panic 应携带原载荷");
        };
        assert_eq!(payload.downcast_ref::<u32>(), Some(&42));
    }

    /// available_parallelism 经门面可用（compute.rs T3 形态）。
    #[cfg(not(target_family = "wasm"))]
    #[test]
    fn available_parallelism经门面可用() {
        let width = available_parallelism().expect("native 宽度探测不应失败");
        assert!(width.get() >= 1);
    }
}
