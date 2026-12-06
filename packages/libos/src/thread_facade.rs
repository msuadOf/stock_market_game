//! 线程门面：向 LibOS 与宿主提供同一套 `spawn` / `join` /
//! `available_parallelism` 生产使用面，屏蔽两端线程模型差异。
//!
//! 通用职责：调用方以与 `std::thread` 相同的语义创建与汇合线程，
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

/// 已返回的业务结果仍是 T。只有 NativePanic 携带能原样重抛的 payload。
#[derive(Debug)]
pub enum JoinFailure {
    NativePanic(Box<dyn Any + Send>),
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
            Self::NativePanic(_) => JoinFailureClass::PanicPayload,
            Self::WorkerDied(death) => JoinFailureClass::WorkerDied(*death),
            Self::Transport(_) => JoinFailureClass::Transport,
        }
    }

    /// 只有可重抛的任务 panic 才移交实际 payload；其余错误原样退还调用方。
    pub fn into_panic_payload(self) -> Result<Box<dyn Any + Send>, Self> {
        match self {
            Self::NativePanic(payload) => Ok(payload),
            other => Err(other),
        }
    }
}

impl fmt::Display for JoinFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NativePanic(payload) => {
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
            Self::NativePanic(_) => None,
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
    return handle.join().map_err(JoinFailure::NativePanic);
    #[cfg(target_family = "wasm")]
    return handle.join();
}

/// 跨宿主的 worker 所有权句柄。底层句柄不暴露给 runtime，join 只可消费一次。
#[repr(transparent)]
pub struct WorkerHandle<T>(JoinHandle<T>);

#[cfg(target_family = "wasm")]
mod pooled {
    use super::*;
    use crate::pal::{Platform, RawFutex, RawJoinFailure, RawThread, RawThreadConfig};
    use std::cell::UnsafeCell;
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

    // As in std::thread's result packet, only the child writes. The owning
    // handle may read only after RawJoin has acquired the completion receipt.
    struct Packet<T>(UnsafeCell<Option<std::thread::Result<T>>>);
    unsafe impl<T: Send> Sync for Packet<T> {}

    pub struct JoinHandle<T> {
        thread: <Platform as RawThread>::Handle,
        result: Arc<Packet<T>>,
    }

    impl<T: Send + 'static> JoinHandle<T> {
        pub(super) fn spawn(
            name: String,
            work: impl FnOnce() -> T + Send + 'static,
        ) -> io::Result<Self> {
            Self::submit(name, work, false)
        }

        pub(super) fn spawn_ready(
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
                    // This FnOnce owns the only writer, including on unwind.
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
                .map_err(JoinFailure::NativePanic)
        }
    }
}

impl<T: Send + 'static> WorkerHandle<T> {
    /// 两端分别交给 OS 线程和 Worker slot；本层不分配或另加调度。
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

/// 内联计算兼容层的逻辑分块宽度，不是实际线程数，也不用于规划 World。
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
mod wasm_impl {
    use std::io;
    use std::num::NonZeroUsize;
    use std::sync::{Arc, OnceLock};

    pub use super::pooled::JoinHandle;
    use crate::facade_slot::arena::SlotArena;
    use crate::facade_slot::codec::GEN_BITS_DEFAULT;
    use crate::facade_slot::platform::WasmFacadePlatform;
    use crate::facade_slot::roles::{trampoline_run, TrampolineExit};

    /// facade 运行时（arena 单例；容量由宿主按 2×(G+N+2) 传入——并行参数
    /// 不写死，无默认容量隐式初始化）。init 须在单线程期（facade init，
    /// §12.1.6：arena 预划拨）完成；未初始化的 spawn = 显式 Unsupported。
    static RUNTIME: OnceLock<Arc<SlotArena>> = OnceLock::new();

