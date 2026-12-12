//! Native 端运行与 Browser 验证入口同源的 API 合同。
#![cfg(not(target_family = "wasm"))]
#[path = "support/wait_api.rs"]
mod shared;

#[test]
fn 时刻算术与错误边界() {
    shared::clock_arithmetic();
}

#[test]
fn 协调者队列超时与断连() {
    shared::coordinator_queue();
}

#[test]
fn worker_按序排空并区分硬停() {
    shared::worker_queue();
}

#[test]
fn 两组关停哨兵幂等且不跳过仍存活接收端() {
    shared::shutdown_wake();
}

// OnceLock 只读一次配置，逐进程验证，避免并行测试修改共享环境。
#[test]
fn native_spin_environment() {
    use std::process::Command;
    const CHILD: &str = "LIBOS_SPIN_TEST_CHILD";
    if std::env::var_os(CHILD).is_some() {
        let config = libos::wait::spin_config(false);
        println!("{} {}", config.enabled, config.window.as_micros());
        return;
    }
    let run = |key: &str, value: &std::ffi::OsStr| {
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "native_spin_environment", "--nocapture"])
            .env_remove("ENGINE_SPIN_US")
            .env_remove("ENGINE_SPIN_DISABLE")
            .env(CHILD, "1")
            .env(key, value)
            .output()
            .unwrap()
    };
    for (key, value, expected) in [
        ("ENGINE_SPIN_DISABLE", "1", "false 500"),
        ("ENGINE_SPIN_DISABLE", "0", "true 500"),
        ("ENGINE_SPIN_US", "30", "true 30"),
    ] {
        let out = run(key, value.as_ref());
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stdout).contains(expected));
    }
    let invalid = |key: &str, value: &std::ffi::OsStr| {
        let out = run(key, value);
        assert!(!out.status.success(), "{key} 不能静默回退");
        assert!(String::from_utf8_lossy(&out.stderr).contains(key));
    };
    invalid("ENGINE_SPIN_DISABLE", "bad".as_ref());
    invalid("ENGINE_SPIN_US", "bad".as_ref());
    #[cfg(unix)]
    for key in ["ENGINE_SPIN_US", "ENGINE_SPIN_DISABLE"] {
        use std::os::unix::ffi::OsStrExt;
        invalid(key, std::ffi::OsStr::from_bytes(&[0xff]));
    }
}

#[test]
fn 协调者限时接收在零预算下优先排空() {
    use libos::wait::{coordinator::coordinator_channel, WaitFailure};
    use std::time::Duration;
    let (tx, rx) = coordinator_channel();
    assert_eq!(
        rx.recv_deadline(Duration::ZERO, false),
        Err(WaitFailure::Deadline {
            waited: Duration::ZERO
        })
    );
    tx.send(42).unwrap();
    drop(tx);
    assert_eq!(rx.recv_deadline(Duration::ZERO, true), Ok(42));
    assert_eq!(
        rx.recv_deadline(Duration::ZERO, true),
        Err(WaitFailure::Disconnected)
    );
}
