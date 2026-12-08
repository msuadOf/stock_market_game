//! Linux GNU 64 位 Native 后端。使用 std 创建线程，使用 futex 等待。

use core::num::NonZeroUsize;
use core::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use core::time::Duration;
use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Instant;

use super::ports::{
    FaultCode, FaultRecord, FutexWaitOutcome, RawClock, RawEntry, RawFault, RawFutex, RawJoin,
    RawJoinFailure, RawThread, RawThreadConfig, SleepFailure, SpawnFailure, WaitForbidden,
};

static NEXT_THREAD_ID: AtomicU64 = AtomicU64::new(1);

// 每个 FaultCode 有一个单写槽。非零 thread_id 本身是槽的占用标记；thread_id == 0
// 直接编码在第二区间的索引中。每个索引都能定位完整记录，无需等报告者继续写入。
const FAULT_CODES: u32 = u16::MAX as u32 + 1;
static FAULT_THREAD_IDS: [AtomicU64; FAULT_CODES as usize] =
    [const { AtomicU64::new(0) }; FAULT_CODES as usize];
static FAULT_REPORTS: AtomicU64 = AtomicU64::new(0);
// 0 表示健康，其余值是已发布的根因索引，也是 futex 等待字。
static FAULT_WORD: AtomicU32 = AtomicU32::new(0);

// 首个成功发布该槽的致命线程以 Release CAS 写入完整快照。全局首因、此槽和实际
// 发出 SIGABRT 的线程各有独立顺序。整字为 0 表示记录缺席，运行中以单次 Acquire
// load 读取。调试器可从停稳的进程或 core dump 按目标字节序读取完整 8 字节。
// 位 0–15 是触发操作的 errno，位 16–31 是熔断唤醒的 errno，0 表示初次成功。
// 重试成功仍保留第一次唤醒的 errno，重试失败保留最后一次的 errno。0xffff 表示
// 无原始 errno。位 32–62 是 Linux TID（0 表示未知），位 63 是 FatalOperation。
static FATAL_DIAGNOSTIC: AtomicU64 = AtomicU64::new(0);

// 首个成功发布的可恢复完成唤醒故障，独立于全局首因和致命记录。高 32 位为 Linux
// TID（0 表示未知），低 32 位为原始 errno（u32::MAX 表示无法取得）。整字为 0
// 表示记录缺席，读取方式同 FATAL_DIAGNOSTIC。
#[used]
static RECOVERABLE_COMPLETION_WAKE_DIAGNOSTIC: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy)]
#[repr(u8)]
pub(super) enum FatalOperation {
    CompletionAndFaultWake = 0,
    ExitRegistration = 1,
}

