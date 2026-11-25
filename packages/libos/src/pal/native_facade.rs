//! Native 的 std 兼容端口，供现有门面静态选择。
pub use std::time::Instant;

// std 句柄保留已发布的泛型结果、panic payload 和 detached 行为。
pub use std::thread::{Builder, JoinHandle, available_parallelism, panicking, sleep as sleep_current};

#[cfg(all(target_os = "linux", target_pointer_width = "64", target_env = "gnu"))]
#[inline]
pub fn yield_hint() {
    use super::{Platform, RawThread};
    Platform::yield_now();
}

#[cfg(not(all(target_os = "linux", target_pointer_width = "64", target_env = "gnu")))]
pub use std::thread::yield_now as yield_hint;

/// 施工失败的诊断保留调用方的错误与 unwind。
pub(crate) fn report_untransferred_cleanup(joined: usize, errors: &[String]) {
    use std::io::Write;
    // 清理诊断不得覆盖 unwind 中的原始 panic。
    let _ = writeln!(
        std::io::stderr(),
        "native construction 未显式移交，已 join {joined} 个 worker；错误={errors:?}"
    );
}

#[cfg(feature = "verification-harness")]
pub(crate) fn host_aborted() -> bool {
    #[cfg(all(target_os = "linux", target_pointer_width = "64", target_env = "gnu"))]
    {
        use super::{Platform, RawFault};
        Platform::poll().is_some()
    }
    #[cfg(not(all(target_os = "linux", target_pointer_width = "64", target_env = "gnu")))]
    false
}
