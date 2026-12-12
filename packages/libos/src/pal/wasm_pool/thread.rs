use super::*;
use std::cell::Cell;
use std::ptr::{self, null_mut};
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU16, AtomicU8};
use std::sync::{Arc, Mutex};

const FREE: u32 = 0;
const PENDING: u32 = 1;
const STAMPING: u32 = 2;
const COMPLETE: u32 = 3;
const ABORTED: u32 = 4;
const PANICKED: u32 = 5;
const TRAPPED: u32 = 6;
const BEFORE_FAULT: u32 = 7;
const AWAITING_READY: u32 = 8;
// 物理退出已确认的本地失败终态；不能复用 COMPLETE，否则 join 会报告成功。
const PANICKED_FINISHED: u32 = 9;
const CANCELLED_BEFORE_ENTRY: u32 = 10;
const TRAPPED_FINISHED: u32 = 11;
// READY 一旦获胜，后续退出或故障也必须保留已启动的证据。
const STARTED: u32 = 1 << 30;
const SIGNAL: u32 = 1 << 31;
const FLAGS: u32 = SIGNAL | STARTED;
const READY: u32 = PENDING | STARTED;
const PANIC_MESSAGE_BYTES: usize = 1024;
const PANIC_MESSAGE_WRITING: u8 = 1;
const PANIC_MESSAGE_LIVE: u8 = 2;

// 门铃按同时在途的 TCB 数量扩展，永久地址允许 trap 路径无锁遍历；句柄和执行方
// 都释放后回到 FREE，页不随历史创建的线程数增长。
struct Page {
    words: [AtomicU32; 64],
    next: AtomicPtr<Page>,
}
impl Page {
    const fn new() -> Self {
        Self {
            words: [const { AtomicU32::new(FREE) }; 64],
            next: AtomicPtr::new(null_mut()),
        }
    }
}
static HEAD: Page = Page::new();

fn claim(initial: u32) -> &'static AtomicU32 {
    let mut page = &HEAD;
    loop {
        for word in &page.words {
            if word
                .compare_exchange(FREE, initial, AcqRel, Relaxed)
                .is_ok()
            {
                return word;
            }
        }
        let mut next = page.next.load(Acquire);
        if next.is_null() {
            let candidate = Box::into_raw(Box::new(Page::new()));
            next = match page
                .next
                .compare_exchange(null_mut(), candidate, AcqRel, Acquire)
            {
                Ok(_) => candidate,
                Err(existing) => {
                    unsafe { drop(Box::from_raw(candidate)) };
                    existing
                }
            };
        }
        // 页只增不删，发布后地址固定。
        page = unsafe { &*next };
    }
}

pub(super) fn interrupt_joins() {
    let mut page = &HEAD;
    loop {
        for word in &page.words {
            if word.load(Acquire) != FREE {
                // 修改等待字再发通知，覆盖 poll 与 wait32 之间的竞态。
                word.fetch_or(SIGNAL, AcqRel);
                WasmPoolPal::wake_one(word);
            }
        }
        let next = page.next.load(Acquire);
        if next.is_null() {
            return;
        }
        page = unsafe { &*next };
    }
}

#[cfg_attr(feature = "pal-probe", link(wasm_import_module = "libos_pal"))]
#[cfg_attr(not(feature = "pal-probe"), link(wasm_import_module = "env"))]
extern "C" {
    fn pal_parallelism() -> u32;
    fn pal_submit(
        task: *const core::ffi::c_void,
        stack_size: u32,
        name: *const u8,
        name_len: usize,
        error: *mut u8,
        capacity: usize,
    ) -> i32;
}

static NEXT: AtomicU64 = AtomicU64::new(1);
thread_local! { static CURRENT: Cell<*const Task> = const { Cell::new(ptr::null()) }; }

pub(crate) struct WasmJoin(Arc<Task>);
struct Task {
    id: u64,
    entry: Mutex<Option<RawEntry>>,
    returned: AtomicBool,
    requires_ready: bool,
    word: &'static AtomicU32,
    panic_message_state: AtomicU8,
    panic_message_len: AtomicU16,
    panic_message_truncated: AtomicBool,
    panic_message_unavailable: AtomicBool,
    panic_message: [AtomicU8; PANIC_MESSAGE_BYTES],
}
impl Task {
    fn set_failure(&self, state: u32) {
        if self.requires_ready {
            // 与入口的 READY CAS 使用同一修改序，不能覆盖已赢得的启动确认。
            let _ = self
                .word
                .try_update(Release, Relaxed, |word| Some(state | (word & FLAGS)));
        } else {
            self.word.store(state, Release);
        }
    }
}