#[cfg(test)]
thread_local! {
    static AFTER_CLAIM: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
    static AFTER_ENTRY_PENDING: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
    static BEFORE_TRY_JOIN: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
    static AFTER_HOST_WAIT: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
    static NEXT_WAKE_ERRORS: std::cell::Cell<Option<(i32, u32)>> = const { std::cell::Cell::new(None) };
    static BEFORE_FATAL_ABORT: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(super) fn set_after_claim_hook(hook: impl FnOnce() + 'static) {
    AFTER_CLAIM.with(|slot| assert!(slot.replace(Some(Box::new(hook))).is_none()));
}

#[cfg(test)]
pub(super) fn set_after_host_wait_hook(hook: impl FnOnce() + 'static) {
    AFTER_HOST_WAIT.with(|slot| assert!(slot.replace(Some(Box::new(hook))).is_none()));
}

#[cfg(test)]
pub(super) fn set_before_try_join_hook(hook: impl FnOnce() + 'static) {
    BEFORE_TRY_JOIN.with(|slot| assert!(slot.replace(Some(Box::new(hook))).is_none()));
}

#[cfg(test)]
pub(super) fn set_after_entry_pending_hook(hook: impl FnOnce() + 'static) {
    AFTER_ENTRY_PENDING.with(|slot| assert!(slot.replace(Some(Box::new(hook))).is_none()));
}

#[cfg(test)]
pub(super) fn inject_wake_errors(errno: i32, count: u32) {
    assert!(count > 0);
    NEXT_WAKE_ERRORS.with(|slot| assert!(slot.replace(Some((errno, count))).is_none()));
}

#[cfg(test)]
static FAIL_EXIT_REGISTRATION: Mutex<Option<Box<dyn FnOnce() + Send>>> = Mutex::new(None);

#[cfg(test)]
pub(super) fn inject_exit_registration_error(before_failure: impl FnOnce() + Send + 'static) {
    let mut hook = FAIL_EXIT_REGISTRATION.lock().expect("登记注入锁已中毒");
    assert!(hook.replace(Box::new(before_failure)).is_none());
}

#[cfg(test)]
pub(super) fn set_before_fatal_abort_hook(hook: impl FnOnce() + 'static) {
    BEFORE_FATAL_ABORT.with(|slot| assert!(slot.replace(Some(Box::new(hook))).is_none()));
}

#[cfg(test)]
pub(super) fn fatal_diagnostic() -> u64 {
    FATAL_DIAGNOSTIC.load(Ordering::Acquire)
}

#[cfg(test)]
pub(super) fn recoverable_completion_wake_diagnostic() -> u64 {
    RECOVERABLE_COMPLETION_WAKE_DIAGNOSTIC.load(Ordering::Acquire)
}

#[cfg(test)]
static LAST_FAULT_WAKE_COUNT: AtomicU32 = AtomicU32::new(0);

#[cfg(test)]
pub(super) fn last_fault_wake_count() -> u32 {
    LAST_FAULT_WAKE_COUNT.load(Ordering::Relaxed)
}

#[cfg(test)]
pub(super) fn fault_wait_address() -> usize {
    FAULT_WORD.as_ptr().addr()
}

/// Native 平台后端（零大小类型，只用作静态分发的标记）。
pub(crate) struct NativePal;

impl RawFutex for NativePal {
    fn can_block_current_thread() -> bool {
        true
    }

    fn wait32(
        atom: &AtomicU32,
        expected: u32,
        timeout: Option<Duration>,
    ) -> Result<FutexWaitOutcome, WaitForbidden> {
        if atom.load(Ordering::Acquire) != expected {
            return Ok(FutexWaitOutcome::ValueMismatch);
        }
        if timeout == Some(Duration::ZERO) {
            return Ok(FutexWaitOutcome::TimedOut);
        }
        Ok(futex::wait(atom, expected, timeout))
    }

    fn wake_one(atom: &AtomicU32) -> u32 {
        futex::wake(atom, 1)
    }

    fn wake_all(atom: &AtomicU32) -> u32 {
        futex::wake(atom, i32::MAX)
    }
}

// 64 位 Linux 的 libc timespec 匹配 SYS_futex 的两个 64 位字段。
// FUTEX_WAIT_PRIVATE 接收相对超时；32 位 Linux 的旧 SYS_futex 可能使用 time32。
// 已在 x86_64 实跑；aarch64 未实跑。
mod futex {
    use super::{AtomicU32, Duration, FutexWaitOutcome, FAULT_WORD};
    use core::ptr;
    use std::io;
    use std::time::Instant;

    const _: () = {
        assert!(core::mem::size_of::<libc::timespec>() == 16);
        assert!(core::mem::offset_of!(libc::timespec, tv_nsec) == 8);
    };

    // Linux UAPI 的 struct futex_waitv；值与地址均为 __u64，末尾两字段为 __u32。
    #[repr(C)]
    struct Waiter {
        expected: u64,
        address: u64,
        flags: u32,
        reserved: u32,
    }

    const FUTEX_32: u32 = 2;
    const _: () = assert!(core::mem::size_of::<Waiter>() == 24);

    impl Waiter {
        fn new(atom: &AtomicU32, expected: u32) -> Self {
            Self {
                expected: u64::from(expected),
                address: atom.as_ptr().addr() as u64,
                flags: FUTEX_32 | libc::FUTEX_PRIVATE_FLAG as u32,
                reserved: 0,
            }
        }
    }

    pub(super) fn wait_for_entry_or_fault(done: &AtomicU32, expected: u32) {
        let waiters = [Waiter::new(done, expected), Waiter::new(&FAULT_WORD, 0)];
        // SAFETY：两个借用在 syscall 内有效，Waiter 匹配 futex_waitv 的 UAPI 布局。
        // 整体 flags 为 0，无 deadline。内核入队前会检查两个原子字的旧值。
        let result = unsafe {
            libc::syscall(
                libc::SYS_futex_waitv,
                waiters.as_ptr(),
                2_u32,
                0_u32,
                ptr::null::<libc::timespec>(),
                libc::CLOCK_MONOTONIC,
            )
        };
        if result >= 0 {
            return;
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::EAGAIN | libc::EINTR) => {}
            Some(libc::ENOSYS | libc::EPERM) => {
                // 旧内核或 syscall 过滤器未提供 waitv。等待完成字，短期限重查熔断。
                wait(done, expected, Some(Duration::from_millis(5)));
            }
            errno => panic!("futex_waitv 违反契约，errno={errno:?}：{error}"),
        }
    }

    pub(super) fn wait(
        atom: &AtomicU32,
        expected: u32,
        timeout: Option<Duration>,
    ) -> FutexWaitOutcome {
        let start = timeout.map(|_| Instant::now());
        let mut remaining = timeout;
        loop {
            let timespec = remaining.map(|duration| libc::timespec {
                // 内核对极长等待也会封顶；先把秒数限制在 time_t 的表示范围内。
                tv_sec: libc::time_t::try_from(duration.as_secs()).unwrap_or(libc::time_t::MAX),
                tv_nsec: duration.subsec_nanos() as _,
            });
            let timeout_ptr = timespec.as_ref().map_or(ptr::null(), ptr::from_ref);
            // SAFETY：AtomicU32 的指针满足 futex 的 4 字节对齐要求，且等待期间借用一直有效。
            // 超时指针为空或指向本轮 syscall 存续期间有效的相对 timespec。
            let result = unsafe {
                libc::syscall(
                    libc::SYS_futex,
                    atom.as_ptr(),
                    libc::FUTEX_WAIT | libc::FUTEX_PRIVATE_FLAG,
                    expected,
                    timeout_ptr,
                )
            };
            if result == 0 {
                return FutexWaitOutcome::Woken;
            }
            let error = io::Error::last_os_error();
            match error.raw_os_error() {
                Some(libc::EAGAIN) => return FutexWaitOutcome::ValueMismatch,
                Some(libc::ETIMEDOUT) => return FutexWaitOutcome::TimedOut,
                Some(libc::EINTR) => {
                    if let Some((timeout, start)) = timeout.zip(start) {
                        let duration = timeout.saturating_sub(start.elapsed());
                        if duration.is_zero() {
                            return FutexWaitOutcome::TimedOut;
                        }
                        remaining = Some(duration);
                    }
                }
                errno => panic!("FUTEX_WAIT_PRIVATE 违反契约，errno={errno:?}：{error}"),
            }
        }
    }

    pub(super) fn try_wake(atom: &AtomicU32, limit: libc::c_int) -> io::Result<u32> {
        #[cfg(test)]
        if let Some((errno, count)) = super::NEXT_WAKE_ERRORS.take() {
            if count > 1 {
                super::NEXT_WAKE_ERRORS.set(Some((errno, count - 1)));
            }
            return Err(io::Error::from_raw_os_error(errno));
        }

        // SAFETY：AtomicU32 的对齐和借用有效性满足 futex 的要求。
        let result = unsafe {
            libc::syscall(
                libc::SYS_futex,
                atom.as_ptr(),
                libc::FUTEX_WAKE | libc::FUTEX_PRIVATE_FLAG,
                limit,
            )
        };
        // 成功时唤醒数至多为 limit，转换失败对应 syscall 返回 -1。
        u32::try_from(result).map_err(|_| io::Error::last_os_error())
    }

    pub(super) fn wake(atom: &AtomicU32, limit: libc::c_int) -> u32 {
        try_wake(atom, limit).unwrap_or_else(|error| panic!("FUTEX_WAKE_PRIVATE 违反契约：{error}"))
    }
}

