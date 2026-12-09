//! wasm 三收件入口的实际装配；显式 settings 与同 memory 的单向宿主 abort 分离于 tick Abort。
use super::coordinator::CoordinatorReceiver;
use super::wasm_mechanism::{self, WaitConfig, WaitFailure as PollFailure, WaitRuntime};
#[cfg(feature = "verification-harness")]
use super::WaitObserver;
use super::{SpinConfig, WaitFailure, WaitWordLayout};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, TryRecvError};
use std::sync::OnceLock;
use std::time::Duration;

// 配置只在初始化时校验；热收件直接借用已验证的静态配置。
static SETTINGS: OnceLock<WaitConfig> = OnceLock::new();
// AtomicBool 只允许宿主使用同 memory 的 Uint8Array 原子写入 1；绝不以 Int32Array 跨字覆盖。
static GLOBAL_ABORT: AtomicBool = AtomicBool::new(false);

// Both the supervisor and a fatal PAL fault permanently close this memory's
// receive path. Writer-side publication keeps one check on the hot path.
pub(crate) fn abort_receivers() {
    GLOBAL_ABORT.store(true, Ordering::SeqCst);
}

/// 所有时长单位为微秒；首次 World spawn/收件前显式调用，同实例不允许重复或重置。
/// 引擎不选生产政策值，调用者须明确给出 spin/quiet/fine/coarse。
pub fn init_wasm_wait(
    spin_us: u32,
    quiet_us: u32,
    fine_us: u32,
    coarse_us: u32,
) -> Result<(), String> {
    if SETTINGS.get().is_some() {
        return Err("wasm wait settings 已初始化，同一 memory 禁止重复初始化或重置".to_owned());
    }
    let settings = WaitConfig::new(
        Duration::from_micros(u64::from(spin_us)),
        Duration::from_micros(u64::from(quiet_us)),
        Duration::from_micros(u64::from(fine_us)),
        Duration::from_micros(u64::from(coarse_us)),
    )
    .map_err(|error| format!("wasm wait settings 非法（单位微秒）：{error:?}"))?;
    SETTINGS
        .set(settings)
        .map_err(|_| "wasm wait settings 并发重复初始化被拒绝".to_owned())
}

fn settings() -> Result<&'static WaitConfig, String> {
    SETTINGS.get().ok_or_else(|| {
        "wasm wait settings 尚未初始化；须在首次 World spawn/收件前调用 init_wasm_wait".to_owned()
    })
}

pub fn require_wait_initialized() -> Result<(), String> {
    settings().map(|_| ())
}

pub fn wasm_wait_abort_layout() -> Result<WaitWordLayout, String> {
    require_wait_initialized()?;
    assert_eq!(
        std::mem::size_of::<AtomicBool>(),
        1,
        "宿主 abort 布局必须精确为 1 字节"
    );
    let address = u32::try_from((&GLOBAL_ABORT as *const AtomicBool) as usize)
        .map_err(|_| "wasm wait abort 地址超出 wasm32 范围".to_owned())?;
    Ok(WaitWordLayout { address, bytes: 1 })
}

/// 全局 DEAD 在 panic 初期置位并 futex notify；记录可能尚未发布。
pub fn wasm_wait_death_layout() -> Result<WaitWordLayout, String> {
    require_wait_initialized()?;
    let address = u32::try_from(crate::wasm_tombstone::death_word() as usize)
        .map_err(|_| "wasm DEAD 地址超出 wasm32 范围".to_owned())?;
    Ok(WaitWordLayout { address, bytes: 4 })
}

struct Runtime<'a> {
    started: Duration,
    #[cfg(feature = "verification-harness")]
    probe: Option<&'a dyn WaitObserver>,
    #[cfg(not(feature = "verification-harness"))]
    lifetime: std::marker::PhantomData<&'a ()>,
}
impl Runtime<'_> {
    fn new() -> Self {
        Self {
            started: raw_sample(),
            #[cfg(feature = "verification-harness")]
            probe: None,
            #[cfg(not(feature = "verification-harness"))]
            lifetime: std::marker::PhantomData,
        }
    }
}
// 只比较当前 Worker 的原始样本。跨 Worker 的 Instant 单调钳位会隐藏本地回退。
#[inline]
fn raw_sample() -> Duration {
    Duration::from_nanos(crate::clock::shared_line_nanos())
}