impl Drop for Task {
    fn drop(&mut self) {
        self.word.store(FREE, Release);
    }
}

fn local_failure(task: &Task, panic: bool) -> RawJoinFailure {
    let record = FaultRecord {
        code: if panic {
            FaultCode::PANIC
        } else {
            FaultCode(4)
        },
        thread_id: task.id,
        cascade: 0,
    };
    if panic {
        RawJoinFailure::Panicked(record)
    } else {
        RawJoinFailure::Trapped(record)
    }
}

impl RawJoin for WasmJoin {
    fn thread_id(&self) -> u64 {
        self.0.id
    }
    fn is_finished(&self) -> bool {
        self.0.returned.load(Acquire)
    }
    fn join(self) -> Result<(), RawJoinFailure> {
        self.join_inner(false)
    }
}

impl WasmJoin {
    #[cfg(feature = "pal-probe")]
    pub(crate) fn probe_wait_word(&self) -> *mut u32 {
        self.0.word.as_ptr()
    }

    pub(crate) fn wait_ready(&self, timeout: Duration) -> std::io::Result<()> {
        use std::io::{Error, ErrorKind};

        let start = crate::clock::Instant::now();
        let word = self.0.word;
        loop {
            let observed = word.load(Acquire);
            if observed & STARTED != 0 {
                return Ok(());
            }
            let state = observed & !FLAGS;
            match state {
                PANICKED | TRAPPED => {
                    let failure = local_failure(&self.0, state == PANICKED);
                    return Err(Error::other(format!("{failure:?}")));
                }
                AWAITING_READY | ABORTED => {}
                _ => unreachable!("无效的启动等待状态"),
            }
            let root = WasmPoolPal::poll();
            #[cfg(feature = "pal-probe")]
            if root.is_some() {
                super::super::contracts::ready_cancel_hook();
            }
            let remaining = if root.is_some() {
                Duration::ZERO
            } else {
                timeout.saturating_sub(start.elapsed())
            };
            if remaining.is_zero() {
                let cancelled = CANCELLED_BEFORE_ENTRY | (observed & SIGNAL);
                if state == AWAITING_READY
                    && word
                        .compare_exchange(observed, cancelled, AcqRel, Acquire)
                        .is_err()
                {
                    // 状态已变化，READY 先到时仍须交付句柄。
                    continue;
                }
                return Err(match root {
                    Some(root) => Error::other(format!("Worker 启动时故障域已终止：{root:?}")),
                    None => Error::new(ErrorKind::TimedOut, "Worker 启动回执超时"),
                });
            }
            WasmPoolPal::wait32(word, observed, Some(remaining)).map_err(|_| {
                Error::new(ErrorKind::WouldBlock, "当前宿主线程禁止等待 Worker 启动")
            })?;
        }
    }

    pub(crate) fn join_released(self) -> Result<(), RawJoinFailure> {
        self.join_inner(true)
    }

    fn join_inner(self, require_release: bool) -> Result<(), RawJoinFailure> {
        if CURRENT.get() == Arc::as_ptr(&self.0) {
            return Err(RawJoinFailure::SelfJoin);
        }
        if !WasmPoolPal::can_block_current_thread() {
            return Err(RawJoinFailure::Forbidden(WaitForbidden));
        }
        let word = self.0.word;
        loop {
            let observed = word.load(Acquire);
            match observed & !FLAGS {
                COMPLETE => return Ok(()),
                PANICKED_FINISHED => return Err(local_failure(&self.0, true)),
                TRAPPED_FINISHED => return Err(local_failure(&self.0, false)),
                PANICKED if !WasmPoolPal::is_healthy() => return Err(local_failure(&self.0, true)),
                TRAPPED if !WasmPoolPal::is_healthy() => return Err(local_failure(&self.0, false)),
                PANICKED | TRAPPED => {}
                // 熔断通知和退出标记竞争同一个任务字。ROOT 已发布时，通知仍可能在扫描途中。
                STAMPING if observed & SIGNAL == 0 => {}
                PENDING | AWAITING_READY | ABORTED | STAMPING | BEFORE_FAULT => {
                    if let Some(root) = WasmPoolPal::poll() {
                        // 若回执与故障并发，重新检查任务字，已确认退出的任务仍可成功。
                        if word.load(Acquire) != observed {
                            continue;
                        }
                        return match observed & !FLAGS {
                            BEFORE_FAULT if require_release => {
                                Err(RawJoinFailure::PhysicalExitUnconfirmed(root))
                            }
                            BEFORE_FAULT => Ok(()),
                            _ => Err(RawJoinFailure::WorldAborted(root)),
                        };
                    }
                }
                _ => unreachable!("无效的线程完成状态"),
            }
            WasmPoolPal::wait32(word, observed, None).map_err(RawJoinFailure::Forbidden)?;
        }
    }
}