fn monotonic_time() -> Duration {
    let mut time = core::mem::MaybeUninit::<libc::timespec>::zeroed();
    // SAFETY：time 指向对齐且可写的 timespec，clock_gettime 成功时填入时间。
    let time = unsafe {
        if libc::clock_gettime(libc::CLOCK_MONOTONIC, time.as_mut_ptr()) != 0 {
            panic!(
                "CLOCK_MONOTONIC 读取失败：{}",
                std::io::Error::last_os_error()
            );
        }
        time.assume_init()
    };
    Duration::new(
        time.tv_sec.try_into().expect("CLOCK_MONOTONIC 秒数为负"),
        time.tv_nsec
            .try_into()
            .expect("CLOCK_MONOTONIC 纳秒字段越界"),
    )
}

impl RawClock for NativePal {
    fn now_ns() -> u64 {
        static ANCHOR: OnceLock<Duration> = OnceLock::new();
        let anchor = *ANCHOR.get_or_init(monotonic_time);
        let elapsed = monotonic_time() - anchor;
        elapsed.as_nanos().try_into().expect("单调时间纳秒数越界")
    }

    fn sleep(duration: Duration) -> Result<(), SleepFailure> {
        let start = Instant::now();
        loop {
            let remaining = duration.saturating_sub(start.elapsed());
            if let Some(record) = Self::poll() {
                return Err(SleepFailure::WorldAborted(record));
            }
            if remaining.is_zero() {
                return Ok(());
            }
            Self::wait_while_healthy(Some(remaining)).map_err(SleepFailure::Forbidden)?;
        }
    }
}