impl WaitRuntime for Runtime<'_> {
    #[inline]
    fn now(&self) -> Duration {
        raw_sample()
    }
    #[inline]
    fn first_sample(&self) -> Result<Duration, PollFailure> {
        let observed = raw_sample();
        if observed < self.started {
            return Err(PollFailure::ClockRegressed {
                previous: self.started,
                observed: observed,
            });
        }
        Ok(observed)
    }
    fn sleep(&self, duration: Duration) {
        #[cfg(feature = "verification-harness")]
        if let Some(probe) = self.probe {
            probe.note_sleep();
        }
        use crate::pal::{Platform, RawFault};
        // 外层已限制本分片的时长，醒后会按原截止时间重算。
        Platform::wait_while_healthy(Some(duration)).expect("当前宿主线程禁止阻塞等待");
    }
    fn wait32(&self, atom: &std::sync::atomic::AtomicU32, expected: u32, timeout: Duration) {
        use crate::pal::{Platform, RawFutex};
        Platform::wait32(atom, expected, Some(timeout)).expect("当前宿主线程禁止阻塞等待");
    }
    fn spin(&self) {
        #[cfg(feature = "verification-harness")]
        if let Some(probe) = self.probe {
            probe.note_spin();
        }
        std::hint::spin_loop();
    }
    fn host_aborted(&self) -> bool {
        GLOBAL_ABORT.load(Ordering::SeqCst)
    }
    #[cfg(feature = "verification-harness")]
    fn before_blocking_recv(&self) {
        if let Some(probe) = self.probe {
            probe.note_raw_recv_selected();
        }
    }
}

fn failure(error: PollFailure) -> WaitFailure {
    match error {
        PollFailure::Disconnected => WaitFailure::Disconnected,
        PollFailure::Deadline { waited } => WaitFailure::Deadline { waited },
        PollFailure::HostAborted => WaitFailure::HostAborted,
        PollFailure::ClockRegressed { previous, observed } => {
            WaitFailure::ClockRegressed { previous, observed }
        }
    }
}

fn coordinator_recv<T>(
    rx: &Receiver<T>,
    limit: Duration,
    coarse: bool,
    runtime: &Runtime<'_>,
) -> Result<T, WaitFailure> {
    let settings = settings().map_err(WaitFailure::Uninitialized)?;
    wasm_mechanism::recv_coordinator(rx, limit, settings, coarse, runtime).map_err(|error| {
        match error {
            PollFailure::Deadline { .. } => WaitFailure::Deadline { waited: limit },
            other => failure(other),
        }
    })
}

fn coordinator_notified_recv<T>(
    rx: &CoordinatorReceiver<T>,
    limit: Duration,
    coarse: bool,
    runtime: &Runtime<'_>,
) -> Result<T, WaitFailure> {
    let settings = settings().map_err(WaitFailure::Uninitialized)?;
    wasm_mechanism::recv_coordinator_notified(rx, &rx.epoch.0, limit, settings, coarse, runtime)
        .map_err(|error| match error {
            PollFailure::Deadline { .. } => WaitFailure::Deadline { waited: limit },
            other => failure(other),
        })
}

#[inline]
fn worker_stopped(shutdown: &AtomicBool) -> Result<bool, WaitFailure> {
    if GLOBAL_ABORT.load(Ordering::SeqCst) {
        return Err(WaitFailure::HostAborted);
    }
    Ok(shutdown.load(Ordering::SeqCst))
}

