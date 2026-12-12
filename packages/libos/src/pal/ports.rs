//! 四个平台端口的语义契约。本文件不允许出现平台条件编译。
//!
//! 全局约束：
//! - 热路径参数、线程标识、错误码都用定长数值或枚举，热路径上不分配 `String`。
//!   线程名是 spawn 的冷路径边界，可以例外。
//! - 可恢复错误以结构化结果返回，包括阻塞限制、宿主拒绝和已记录的熔断。
//! - 平台或程序不变量失败显式 panic，例如 futex 返回契约外的 errno。
//! - 进程级异常可能终止执行，无法保证返回或生成 `FaultRecord`。
//! - 所有方法都是关联函数，经 [`super::Platform`] 静态分发。

use core::num::NonZeroUsize;
use core::sync::atomic::AtomicU32;
use core::time::Duration;

// ───────────────────────────── 共享错误类型 ─────────────────────────────

/// 在不允许阻塞的线程上（浏览器主线程）请求阻塞。
///
/// 浏览器主线程调用 `Atomics.wait` 会抛出 `TypeError`；端口必须在调用前识别出来，
/// 改为返回这个错误，不得把 JS 异常漏给调用方。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WaitForbidden;

/// 故障类别的数值码。码表在填充阶段定义，冷路径再映射成可读文本。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct FaultCode(pub u16);

impl FaultCode {
    /// 受管线程的入口发生 panic。
    pub const PANIC: Self = Self(1);
}

/// 一次受管线程异常终止的结构化记录。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FaultRecord {
    pub code: FaultCode,
    /// 出事的逻辑线程编号：与 [`RawJoin::thread_id`] 同一编号空间，进程内单调、永不复用。
    pub thread_id: u64,
    /// 首个故障之后又报告了多少次，用于级联计数。
    pub cascade: u32,
}

// ───────────────────────────── Port 1：Futex ─────────────────────────────

/// [`RawFutex::wait32`] 的三种正常结局。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FutexWaitOutcome {
    /// 被唤醒。注意可能是虚假唤醒，调用方必须在循环中重验条件。
    Woken,
    /// 调用瞬间 `atom != expected`，没有挂起。
    ValueMismatch,
    /// 超时。
    TimedOut,
}

/// 32 位原子字上的等待与唤醒。
///
/// 不变量：
/// 1. **原子预检**：调用瞬间若 `atom.load() != expected`，立刻返回 `ValueMismatch`，
///    绝不挂起。这样就不存在丢失唤醒的窗口。
/// 2. **允许虚假唤醒**：`Woken` 不保证业务条件已经成立。
/// 3. **单调超时**：`timeout` 按单调时钟计时；`Some(Duration::ZERO)` 只做比较、不休眠。
/// 4. `wake_*` 在任何线程都能调用，包括浏览器主线程；`wait32` 不行。
pub(crate) trait RawFutex {
    /// 当前线程能否阻塞。浏览器主线程返回 `false`，其余返回 `true`。
    fn can_block_current_thread() -> bool;

    /// 若 `*atom == expected` 就挂起，直到被唤醒或超时。
    fn wait32(
        atom: &AtomicU32,
        expected: u32,
        timeout: Option<Duration>,
    ) -> Result<FutexWaitOutcome, WaitForbidden>;

    /// 最多唤醒一个等待者，返回实际唤醒的数量。
    fn wake_one(atom: &AtomicU32) -> u32;

    /// 唤醒全部等待者，返回实际唤醒的数量。
    fn wake_all(atom: &AtomicU32) -> u32;
}

// ───────────────────────────── Port 2：Clock ─────────────────────────────

/// 休眠未完成的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SleepFailure {
    /// 当前线程不允许阻塞。
    Forbidden(WaitForbidden),
    /// 全局熔断打断休眠。
    WorldAborted(FaultRecord),
}

/// 跨线程单调纳秒时钟与休眠。
///
/// 不变量：
/// 1. **因果单调**：线程 A 读到 `t1`，经 Release/Acquire 同步传给线程 B（包括后来扩池
///    拉起的新 Worker），B 再读到的 `t2` 必须满足 `t2 >= t1`。WASM 端必须消除每个
///    Worker 的 `performance.timeOrigin` 偏移（Carbon §5.1）。
/// 2. 与墙钟无关，不受 NTP 回拨影响。
/// 3. `now_ns` 在任何线程都能调用；`sleep` 不能在浏览器主线程调用。
pub(crate) trait RawClock {
    /// 从进程（页面）级锚点起算的单调纳秒数。
    fn now_ns() -> u64;

    /// 至少休眠 `duration`，或在观察到熔断时返回根因。
    fn sleep(duration: Duration) -> Result<(), SleepFailure>;
}

// ───────────────────────────── Port 3：Thread ─────────────────────────────

/// 线程入口。输出值 `T` 的传递由上层门面负责，端口只搬运已擦除类型的闭包。
pub(crate) type RawEntry = Box<dyn FnOnce() + Send + 'static>;

/// spawn 参数，属于冷路径。
#[derive(Debug, Clone, Default)]
pub(crate) struct RawThreadConfig {
    /// 诊断用线程名，对应 `std::thread::Builder::name`。
    pub name: Option<String>,
    /// 栈大小，单位字节；`None` 表示用平台默认值。
    pub stack_size: Option<usize>,
}