const ENTRY_RETURNED: u32 = 1;
const ENTRY_PANICKED: u32 = 2;
pub(super) const COMPLETION_WAKE_FAILED: FaultCode = FaultCode(2);
pub(super) const EXIT_REGISTRATION_FAILED: FaultCode = FaultCode(3);

type JoinOutcome = thread::Result<Result<(), RawJoinFailure>>;

enum ExitOrder {
    BeforeFault,
    AfterFault,
}

#[derive(Default)]
struct Completion {
    exit_order: Option<ExitOrder>,
    outcome: Option<JoinOutcome>,
}

#[derive(Default)]
struct ExitState {
    entry_state: AtomicU32,
    completion: Mutex<Completion>,
}

impl ExitState {
    fn interrupted(&self, record: FaultRecord, thread_id: u64) -> RawJoinFailure {
        if self.entry_state.load(Ordering::Acquire) & ENTRY_PANICKED != 0 {
            // 目标在 report 和析构 payload 前发布本地 panic，因此后到的 panic 也可见。
            RawJoinFailure::Panicked(FaultRecord {
                code: FaultCode::PANIC,
                thread_id,
                cascade: 0,
            })
        } else {
            RawJoinFailure::WorldAborted(record)
        }
    }
}

fn exit_key() -> Result<libc::pthread_key_t, SpawnFailure> {
    // 多线程 fork 后继承的 PAL 状态仅支持子进程直接 exec。
    static KEY: OnceLock<libc::pthread_key_t> = OnceLock::new();
    static INITIALIZING: Mutex<()> = Mutex::new(());
    if let Some(&key) = KEY.get() {
        return Ok(key);
    }
    let _initializing = INITIALIZING.lock().expect("退出 key 初始化锁已中毒");
    if let Some(&key) = KEY.get() {
        return Ok(key);
    }
    let mut key = 0;
    // SAFETY：key 指向可写的 pthread_key_t，回调使用 pthread 要求的 ABI。
    let errno = unsafe { libc::pthread_key_create(&mut key, Some(stamp_exit)) };
    if errno != 0 {
        return Err(SpawnFailure::HostRefused {
            kind: std::io::Error::from_raw_os_error(errno).kind(),
        });
    }
    KEY.set(key).expect("退出 key 应只初始化一次");
    Ok(key)
}