#[inline]
fn worker_recv_with_budget<T>(
    rx: &Receiver<T>,
    shutdown: &AtomicBool,
    settings: &WaitConfig,
    spin: Duration,
) -> Result<Option<T>, WaitFailure> {
    if worker_stopped(shutdown)? {
        return Ok(None);
    }
    match rx.try_recv() {
        Ok(message) => return Ok((!worker_stopped(shutdown)?).then_some(message)),
        Err(TryRecvError::Disconnected) => {
            worker_stopped(shutdown)?;
            return Ok(None);
        }
        Err(TryRecvError::Empty) => {}
    }
    wasm_mechanism::recv_worker(rx, shutdown, settings, spin, &Runtime::new()).map_err(failure)
}

#[cfg(feature = "verification-harness")]
fn configured_worker_recv<T>(
    rx: &Receiver<T>,
    shutdown: &AtomicBool,
    spin: Duration,
    runtime: &Runtime<'_>,
) -> Result<Option<T>, WaitFailure> {
    let settings = settings().map_err(WaitFailure::Uninitialized)?;
    wasm_mechanism::recv_worker(rx, shutdown, settings, spin, runtime).map_err(failure)
}

/// 协调者旧入口使用细片或粗片轮询，绝不落入裸 recv。
pub fn recv_deadline<T>(rx: &Receiver<T>, limit: Duration, coarse: bool) -> Result<T, WaitFailure> {
    coordinator_recv(rx, limit, coarse, &Runtime::new())
}

/// 协调者通过共享 epoch 原子等待，超时映射为调用方给定的预算。
pub fn recv_coordinator_deadline<T>(
    rx: &CoordinatorReceiver<T>,
    limit: Duration,
    coarse: bool,
) -> Result<T, WaitFailure> {
    coordinator_notified_recv(rx, limit, coarse, &Runtime::new())
}

/// worker 没有相位自杀限；永久关停哨兵负责唤醒裸 recv。
pub fn worker_recv<T>(rx: &Receiver<T>, shutdown: &AtomicBool) -> Result<Option<T>, WaitFailure> {
    let settings = settings().map_err(WaitFailure::Uninitialized)?;
    worker_recv_with_budget(rx, shutdown, settings, settings.spin())
}

/// 与真实 group 的收件配置同源；不读取 native 环境变量或采用默认值。
pub fn spin_config(_disable_native_for_test: bool) -> SpinConfig {
    let settings = settings().expect("wasm spin_config：World spawn 前必须显式 init_wasm_wait");
    SpinConfig {
        enabled: !settings.spin().is_zero(),
        window: settings.spin(),
    }
}

/// disabled 精确关闭热态自旋；启用时使用调用者的窗口。
pub fn worker_recv_spin<T>(
    rx: &Receiver<T>,
    shutdown: &AtomicBool,
    spin: SpinConfig,
) -> Result<Option<T>, WaitFailure> {
    let budget = if spin.enabled {
        spin.window
    } else {
        Duration::ZERO
    };
    worker_recv_with_budget(
        rx,
        shutdown,
        settings().map_err(WaitFailure::Uninitialized)?,
        budget,
    )
}

/// 探针只观测真实等待，不替换时钟、消息通道或关停算法。
#[cfg(feature = "verification-harness")]
pub fn verify_worker_recv<T>(
    rx: &Receiver<T>,
    shutdown: &AtomicBool,
    spin: SpinConfig,
    probe: &dyn WaitObserver,
) -> Result<Option<T>, WaitFailure> {
    let runtime = Runtime {
        started: raw_sample(),
        probe: Some(probe),
    };
    let budget = if spin.enabled {
        spin.window
    } else {
        Duration::ZERO
    };
    configured_worker_recv(rx, shutdown, budget, &runtime)
}

#[cfg(feature = "verification-harness")]
pub fn verify_coordinator_recv<T>(
    rx: &Receiver<T>,
    limit: Duration,
    coarse: bool,
    probe: &dyn WaitObserver,
) -> Result<T, WaitFailure> {
    let runtime = Runtime {
        started: raw_sample(),
        probe: Some(probe),
    };
    coordinator_recv(rx, limit, coarse, &runtime)
}

#[cfg(feature = "verification-harness")]
pub fn verify_host_aborted() -> bool {
    GLOBAL_ABORT.load(Ordering::SeqCst)
}