impl RawThread for WasmPoolPal {
    type Handle = WasmJoin;
    fn available_parallelism() -> Result<NonZeroUsize, SpawnFailure> {
        NonZeroUsize::new(unsafe { pal_parallelism() } as usize)
            .ok_or(SpawnFailure::PoolNotInitialized)
    }

    fn spawn(config: RawThreadConfig, entry: RawEntry) -> Result<WasmJoin, SpawnFailure> {
        Self::submit(config, entry, false)
    }

    fn yield_now() {
        core::hint::spin_loop();
    }
}

impl WasmPoolPal {
    pub(crate) fn submit(
        config: RawThreadConfig,
        entry: RawEntry,
        requires_ready: bool,
    ) -> Result<WasmJoin, SpawnFailure> {
        if let Some(root) = Self::poll() {
            return Err(SpawnFailure::WorldAborted(root));
        }
        Self::available_parallelism()?;
        let requested = config.stack_size.unwrap_or(1024 * 1024);
        let stack = requested
            .checked_next_multiple_of(65536)
            .filter(|n| *n != 0 && *n <= i32::MAX as usize)
            .ok_or(SpawnFailure::InvalidStackSize { requested })?;
        let id = NEXT
            .try_update(Relaxed, Relaxed, |n| n.checked_add(1))
            .expect("线程编号耗尽");
        let task = Arc::new(Task {
            id,
            entry: Mutex::new(Some(entry)),
            returned: AtomicBool::new(false),
            requires_ready,
            word: claim(if requires_ready {
                AWAITING_READY
            } else {
                PENDING
            }),
            panic_message_state: AtomicU8::new(0),
            panic_message_len: AtomicU16::new(0),
            panic_message_truncated: AtomicBool::new(false),
            panic_message_unavailable: AtomicBool::new(false),
            panic_message: [const { AtomicU8::new(0) }; PANIC_MESSAGE_BYTES],
        });
        let token = Arc::into_raw(task.clone());
        let name = config.name.as_deref().unwrap_or_default();
        // 每次提交独占诊断缓冲区；成功才向宿主移交执行引用。
        let mut error = [0u8; 512];
        let status = unsafe {
            pal_submit(
                token.cast(),
                stack as u32,
                name.as_ptr(),
                name.len(),
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if status != 1 {
            unsafe {
                drop(Arc::from_raw(token));
            }
            if status == 0 {
                return Err(SpawnFailure::HostRefused {
                    kind: std::io::ErrorKind::Other,
                });
            }
            assert!(status < 0, "pal_submit 返回非法状态 {status}");
            let len = status.unsigned_abs() as usize;
            return Err(SpawnFailure::SubmissionFailed {
                detail: String::from_utf8_lossy(&error[..len.min(error.len())]).into_owned(),
                truncated: len > error.len(),
            });
        }
        Ok(WasmJoin(task))
    }
}

// token 是提交时传出的唯一宿主强引用，仅在 Control Worker 收到最终回执时消费。
#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
unsafe extern "C" fn libos_pal_enter(token: *const Task) {
    CURRENT.set(token);
    let task = unsafe { &*token };
    let entry = task
        .entry
        .lock()
        .unwrap()
        .take()
        .expect("线程入口只能执行一次");
    if task.requires_ready {
        // 期限届满或熔断先取得启动状态时，不得再进入调用方闭包。
        if task
            .word
            .compare_exchange(AWAITING_READY, READY, AcqRel, Acquire)
            .is_err()
        {
            return;
        }
        WasmPoolPal::wake_one(task.word);
    }
    if let Err(payload) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(entry)) {
        record_panic_payload(payload.as_ref());
        early_panic();
    }
    task.returned.store(true, Release);
}

pub(crate) fn is_pal_executor() -> bool {
    !CURRENT.get().is_null()
}

/// Control 在 executor transport failure 后读取本地状态；不消费 token 的所有权。
#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
pub extern "C" fn libos_pal_task_panicked(token: *const Task) -> u32 {
    u32::from(!token.is_null() && task_panicked(unsafe { (*token).word.load(Acquire) }))
}

fn task_panicked(word: u32) -> bool {
    word & !FLAGS == PANICKED
}

/// 只复制 panic payload 的诊断字节，不分配、不加锁，也不改变任务 owner 状态。
pub(crate) fn record_panic_message(ptr: *const u8, len: usize, has_message: bool) {
    let token = CURRENT.get();
    if token.is_null() {
        return;
    }
    let task = unsafe { &*token };
    let bytes = if has_message {
        if len == 0 {
            &[][..]
        } else {
            unsafe { std::slice::from_raw_parts(ptr, len) }
        }
    } else {
        "panic 消息不可用".as_bytes()
    };
    store_panic_message(task, bytes, !has_message, false);
}

fn store_panic_message(task: &Task, bytes: &[u8], unavailable: bool, replace_unavailable: bool) {
    let mut observed = task.panic_message_state.load(Acquire);
    loop {
        let writable = observed == 0
            || replace_unavailable
                && observed == PANIC_MESSAGE_LIVE
                && task.panic_message_unavailable.load(Acquire);
        if !writable {
            return;
        }
        match task.panic_message_state.compare_exchange(
            observed,
            PANIC_MESSAGE_WRITING,
            AcqRel,
            Acquire,
        ) {
            Ok(_) => break,
            Err(actual) => observed = actual,
        }
    }
    let stored = bytes.len().min(PANIC_MESSAGE_BYTES);
    task.panic_message_len.store(stored as u16, Release);
    task.panic_message_truncated
        .store(bytes.len() > PANIC_MESSAGE_BYTES, Release);
    task.panic_message_unavailable.store(unavailable, Release);
    for (cell, byte) in task
        .panic_message
        .iter()
        .zip(bytes)
        .take(PANIC_MESSAGE_BYTES)
    {
        cell.store(*byte, Release);
    }
    task.panic_message_state.store(PANIC_MESSAGE_LIVE, Release);
}

/// unwind 的 catch_unwind 能取得 String payload；只替换早期 hook 的“消息不可用”占位。
pub(crate) fn record_panic_payload(payload: &(dyn std::any::Any + Send)) {
    let token = CURRENT.get();
    if token.is_null() {
        return;
    }
    let message = payload
        .downcast_ref::<String>()
        .map(String::as_str)
        .or_else(|| payload.downcast_ref::<&str>().copied());
    if let Some(message) = message {
        store_panic_message(unsafe { &*token }, message.as_bytes(), false, true);
    }
}

#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
pub extern "C" fn libos_pal_panic_message(token: *const Task) -> *const u8 {
    if token.is_null()
        || unsafe { (*token).panic_message_state.load(Acquire) } != PANIC_MESSAGE_LIVE
    {
        return ptr::null();
    }
    unsafe { (*token).panic_message.as_ptr().cast::<u8>() }
}

#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
pub extern "C" fn libos_pal_panic_message_len(token: *const Task) -> u32 {
    if token.is_null() {
        return 0;
    }
    u32::from(unsafe { (*token).panic_message_len.load(Acquire) })
}

#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
pub extern "C" fn libos_pal_panic_message_truncated(token: *const Task) -> u32 {
    if token.is_null() {
        return 0;
    }
    u32::from(unsafe { (*token).panic_message_truncated.load(Acquire) })
}

pub(crate) fn early_panic() {
    let token = CURRENT.get();
    if !token.is_null() {
        let task = unsafe { &*token };
        task.set_failure(PANICKED);
        task.returned.store(true, Release);
        // 执行器只发布本地失败；Control 在最终回执确认 owner 是否仍接收。
        WasmPoolPal::wake_one(task.word);
    }
}

#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
unsafe extern "C" fn libos_pal_complete(token: *const Task, failed: u32) -> u32 {
    let task = unsafe { Arc::from_raw(token) };
    // token 是执行方引用；另有强引用即表示 join owner 尚未 drop。
    let has_owner = Arc::strong_count(&task) > 1;
    let mut pool_fatal = 0;
    task.returned.store(true, Release);
    if failed == 2 {
        task.set_failure(ABORTED);
        WasmPoolPal::report(FaultRecord {
            code: FaultCode(2),
            thread_id: task.id,
            cascade: 0,
        });
    } else if failed != 0 {
        if task.word.load(Acquire) & !FLAGS != PANICKED {
            task.set_failure(TRAPPED);
            WasmPoolPal::report(FaultRecord {
                code: FaultCode(4),
                thread_id: task.id,
                cascade: 0,
            });
        }
    } else {
        let observed = task.word.load(Acquire);
        match observed & !FLAGS {
            BEFORE_FAULT => {
                task.word.store(COMPLETE | (observed & STARTED), Release);
            }
            PANICKED => {
                if has_owner {
                    task.set_failure(PANICKED_FINISHED);
                    // 已处于故障域时保留后到 panic 的 cascade 语义。
                    if !WasmPoolPal::is_healthy() {
                        WasmPoolPal::report(FaultRecord {
                            code: FaultCode::PANIC,
                            thread_id: task.id,
                            cascade: 0,
                        });
                    }
                } else {
                    WasmPoolPal::report(FaultRecord {
                        code: FaultCode::PANIC,
                        thread_id: task.id,
                        cascade: 0,
                    });
                    pool_fatal = 1;
                }
            }
            TRAPPED => {
                if has_owner {
                    task.set_failure(TRAPPED_FINISHED);
                } else {
                    WasmPoolPal::report(FaultRecord {
                        code: FaultCode(4),
                        thread_id: task.id,
                        cascade: 0,
                    });
                    pool_fatal = 1;
                }
            }
            _ => {}
        }
    }
    WasmPoolPal::wake_one(task.word);
    pool_fatal
}

// 本实例的 std TLS 析构完成；在任务字上发布退出标记，之后再回收栈。
#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
unsafe extern "C" fn libos_pal_stamp(token: *const Task) {
    let task = unsafe { &*token };
    let pending = if task.requires_ready {
        let state = task.word.load(Acquire);
        if !matches!(state, READY | CANCELLED_BEFORE_ENTRY) {
            return;
        }
        state
    } else {
        PENDING
    };
    let started = pending & STARTED;
    let stamping = STAMPING | started;
    if task
        .word
        .compare_exchange(pending, stamping, Release, Relaxed)
        .is_err()
    {
        return;
    }
    #[cfg(feature = "pal-probe")]
    super::super::contracts::exit_hook(5);
    let healthy = ROOT.compare_exchange(0, 0, Acquire, Acquire).is_ok();
    #[cfg(feature = "pal-probe")]
    if healthy {
        super::super::contracts::exit_hook(6);
    }
    let state = if healthy { BEFORE_FAULT } else { ABORTED };
    // 熔断扫描置入 SIGNAL 后无法再发布成功的退出标记，也不会覆盖其他失败终态。
    if task
        .word
        .compare_exchange(stamping, state | started, AcqRel, Acquire)
        .is_ok()
        && !healthy
    {
        WasmPoolPal::wake_one(task.word);
    }
}

// Control Worker 的执行域不可恢复时，页面侧只发布根因并唤醒等待者。
#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
extern "C" fn libos_pal_pool_failed() {
    if WasmPoolPal::is_healthy() {
        WasmPoolPal::report(FaultRecord {
            code: FaultCode(5),
            thread_id: 0,
            cascade: 0,
        });
    } else {
        // 发布 ROOT 的 Worker 可能在通知等待者之前已退出。
        super::wake_fault_waiters();
    }
}

// 当宿主无法证明目标已退场时，保留执行引用。上层收到 fatal 后丢弃整个共享域。
#[cfg_attr(feature = "wasm-pal-host", no_mangle)]
unsafe extern "C" fn libos_pal_fatal_task(token: *const Task, code: u16) {
    let task = unsafe { &*token };
    task.set_failure(if code == 4 { TRAPPED } else { ABORTED });
    WasmPoolPal::report(FaultRecord {
        code: FaultCode(code),
        thread_id: task.id,
        cascade: 0,
    });
}

// 链接锁定 std 的私有析构入口。未启用宿主桥时保持现有产品的 import/export 集合。
#[cfg(feature = "wasm-pal-host")]
#[no_mangle]
unsafe extern "C" fn libos_pal_teardown() {
    extern "C" {
        fn libos_pal_destroy_tls();
    }
    unsafe { libos_pal_destroy_tls() };
}