unsafe extern "C" fn stamp_exit(ptr: *mut libc::c_void) {
    // SAFETY：每个目标只登记一次。glibc 清空 key 值再回调，取回登记时转移的 Arc。
    let state = unsafe { Arc::from_raw(ptr.cast::<ExitState>()) };
    // 已标记退出的判定点是此 POSIX key 析构中的 CAS。glibc 先清理 ELF TLS，再进入
    // POSIX key 析构。其它 key 析构、libc 收尾和内核退出仍可能在标记之后发生。
    // 与 joiner 共用完成槽锁，覆盖 CAS 与保存判定之间的间隔。此临界区没有用户代码
    // 或宿主回收操作。若熔断后的 joiner 先拿到锁，目标随后的 CAS 必定读到熔断。
    // 持锁者被宿主暂停时，joiner 仍要等它释放完成槽锁，等待没有墙钟上界。
    let mut completion = state.completion.lock().expect("发布退出标记前完成槽已中毒");
    // 0→0 的 RMW 与 report 的 0→根因 CAS 共用一个修改序。
    completion.exit_order = Some(
        if FAULT_WORD
            .compare_exchange(0, 0, Ordering::Acquire, Ordering::Acquire)
            .is_ok()
        {
            ExitOrder::BeforeFault
        } else {
            ExitOrder::AfterFault
        },
    );
}

/// Native 线程句柄。丢弃 std 句柄时，std 负责 detach。
pub(crate) struct NativeJoin {
    handle: thread::JoinHandle<()>,
    thread_id: u64,
    state: Arc<ExitState>,
}

impl RawJoin for NativeJoin {
    fn thread_id(&self) -> u64 {
        self.thread_id
    }

    fn is_finished(&self) -> bool {
        self.handle.is_finished()
    }

    fn join(self) -> Result<(), RawJoinFailure> {
        if self.handle.thread().id() == thread::current().id() {
            return Err(RawJoinFailure::SelfJoin);
        }
        match self.join_host()? {
            Ok(outcome) => outcome,
            Err(payload) => resume_unwind(payload),
        }
    }
}

impl NativeJoin {
    #[cfg(test)]
    pub(super) fn entry_wait_address(&self) -> usize {
        self.state.entry_state.as_ptr().addr()
    }

    #[cfg(test)]
    pub(super) fn observe_completion(&self) -> impl FnOnce() -> (bool, bool) + use<> {
        let state = Arc::clone(&self.state);
        move || {
            let completion = state.completion.lock().expect("观察退出时完成槽已中毒");
            (
                completion.outcome.is_some(),
                matches!(completion.exit_order, Some(ExitOrder::AfterFault)),
            )
        }
    }

    fn join_host(self) -> Result<JoinOutcome, RawJoinFailure> {
        use std::os::unix::thread::JoinHandleExt;

        let Self {
            handle,
            thread_id,
            state,
        } = self;
        loop {
            let expected = state.entry_state.load(Ordering::Acquire);
            if expected & ENTRY_RETURNED != 0 {
                break;
            }
            #[cfg(test)]
            if let Some(hook) = AFTER_ENTRY_PENDING.with(|slot| slot.take()) {
                hook();
            }
            if NativePal::poll().is_some() {
                // 入口状态读数可能早于故障和目标的逻辑完成，统一读取退出标记裁定。
                break;
            }
            futex::wait_for_entry_or_fault(&state.entry_state, expected);
        }

        // 入口完成字在 ELF TLS 析构之前发布。转移 pthread 句柄后做非阻塞回收；
        // 熔断时用退出标记决定结果，仍忙的句柄交给 PthreadJoin::drop detach。
        let mut native = PthreadJoin(Some(handle.into_pthread_t()));
        loop {
            let reaped = native.try_join();
            if reaped || FAULT_WORD.load(Ordering::Acquire) != 0 {
                let mut completion = state.completion.lock().expect("读取退出标记时完成槽已中毒");
                if matches!(completion.exit_order, Some(ExitOrder::BeforeFault)) {
                    return Ok(completion.outcome.take().expect("线程逻辑完成后缺少结果"));
                }
                assert!(
                    !reaped || completion.exit_order.is_some(),
                    "线程 {thread_id} 物理退出后缺少退出标记"
                );
                let record = NativePal::poll().expect("取消 join 时应有已发布的熔断");
                return Err(state.interrupted(record, thread_id));
            }
            // pthread 没有独立的退出通知可和熔断字一起等待；只在 TLS/宿主收尾阶段短等。
            NativePal::wait_while_healthy(Some(Duration::from_millis(1)))
                .map_err(RawJoinFailure::Forbidden)?;
            #[cfg(test)]
            if let Some(hook) = AFTER_HOST_WAIT.with(|slot| slot.take()) {
                hook();
            }
        }
    }
}