    /// facade init：arena 单线程期划拨（宿主 bootstrap 在 substrate 就绪后
    /// 调 `facade_slot_init`；容量 = 2×(G+N+2)）。
    pub fn init_wasm_facade(capacity: u32) -> Result<(), &'static str> {
        extern "C" {
            fn wasm_tombstone_std_marker() -> u32;
        }
        if unsafe { wasm_tombstone_std_marker() } != 0x57325431 {
            return Err("WASM std tombstone 版本标记不匹配");
        }
        RUNTIME
            .set(Arc::new(SlotArena::alloc(capacity, GEN_BITS_DEFAULT)))
            .map_err(|_| {
                "facade runtime 已初始化（重复 init 拒绝——换实例走整实例废弃，非重初始化）"
            })
    }

    fn runtime() -> io::Result<Arc<SlotArena>> {
        RUNTIME.get().cloned().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::Unsupported,
                "wasm32 facade runtime 未初始化：宿主 bootstrap 须先调 facade_slot_init（容量 2×(G+N+2)，§12.1.6）",
            )
        })
    }

    /// 初始化 primary/ingress/publisher 记录，primary TLS 在返回前完成绑定。
    pub fn init_tombstone_primary() -> Result<(u32, u32, u32, u32), &'static str> {
        crate::wasm_tombstone::init_primary()
    }

    /// 在 ingress 首次业务调用前验证并绑定预登记记录。
    pub fn bind_tombstone_ingress(address: u32, worker_id: u32) -> Result<(), &'static str> {
        crate::wasm_tombstone::bind_ingress(address, worker_id)
    }

    /// 在 publisher 首次发送前验证并绑定预登记记录及保留身份。
    pub fn bind_tombstone_publisher(address: u32, worker_id: u32) -> Result<(), &'static str> {
        crate::wasm_tombstone::bind_publisher(address, worker_id)
    }

    pub fn auxiliary_tombstone() -> Result<u32, &'static str> {
        crate::wasm_tombstone::auxiliary_address()
    }

    pub fn bind_auxiliary_tombstone(address: u32) -> Result<(), &'static str> {
        crate::wasm_tombstone::bind_auxiliary(address)
    }

    /// 子 trampoline 导出入口（子 Worker bootstrap 调）：返回 0=Ran、
    /// 1=Superseded；协议违约 panic ⇒ trap ⇒ 宿主 D5（§8.2.2）。
    pub fn child_trampoline(slot: u32, gen: u32, worker_id: u32) -> u32 {
        let arena = RUNTIME.get().expect(
            "facade_child_trampoline 在 runtime 未初始化时不可达（spawn 先行 ⇒ init 先行）",
        );
        match trampoline_run(&**arena, &WasmFacadePlatform, slot, gen, worker_id) {
            TrampolineExit::Ran => 0,
            TrampolineExit::Superseded => 1,
        }
    }

    pub struct Builder {
        name: Option<String>,
    }

    impl Builder {
        pub fn new() -> Builder {
            Builder { name: None }
        }

        pub fn name(mut self, name: String) -> Builder {
            self.name = Some(name);
            self
        }

        /// 槽协议 spawn（§12.1.2 H1-H5 + §13.1 谓词等待）。未初始化、
        /// 池耗尽或超时均返回显式 io::Error。
        pub fn spawn<F, T>(self, f: F) -> io::Result<JoinHandle<T>>
        where
            F: FnOnce() -> T + Send + 'static,
            T: Send + 'static,
        {
            JoinHandle::spawn(self.name.unwrap_or_default(), f)
        }
    }

    impl Default for Builder {
        fn default() -> Self {
            Builder::new()
        }
    }

    pub fn available_parallelism() -> io::Result<NonZeroUsize> {
        use crate::pal::{Platform, RawThread};
        Platform::available_parallelism().map_err(|error| io::Error::other(format!("{error:?}")))
    }

    /// 验证专用：观察 R+C 池故障根因，不创建任务所有者。
    #[cfg(feature = "verification-harness")]
    #[doc(hidden)]
    pub fn verification_pool_fault() -> Option<(u16, u64, u32)> {
        use crate::pal::{Platform, RawFault};
        Platform::poll().map(|fault| (fault.code.0, fault.thread_id, fault.cascade))
    }

    /// 验证专用：创建无 join owner 的 RawThread 故障任务，并先 drop 句柄再放行。
    #[cfg(feature = "verification-harness")]
    #[doc(hidden)]
    pub fn verification_spawn_detached_death(mode: u32) -> Result<(), String> {
        use crate::pal::{Platform, RawThread, RawThreadConfig};

        let (release, released) = std::sync::mpsc::channel();
        let handle = Platform::spawn(
            RawThreadConfig {
                name: Some("verification-death".to_owned()),
                stack_size: None,
            },
            Box::new(move || {
                released.recv().expect("verification death 释放栏杆");
                match mode {
                    0 => panic!("真实 Worker panic 消息"),
                    1 => std::panic::panic_any(String::from("动态 payload")),
                    2 => core::arch::wasm32::unreachable(),
                    _ => unreachable!("未知 verification death 模式"),
                }
            }),
        )
        .map_err(|error| format!("verification death spawn 失败：{error:?}"))?;
        drop(handle);
        release
            .send(())
            .map_err(|_| "verification death 任务提前断开".to_owned())?;
        Ok(())
    }

    /// 布局信息（宿主监督者建 Int32Array 视图用；wasm32 地址 u32）。
    pub struct FacadeLayoutInfo {
        pub base_addr: u32,
        pub header_words: u32,
        pub slot_stride: u32,
        pub join_stride: u32,
        pub capacity: u32,
        pub gen_bits: u32,
    }

    pub fn facade_layout() -> io::Result<FacadeLayoutInfo> {
        let arena = runtime()?;
        Ok(FacadeLayoutInfo {
            base_addr: arena.shared_words_addr() as u32,
            header_words: crate::facade_slot::arena::HEADER_WORDS as u32,
            slot_stride: crate::facade_slot::arena::SLOT_STRIDE as u32,
            join_stride: crate::facade_slot::arena::JOIN_STRIDE as u32,
            capacity: arena.capacity(),
            gen_bits: arena.gen_bits(),
        })
    }
}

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
        let Err(JoinFailure::NativePanic(payload)) = handle.join() else {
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
