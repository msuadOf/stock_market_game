//! 收件机制接口。只有协调者有 deadline，正常 worker 空闲不构成故障。
//! worker 保持 FIFO；非关停断连仍交付缓冲，永久停止优先于消息交付。
//! 标记在入口已置位时不取件；若取件后才观察到标记，已取值销毁、不交付。
//! 永久停止须配套唤醒消息或断开通道，单个原子标记不能唤醒裸 recv。
//! 两端差异：Native 用 OS 线程阻塞 + 热态自旋窗口；WASM 用共享内存
//! Atomics.wait 阻塞，由宿主提供 futex 导入。两端的失败分类
//! （`WaitFailure`）与 deadline 语义一致，不向调用方暴露等待策略。

use std::time::Duration;

pub mod coordinator;

impl<T> coordinator::CoordinatorReceiver<T> {
    /// 使用通道自己的通知字，调用者只提供本轮等待预算和时钟粒度。
    pub fn recv_deadline(&self, limit: Duration, coarse: bool) -> Result<T, WaitFailure> {
        recv_coordinator_deadline(self, limit, coarse)
    }
}

pub fn recv_coordinator_deadline<T>(
    rx: &coordinator::CoordinatorReceiver<T>,
    limit: Duration,
    coarse: bool,
) -> Result<T, WaitFailure> {
    #[cfg(not(target_family = "wasm"))]
    return recv_deadline(&rx.inner, limit, coarse);
    #[cfg(target_family = "wasm")]
    return wasm::recv_coordinator_deadline(&rx.inner, &rx.epoch.0, limit, coarse);
}

/// 热态自旋窗口；关闭时不采用窗口值。
#[derive(Clone, Copy, Debug)]
pub struct SpinConfig {
    pub enabled: bool,
    pub window: Duration,
}

/// 语义分类不暴露等待策略。
#[derive(Debug, PartialEq, Eq)]
pub enum WaitFailure {
    Disconnected,
    Deadline {
        /// 本次接收的超时预算，等于调用方传入的 limit。
        waited: Duration,
    },
    HostAborted,
    ClockRegressed {
        previous: Duration,
        observed: Duration,
    },
    Uninitialized(String),
}

/// 宿主共享等待状态字布局（WASM 端由宿主用同 memory 原子操作写入）。
pub struct WaitWordLayout {
    pub address: u32,
    pub bytes: u32,
}

#[cfg(feature = "verification-harness")]
pub trait WaitObserver {
    fn note_sleep(&self);
    fn note_spin(&self);
    fn note_raw_recv_selected(&self);
}

#[cfg(all(not(target_family = "wasm"), feature = "verification-harness"))]
pub use crate::pal::native_wait::{
    init_wait_config, verify_coordinator_recv, verify_host_aborted, verify_worker_recv,
    wait_abort_layout, wait_death_layout,
};
#[cfg(not(target_family = "wasm"))]
pub use crate::pal::native_wait::{
    recv_deadline, require_wait_initialized, spin_config, spin_us_from_str, worker_recv,
    worker_recv_spin,
};

#[cfg(target_family = "wasm")]
use crate::pal::wasm_wait as wasm;
#[cfg(target_family = "wasm")]
pub(crate) use wasm::abort_receivers;
#[cfg(target_family = "wasm")]
pub use wasm::{
    init_wasm_wait, recv_deadline, require_wait_initialized, spin_config, wasm_wait_abort_layout,
    wasm_wait_death_layout, worker_recv, worker_recv_spin,
};
#[cfg(all(target_family = "wasm", feature = "verification-harness"))]
pub use wasm::{
    init_wasm_wait as init_wait_config, verify_coordinator_recv, verify_host_aborted,
    verify_worker_recv, wasm_wait_abort_layout as wait_abort_layout,
    wasm_wait_death_layout as wait_death_layout,
};

/// 同一套收件合同在 Native 单测与真实 WASM Worker 验证制品执行。
#[cfg(any(test, feature = "verification-harness"))]
#[doc(hidden)]
pub fn verify_worker_delivery_contract() {
    use std::sync::{atomic::AtomicBool, mpsc};
    for spin in [
        SpinConfig {
            enabled: false,
            window: Duration::from_micros(500),
        },
        SpinConfig {
            enabled: true,
            window: Duration::from_micros(500),
        },
    ] {
        let (tx, rx) = mpsc::channel();
        let shutdown = AtomicBool::new(false);
        let receive = || worker_recv_spin(&rx, &shutdown, spin);
        tx.send(1).unwrap();
        tx.send(2).unwrap();
        assert_eq!(receive(), Ok(Some(1)));
        drop(tx);
        // 正常断连保留 FIFO 缓冲，不等同于永久停止。
        assert_eq!(receive(), Ok(Some(2)));
        assert_eq!(receive(), Ok(None));

        // 不用计时猜测竞争先后：构造取件入口已同时看到关停和缓冲。
        for stop_first in [true, false] {
            let (tx, rx) = mpsc::channel();
            let shutdown = AtomicBool::new(stop_first);
            tx.send(3).unwrap();
            if !stop_first {
                shutdown.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            assert_eq!(worker_recv(&rx, &shutdown), Ok(None));
            assert_eq!(worker_recv_spin(&rx, &shutdown, spin), Ok(None));
            assert_eq!(rx.try_recv(), Ok(3), "入口已停止时不消耗缓冲");
        }
    }
}

#[cfg(all(test, not(target_family = "wasm")))]
#[test]
fn worker_delivery_contract() {
    verify_worker_delivery_contract();
    verify_coordinator_delivery_contract();
}

/// 到期与断连均有共同分类；立即收件可以交付已缓冲消息。
#[cfg(any(test, feature = "verification-harness"))]
#[doc(hidden)]
pub fn verify_coordinator_delivery_contract() {
    use std::sync::mpsc;
    for coarse in [false, true] {
        let (tx, rx) = mpsc::channel::<u32>();
        assert!(matches!(
            recv_deadline(&rx, Duration::ZERO, coarse),
            Err(WaitFailure::Deadline { .. })
        ));
        tx.send(5).unwrap();
        drop(tx);
        assert_eq!(recv_deadline(&rx, Duration::ZERO, coarse), Ok(5));
        assert_eq!(
            recv_deadline(&rx, Duration::ZERO, coarse),
            Err(WaitFailure::Disconnected)
        );

        // 专用协调通道也须在零预算时先交付缓冲，再报告断连。
        let (tx, rx) = coordinator::coordinator_channel::<u32>();
        let receive = || recv_coordinator_deadline(&rx, Duration::ZERO, coarse);
        assert_eq!(
            receive(),
            Err(WaitFailure::Deadline {
                waited: Duration::ZERO
            })
        );
        tx.send(6).unwrap();
        tx.send(7).unwrap();
        drop(tx);
        assert_eq!(receive(), Ok(6));
        assert_eq!(receive(), Ok(7));
        assert_eq!(receive(), Err(WaitFailure::Disconnected));
    }
}