struct PthreadJoin(Option<libc::pthread_t>);

impl PthreadJoin {
    fn try_join(&mut self) -> bool {
        let thread = self.0.expect("pthread 句柄已回收");
        #[cfg(test)]
        if let Some(hook) = BEFORE_TRY_JOIN.with(|slot| slot.take()) {
            hook();
        }
        // SAFETY：该句柄由 into_pthread_t 唯一移交，仍可 join，无其它 join/detach 调用者。
        let result = unsafe { libc::pthread_tryjoin_np(thread, core::ptr::null_mut()) };
        match result {
            0 => {
                self.0 = None;
                true
            }
            libc::EBUSY => false,
            errno => panic!("pthread_tryjoin_np 违反契约，errno={errno}"),
        }
    }
}

impl Drop for PthreadJoin {
    fn drop(&mut self) {
        if let Some(thread) = self.0.take() {
            // SAFETY：try_join 尚未回收线程；这里释放唯一的可 join 句柄。
            let result = unsafe { libc::pthread_detach(thread) };
            assert_eq!(result, 0, "pthread_detach 违反契约，errno={result}");
        }
    }
}

fn validate_stack_size(size: usize) -> Result<(), SpawnFailure> {
    if size == 0 {
        return Err(SpawnFailure::InvalidStackSize { requested: size });
    }
    static PAGE_SIZE: OnceLock<usize> = OnceLock::new();
    let page_size = *PAGE_SIZE.get_or_init(|| {
        // SAFETY：sysconf(_SC_PAGESIZE) 只读取宿主页大小。
        let result = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
        assert!(result > 0, "sysconf(_SC_PAGESIZE) 返回无效页大小：{result}");
        usize::try_from(result).expect("宿主页大小无法表示")
    });
    // 固定版本的 std 在对齐重试时会先计算 size + page_size。
    // PAL 拒绝该中间值不可表示的请求，也涵盖按页上取整的溢出。
    if size.checked_add(page_size).is_none() {
        return Err(SpawnFailure::InvalidStackSize { requested: size });
    }
    Ok(())
}

impl RawThread for NativePal {
    type Handle = NativeJoin;

    fn available_parallelism() -> Result<NonZeroUsize, SpawnFailure> {
        thread::available_parallelism()
            .map_err(|error| SpawnFailure::HostRefused { kind: error.kind() })
    }