/// spawn 失败的结构化分类。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SpawnFailure {
    /// WASM 端：Worker 池尚未初始化。
    PoolNotInitialized,
    /// 达到显式配置的安全上限。默认没有上限（用户："不许池宽封顶"）。
    HardLimitExceeded { limit: u32 },
    /// 栈大小不合法，例如为 0、按宿主页上取整不可表示或超过线性内存余量。
    InvalidStackSize { requested: usize },
    /// 宿主拒绝创建，比如 OS 返回错误或浏览器拒绝 `new Worker`。
    HostRefused { kind: std::io::ErrorKind },
    /// 同步提交抛出异常，保留宿主提供的错误上下文。
    SubmissionFailed { detail: String, truncated: bool },
    /// 全局已熔断，拒绝创建新线程。
    WorldAborted(FaultRecord),
}

/// join 失败的结构化分类。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RawJoinFailure {
    /// 线程以 panic 结束（Native），或 panic 后 trap（WASM）。
    Panicked(FaultRecord),
    /// WASM 运行时 trap，或栈 canary 被破坏。
    Trapped(FaultRecord),
    /// 线程试图 join 自己，对应 POSIX `EDEADLK`。
    SelfJoin,
    /// 在不可阻塞的线程上 join。
    Forbidden(WaitForbidden),
    /// 全局熔断打断等待。消费句柄后，平台仍负责释放宿主线程资源。
    WorldAborted(FaultRecord),
    /// WASM 已确认逻辑完成与 TLS 清理，故障打断了物理退出回执。
    PhysicalExitUnconfirmed(FaultRecord),
}

/// 1:1 阻塞线程的创建与汇合。
///
/// 不变量：
/// 1. **阻塞进展保证**：每个已 spawn 的线程独占一个宿主执行流（OS 线程或
///    DedicatedWorker）。任意多个线程阻塞时，后续 spawn 照样能得到执行载体并推进。
///    WASM 端超过预热基数就扩池，不封顶。
/// 2. **spawn 不阻塞调用方**：spawn 之后立刻阻塞在屏障上也不会死锁。
///    这条要防的是 Emscripten 的"第 17 个线程卡死"。
/// 3. **线程编号唯一**：[`RawJoin::thread_id`] 进程内严格递增，Worker 复用时也不回绕。
/// 4. `join` 成功时，线程局部析构已经执行完。Native 指退出标记之前的 Rust ELF TLS 析构。
///    此标记位于 POSIX key 析构阶段，后续 key 析构和 libc 收尾可能仍在进行。
///    WASM 在该逻辑线程的独立实例中运行 std TLS 析构器，物理 Worker 可以复用。
pub(crate) trait RawThread {
    type Handle: RawJoin;

    /// Native 返回 `sched_getaffinity` 可用的核数；WASM 返回预热基数（`hardwareConcurrency`）。
    fn available_parallelism() -> Result<NonZeroUsize, SpawnFailure>;

    /// 创建线程，立即返回句柄。
    fn spawn(config: RawThreadConfig, entry: RawEntry) -> Result<Self::Handle, SpawnFailure>;

    /// 让出当前执行流（提示）。
    fn yield_now();
}

/// spawn 得到的句柄。丢弃句柄即 detach，绝不阻塞。
pub(crate) trait RawJoin: Send + 'static {
    fn thread_id(&self) -> u64;
    /// 入口已结束的非阻塞观测。Native 仍可能在运行 TLS 析构或宿主退出流程。
    fn is_finished(&self) -> bool;
    /// 等待目标的逻辑完成并消费句柄。逻辑完成的边界是目标发布退出标记。
    /// 退出标记先于熔断时交付目标结果；熔断先到时返回 `WorldAborted` 及根因。
    /// WASM 用同一任务字裁定目标退出标记和熔断通知的先后。
    /// 目标线程自身已发布的首个 panic 优先保留为 `Panicked`。
    /// `WorldAborted` 仅用于已熔断的路径。
    ///
    /// Native 专属说明：健康时继续等待 OS 线程可物理回收。熔断时若仍不可回收，
    /// 句柄交由 detach 路径，后续 POSIX key 析构和 libc 收尾可继续进行。
    fn join(self) -> Result<(), RawJoinFailure>;
}

// ───────────────────────────── Port 4：Fault ─────────────────────────────

/// 结构化故障记录与全员熔断。
///
/// 不变量：
/// 1. **首个故障胜出**：第一个被选中的根因候选永久保留，其他报告只累加 `cascade`。
/// 2. **熔断唤醒**：`report` 返回前发布根因并通知等待者。长期等待（屏障、join、sleep）
///    须能被熔断打断。观察到熔断时，`poll` 可读取完整根因。
/// 3. `report` 与 `poll` 不阻塞、不分配，可在 trap 恢复路径上调用。
pub(crate) trait RawFault {
    /// 报告根因候选。输入的 `cascade` 不参与计数。
    fn report(record: FaultRecord);
    fn poll() -> Option<FaultRecord>;

    /// 只需要健康标志的热循环可省去根因解码。取根因仍调用 poll。
    fn is_healthy() -> bool {
        Self::poll().is_none()
    }

    /// 健康时等待熔断通知。已熔断时返回 `ValueMismatch`，唤醒后以 `poll` 重验根因。
    fn wait_while_healthy(timeout: Option<Duration>) -> Result<FutexWaitOutcome, WaitForbidden>;
}