    fn spawn(config: RawThreadConfig, entry: RawEntry) -> Result<NativeJoin, SpawnFailure> {
        let mut builder = thread::Builder::new();
        if let Some(size) = config.stack_size {
            validate_stack_size(size)?;
            builder = builder.stack_size(size);
        }
        if let Some(name) = config.name {
            if name.contains('\0') {
                return Err(SpawnFailure::HostRefused {
                    kind: std::io::ErrorKind::InvalidInput,
                });
            }
            builder = builder.name(name);
        }
        if let Some(record) = Self::poll() {
            return Err(SpawnFailure::WorldAborted(record));
        }
        let exit_key = exit_key()?;

        // 留出上半区给已经通过检查的并发申请，耗尽后拒绝新编号，避免回绕重用。
        const THREAD_ID_LIMIT: u64 = 1 << 63;
        if NEXT_THREAD_ID.load(Ordering::Relaxed) >= THREAD_ID_LIMIT {
            return Err(SpawnFailure::HostRefused {
                kind: std::io::ErrorKind::Other,
            });
        }
        let thread_id = NEXT_THREAD_ID.fetch_add(1, Ordering::Relaxed);
        let state = Arc::new(ExitState::default());
        let entry_state = Arc::clone(&state);
        let handle = builder
            .spawn(move || {
                let exit_state = Arc::into_raw(Arc::clone(&entry_state));
                // SAFETY：key 在进程内一直有效，转移的 Arc 由 stamp_exit 取回。
                let register = || unsafe { libc::pthread_setspecific(exit_key, exit_state.cast()) };
                #[cfg(not(test))]
                let errno = register();
                #[cfg(test)]
                let errno = {
                    let hook = FAIL_EXIT_REGISTRATION
                        .lock()
                        .expect("登记注入锁已中毒")
                        .take();
                    if let Some(before_failure) = hook {
                        before_failure();
                        libc::ENOMEM
                    } else {
                        register()
                    }
                };
                if errno != 0 {
                    // 登记失败会使线程退出顺序不可判定，在运行用户入口前显式终止。
                    // SAFETY：登记失败，Arc 尚未转移给 POSIX TSD，由当前线程释放。
                    drop(unsafe { Arc::from_raw(exit_state) });
                    let wake = Self::report_and_wake(FaultRecord {
                        code: EXIT_REGISTRATION_FAILED,
                        thread_id,
                        cascade: 0,
                    });
                    Self::abort_after_fault(FatalOperation::ExitRegistration, errno, wake);
                }
                let mut outcome = catch_unwind(AssertUnwindSafe(|| {
                    if let Err(payload) = catch_unwind(AssertUnwindSafe(entry)) {
                        let record = FaultRecord {
                            code: FaultCode::PANIC,
                            thread_id,
                            cascade: 0,
                        };
                        entry_state
                            .entry_state
                            .store(ENTRY_PANICKED, Ordering::Release);
                        Self::report(record);
                        // 自定义 panic payload 的析构也可能 panic。保留首个故障和结构化结果。
                        if let Err(nested) = catch_unwind(AssertUnwindSafe(|| drop(payload))) {
                            core::mem::forget(nested);
                        }
                        return Err(RawJoinFailure::Panicked(record));
                    }
                    Ok(())
                }));
                entry_state
                    .entry_state
                    .fetch_or(ENTRY_RETURNED, Ordering::Release);
                if let Err(error) = futex::try_wake(&entry_state.entry_state, i32::MAX) {
                    let errno = error.raw_os_error().unwrap_or(-1);
                    let record = FaultRecord {
                        code: COMPLETION_WAKE_FAILED,
                        thread_id,
                        cascade: 0,
                    };
                    // 已入队的 joiner 同时等熔断字，旧内核则有 5 ms 重查期限。
                    // 若两个地址的通知都失效，最后再对熔断字补一次唤醒后终止进程。
                    if let Err(wake_error) = Self::report_and_wake(record) {
                        Self::abort_after_fault(
                            FatalOperation::CompletionAndFaultWake,
                            errno,
                            Err(wake_error),
                        );
                    }
                    // stderr 可能阻塞或触发 panic。熔断已发布，在进程内保存原始 errno
                    // 后继续写完成槽，让 TLS 和 POSIX key 正常退场。
                    let diagnostic = (diagnostic_tid() << 32) | u64::from(errno as u32);
                    let _ = RECOVERABLE_COMPLETION_WAKE_DIAGNOSTIC.compare_exchange(
                        0,
                        diagnostic,
                        Ordering::Release,
                        Ordering::Relaxed,
                    );
                    if matches!(outcome, Ok(Ok(()))) {
                        let root = Self::poll().expect("完成通知失败后应已发布熔断");
                        outcome = Ok(Err(RawJoinFailure::WorldAborted(root)));
                    }
                }
                // 结果在通知处理后写一次，退出标记发布后由 joiner 取走。
                // Mutex 允许携带 Send 但非 Sync 的 payload。
                entry_state
                    .completion
                    .lock()
                    .expect("入口写入前完成槽已中毒")
                    .outcome = Some(outcome);
            })
            .map_err(|error| SpawnFailure::HostRefused { kind: error.kind() })?;
        Ok(NativeJoin {
            handle,
            thread_id,
            state,
        })
    }

    #[inline]
    fn yield_now() {
        thread::yield_now();
    }
}

fn diagnostic_tid() -> u64 {
    // SAFETY：gettid 不读写用户内存，也不依赖继承的 fd。
    let tid = unsafe { libc::syscall(libc::SYS_gettid) };
    tid.clamp(0, libc::c_long::from(i32::MAX)) as u64
}

impl NativePal {
    fn report_and_wake(record: FaultRecord) -> std::io::Result<()> {
        // 先计本次报告，再尝试选根因。观察值允许包含已开始且尚未返回的报告。
        let _ = FAULT_REPORTS.try_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
            Some((count + 1).min(u64::from(u32::MAX) + 1))
        });
        if FAULT_WORD.load(Ordering::Acquire) == 0 {
            let code = u32::from(record.code.0);
            let index = if record.thread_id == 0 {
                FAULT_CODES + code + 1
            } else {
                // 同码竞争时，后来者可以发布先写好的候选槽。槽的生命周期覆盖整个进程。
                let _ = FAULT_THREAD_IDS[code as usize].compare_exchange(
                    0,
                    record.thread_id,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                );
                code + 1
            };
            // 选中根因与发布熔断在同一个 CAS 完成。后来者即使撞上首个发布者暂停，
            // 也能立即看见完整根因，并负责补做唤醒。
            let _selected = FAULT_WORD
                .compare_exchange(0, index, Ordering::Release, Ordering::Relaxed)
                .is_ok();
            #[cfg(test)]
            if _selected {
                AFTER_CLAIM.with(|slot| {
                    if let Some(hook) = slot.take() {
                        hook();
                    }
                });
            }
        }
        Self::wake_fault()
    }

    fn wake_fault() -> std::io::Result<()> {
        let _woken = futex::try_wake(&FAULT_WORD, i32::MAX)?;
        #[cfg(test)]
        LAST_FAULT_WAKE_COUNT.store(_woken, Ordering::Relaxed);
        Ok(())
    }

    fn abort_after_fault(operation: FatalOperation, errno: i32, wake: std::io::Result<()>) -> ! {
        // 调用者已经发布根因。初次熔断唤醒失败时只补一次，持续失败时由 SIGABRT
        // 结束所有 waiter。诊断记录最近一次熔断唤醒错误，0 表示首次唤醒就成功。
        let wake_errno = match wake {
            Ok(()) => 0,
            Err(first_error) => match Self::wake_fault() {
                Ok(()) => first_error.raw_os_error().unwrap_or(-1),
                Err(last_error) => last_error.raw_os_error().unwrap_or(-1),
            },
        };
        // Linux errno 均能用 u16 表示。0xffff 表示 io::Error 缺少原始 errno。
        let diagnostic = (u64::from(operation as u8) << 63)
            | (diagnostic_tid() << 32)
            | (u64::from(wake_errno as u16) << 16)
            | u64::from(errno as u16);
        let _ =
            FATAL_DIAGNOSTIC.compare_exchange(0, diagnostic, Ordering::Release, Ordering::Relaxed);
        #[cfg(test)]
        BEFORE_FATAL_ABORT.with(|slot| {
            if let Some(hook) = slot.take() {
                hook();
            }
        });
        // SAFETY：abort 无指针前提，按宿主的 SIGABRT 配置终止当前进程。
        unsafe { libc::abort() }
    }
}

impl RawFault for NativePal {
    fn report(record: FaultRecord) {
        Self::report_and_wake(record)
            .unwrap_or_else(|error| panic!("FUTEX_WAKE_PRIVATE 熔断通知失败：{error}"));
    }

    fn poll() -> Option<FaultRecord> {
        let index = FAULT_WORD.load(Ordering::Acquire).checked_sub(1)?;
        let (code, thread_id) = if index < FAULT_CODES {
            (
                index,
                FAULT_THREAD_IDS[index as usize].load(Ordering::Relaxed),
            )
        } else {
            (index - FAULT_CODES, 0)
        };
        let reports = FAULT_REPORTS.load(Ordering::Relaxed);
        Some(FaultRecord {
            code: FaultCode(code as u16),
            thread_id,
            cascade: (reports - 1) as u32,
        })
    }

    fn wait_while_healthy(timeout: Option<Duration>) -> Result<FutexWaitOutcome, WaitForbidden> {
        Self::wait32(&FAULT_WORD, 0, timeout)
    }
}
