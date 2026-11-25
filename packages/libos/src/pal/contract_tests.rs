//! 四个 Port 的契约测试，经 [`Platform`] 调用；Native 夹具读取 Linux syscall 以核实等待状态。
//!
//! 进程级 Fault 用例由父进程限时回收。其余用例的整命令 deadline 由外部 runner 执行。
//! WASM 的 Root Worker 运行器待接入。

use core::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use core::time::Duration;
use std::io::{self, Read};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Instant;

use super::{
    FaultCode, FaultRecord, FutexWaitOutcome, Platform, RawClock, RawFault, RawFutex, RawJoin,
    RawJoinFailure, RawThread, RawThreadConfig, SleepFailure, SpawnFailure,
};

const GUARD: Duration = Duration::from_secs(2);
const ABORT_GUARD: Duration = Duration::from_secs(1);
const WAKE_GUARD: Duration = Duration::from_millis(500);

fn wait_until(mut condition: impl FnMut() -> io::Result<bool>) -> io::Result<bool> {
    let start = Instant::now();
    while start.elapsed() < GUARD {
        if condition()? {
            return Ok(true);
        }
        thread::sleep(Duration::from_millis(1));
    }
    Ok(false)
}

fn require_procfs() {
    let path = "/proc/thread-self/syscall";
    std::fs::read_to_string(path)
        .unwrap_or_else(|error| panic!("Native PAL 契约用例需要读取 {path}：{error}"));
}

fn tid() -> libc::pid_t {
    // SAFETY：gettid 不接收指针，返回当前 Linux 线程编号。
    unsafe { libc::gettid() }
}

fn syscall_args<const N: usize>(
    tid: libc::pid_t,
    syscall: libc::c_long,
) -> io::Result<Option<[u64; N]>> {
    let path = format!("/proc/self/task/{tid}/syscall");
    let status = match std::fs::read_to_string(path) {
        Ok(status) => status,
        Err(error)
            if matches!(
                error.raw_os_error(),
                Some(libc::EAGAIN | libc::ENOENT | libc::ESRCH)
            ) =>
        {
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    Ok(parse_syscall_args(&status, syscall))
}

fn parse_syscall_args<const N: usize>(status: &str, syscall: libc::c_long) -> Option<[u64; N]> {
    let mut fields = status.split_whitespace();
    if fields.next()?.parse::<libc::c_long>().ok()? != syscall {
        return None;
    }
    let mut result = [0; N];
    for arg in &mut result {
        *arg = u64::from_str_radix(fields.next()?.strip_prefix("0x")?, 16).ok()?;
    }
    Some(result)
}

fn host_thread_exited(tid: libc::pid_t) -> io::Result<bool> {
    let task = std::path::PathBuf::from(format!("/proc/self/task/{tid}"));
    Ok(!task.try_exists()?)
}

fn is_waiting_on(tid: libc::pid_t, word: &AtomicU32) -> io::Result<bool> {
    is_waiting_on_address(tid, word.as_ptr().addr())
}

fn is_waiting_on_address(tid: libc::pid_t, address: usize) -> io::Result<bool> {
    Ok(
        syscall_args(tid, libc::SYS_futex)?.is_some_and(|[addr, op]| {
            addr == address as u64 && op == (libc::FUTEX_WAIT | libc::FUTEX_PRIVATE_FLAG) as u64
        }),
    )
}

fn is_join_waiting_on_both(tid: libc::pid_t, entry_address: usize) -> io::Result<bool> {
    let Some([vector, 2]) = syscall_args(tid, libc::SYS_futex_waitv)? else {
        return Ok(false);
    };
    // 每个 UAPI futex_waitv 条目为 24 字节，依次是旧值、地址、flags 和 reserved。
    let mut words = [0_u64; 6];
    let local = libc::iovec {
        iov_base: words.as_mut_ptr().cast(),
        iov_len: size_of_val(&words),
    };
    let remote = libc::iovec {
        iov_base: vector as *mut libc::c_void,
        iov_len: local.iov_len,
    };
    // SAFETY：内核将同进程 joiner 的快照拷到可写数组；不直接解引用其栈指针。
    let bytes = unsafe { libc::process_vm_readv(tid, &local, 1, &remote, 1, 0) };
    if bytes < 0 {
        let error = io::Error::last_os_error();
        if matches!(error.raw_os_error(), Some(libc::EFAULT | libc::ESRCH)) {
            // 读取 /proc 快照后 joiner 可能已离开该 syscall，调用方会继续等待。
            return Ok(false);
        }
        return Err(error);
    }
    Ok(bytes as usize == local.iov_len
        && words[1] == entry_address as u64
        && words[4] == super::native::fault_wait_address() as u64)
}

fn is_join_waiting(tid: libc::pid_t, entry_address: usize) -> io::Result<bool> {
    Ok(is_join_waiting_on_both(tid, entry_address)? || is_waiting_on_address(tid, entry_address)?)
}

fn is_waiting_on_fault(tid: libc::pid_t) -> io::Result<bool> {
    is_waiting_on_address(tid, super::native::fault_wait_address())
}

fn spawn_plain(entry: impl FnOnce() + Send + 'static) -> <Platform as RawThread>::Handle {
    Platform::spawn(RawThreadConfig::default(), Box::new(entry)).expect("spawn 应成功")
}

fn run_in_fresh_fault_process(test: impl FnOnce()) {
    use std::env;
    use std::ffi::OsStr;
    use std::process::{Command, Stdio};

    const CHILD_CASE: &str = "LIBOS_PAL_TEST_FAULT_CASE";
    let current = thread::current();
    let case = current.name().expect("测试线程应带有测试全名");
    if env::var_os(CHILD_CASE).as_deref() == Some(OsStr::new(case)) {
        test();
        return;
    }

    let mut child = Command::new(env::current_exe().expect("读取当前测试二进制路径"))
        .args(["--exact", case])
        .env(CHILD_CASE, case)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("启动独立 Fault 测试进程");
    let stdout = drain_child_output(child.stdout.take().expect("应捕获子进程 stdout"));
    let stderr = drain_child_output(child.stderr.take().expect("应捕获子进程 stderr"));
    let child_status = wait_for_child(&mut child, Duration::from_secs(5));
    let stdout = stdout.join().expect("读取子进程 stdout 的线程");
    let stderr = stderr.join().expect("读取子进程 stderr 的线程");
    let stdout = String::from_utf8_lossy(&stdout);
    let stderr = String::from_utf8_lossy(&stderr);
    let status =
        child_status.unwrap_or_else(|error| panic!("独立用例 {case}：{error}\n{stdout}\n{stderr}"));
    assert!(
        status.success()
            && stdout
                .lines()
                .any(|line| line.starts_with("test result: ok. 1 passed;")),
        "独立用例 {case} 应成功且恰好运行一条：{status}\n{stdout}\n{stderr}"
    );
}

fn wait_for_child(
    child: &mut std::process::Child,
    limit: Duration,
) -> Result<std::process::ExitStatus, String> {
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().expect("查询独立用例状态") {
            return Ok(status);
        }
        if start.elapsed() >= limit {
            let killed = child.kill();
            let reaped = child.wait();
            return Err(format!(
                "超过 {limit:?}，终止结果 {killed:?}，回收结果 {reaped:?}"
            ));
        }
        thread::sleep(Duration::from_millis(1));
    }
}

fn drain_child_output(mut pipe: impl Read + Send + 'static) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut output = Vec::new();
        pipe.read_to_end(&mut output).expect("读取独立用例输出");
        output
    })
}

// ───────────── Futex ─────────────

#[test]
fn futex_value_mismatch_returns_without_blocking() {
    let word = AtomicU32::new(1);
    let outcome = Platform::wait32(&word, 0, Some(GUARD)).expect("测试线程可阻塞");
    assert_eq!(outcome, FutexWaitOutcome::ValueMismatch);
}

#[test]
fn futex_zero_timeout_only_compares() {
    let word = AtomicU32::new(0);
    let outcome = Platform::wait32(&word, 0, Some(Duration::ZERO)).expect("测试线程可阻塞");
    assert_eq!(outcome, FutexWaitOutcome::TimedOut);
    let mismatch = Platform::wait32(&word, 1, Some(Duration::ZERO)).expect("测试线程可阻塞");
    assert_eq!(mismatch, FutexWaitOutcome::ValueMismatch);
}

#[test]
fn futex_short_timeout_reports_timed_out() {
    let word = AtomicU32::new(0);
    let start = Platform::now_ns();
    let outcome = Platform::wait32(&word, 0, Some(Duration::from_millis(20))).expect("可阻塞");
    assert_eq!(outcome, FutexWaitOutcome::TimedOut);
    assert!(Platform::now_ns() - start >= 20_000_000, "超时不得提前返回");
}

#[test]
fn futex_wake_one_releases_a_waiter() {
    require_procfs();
    let word = Arc::new(AtomicU32::new(0));
    let waiter_word = Arc::clone(&word);
    let (entered, waiting) = mpsc::channel();
    let (done, result) = mpsc::channel();
    let waiter = spawn_plain(move || {
        entered.send(tid()).expect("登记等待线程");
        let wake = Platform::wait32(&waiter_word, 0, Some(GUARD)).expect("子线程可阻塞");
        done.send(wake).expect("返回等待结果");
    });
    let tid = waiting.recv_timeout(GUARD).expect("等待线程应登记");
    let queued = wait_until(|| is_waiting_on(tid, &word));
    word.store(1, Ordering::Release);
    let count = Platform::wake_one(&word);
    let outcome = result.recv_timeout(WAKE_GUARD);
    waiter.join().expect("等待者应正常结束");
    assert!(queued.expect("读取等待者 syscall"), "应进入 futex");
    assert_eq!(count, 1, "必须实际唤醒一个等待者");
    assert_eq!(outcome, Ok(FutexWaitOutcome::Woken));
}

#[test]
fn test_thread_can_block() {
    assert!(Platform::can_block_current_thread());
}

// ───────────── Clock ─────────────

#[test]
fn clock_is_monotonic_across_threads() {
    let published = Arc::new(AtomicU64::new(0));
    let writer = Arc::clone(&published);
    spawn_plain(move || writer.store(Platform::now_ns(), Ordering::Release))
        .join()
        .expect("写入线程应正常结束");
    let t1 = published.load(Ordering::Acquire);
    assert!(Platform::now_ns() >= t1, "跨线程因果单调被破坏");
}

#[test]
fn clock_sleep_lasts_at_least_duration() {
    let start = Platform::now_ns();
    Platform::sleep(Duration::from_millis(15)).expect("测试线程可休眠");
    assert!(Platform::now_ns() - start >= 15_000_000);
}

// ───────────── Thread ─────────────

#[test]
fn thread_runs_entry_and_joins() {
    let ran = Arc::new(AtomicU32::new(0));
    let flag = Arc::clone(&ran);
    let handle = spawn_plain(move || {
        flag.store(7, Ordering::Release);
    });
    handle.join().expect("应正常结束");
    assert_eq!(ran.load(Ordering::Acquire), 7);
}

#[test]
fn thread_cannot_join_itself() {
    let (send_handle, receive_handle) =
        std::sync::mpsc::channel::<<Platform as RawThread>::Handle>();
    let (send_result, receive_result) = std::sync::mpsc::channel();
    let handle = spawn_plain(move || {
        let own_handle = receive_handle.recv_timeout(GUARD).expect("接收自己的句柄");
        send_result
            .send(own_handle.join())
            .expect("返回 self join 结果");
    });
    assert!(send_handle.send(handle).is_ok(), "可以移交线程自己的句柄");
    assert_eq!(
        receive_result.recv_timeout(GUARD),
        Ok(Err(RawJoinFailure::SelfJoin))
    );
}

#[test]
fn thread_ids_are_unique_and_increasing() {
    let a = spawn_plain(|| {});
    let b = spawn_plain(|| {});
    assert!(b.thread_id() > a.thread_id(), "线程编号必须严格递增");
    a.join().expect("a");
    b.join().expect("b");
}

#[test]
fn thread_zero_stack_is_structured_error() {
    let config = RawThreadConfig {
        name: None,
        stack_size: Some(0),
    };
    let result = Platform::spawn(config, Box::new(|| {}));
    assert!(matches!(
        result,
        Err(SpawnFailure::InvalidStackSize { requested: 0 })
    ));
}

#[test]
fn thread_panic_is_reported_as_structured_failure() {
    run_in_fresh_fault_process(|| {
        let handle = spawn_plain(|| panic!("契约测试：受控 panic"));
        let thread_id = handle.thread_id();
        match handle.join() {
            Err(RawJoinFailure::Panicked(record)) => {
                assert!(record.thread_id > 0);
                assert_eq!(
                    record,
                    FaultRecord {
                        code: FaultCode(1),
                        thread_id,
                        cascade: 0
                    }
                );
                assert_eq!(Platform::poll(), Some(record));
            }
            other => panic!("期望 Panicked，实际 {other:?}"),
        }
    });
}

#[test]
fn thread_accepts_minimal_nonzero_stack() {
    Platform::spawn(
        RawThreadConfig {
            name: None,
            stack_size: Some(1),
        },
        Box::new(|| {}),
    )
    .expect("Builder 应接收 1 字节并提升到宿主最小栈")
    .join()
    .expect("最小栈线程应正常结束");
}

#[test]
fn thread_rejects_stack_sizes_that_overflow_page_alignment() {
    // SAFETY：sysconf(_SC_PAGESIZE) 只读取宿主页大小。
    let page_size = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    let page_size = usize::try_from(page_size).expect("宿主页大小必须为正");
    assert!(page_size > 1);
    // 最后一个请求虽可按页对齐，std 的对齐重试仍会先在 size + page_size 溢出。
    for requested in [
        usize::MAX,
        usize::MAX - page_size + 2,
        usize::MAX - page_size + 1,
    ] {
        let config = RawThreadConfig {
            name: None,
            stack_size: Some(requested),
        };
        assert!(
            matches!(
                Platform::spawn(config, Box::new(|| {})),
                Err(SpawnFailure::InvalidStackSize { requested: seen }) if seen == requested
            ),
            "请求 {requested} 字节应在 PAL 边界被拒绝"
        );
    }
}

#[test]
fn many_blocked_threads_do_not_starve_new_spawns() {
    require_procfs();
    let blocked = Platform::available_parallelism().expect("核数").get() + 2;
    let gate = Arc::new(AtomicU32::new(0));
    let (entered, waiting) = mpsc::channel();
    let handles: Vec<_> = (0..blocked)
        .map(|_| {
            let gate = Arc::clone(&gate);
            let entered = entered.clone();
            spawn_plain(move || {
                entered.send(tid()).expect("登记阻塞线程");
                while gate.load(Ordering::Acquire) == 0 {
                    let outcome = Platform::wait32(&gate, 0, Some(GUARD)).expect("可阻塞");
                    if outcome == FutexWaitOutcome::TimedOut {
                        return;
                    }
                }
            })
        })
        .collect();
    let start = Instant::now();
    let registered: Result<Vec<_>, _> = (0..blocked)
        .map(|_| waiting.recv_timeout(GUARD.saturating_sub(start.elapsed())))
        .collect();
    let all_waiting = registered.as_ref().map(|tids| {
        wait_until(|| {
            for &tid in tids {
                if !is_waiting_on(tid, &gate)? {
                    return Ok(false);
                }
            }
            Ok(true)
        })
    });
    let probe = Arc::new(AtomicU32::new(0));
    let probe_flag = Arc::clone(&probe);
    let (done, result) = mpsc::channel();
    let probe_handle = Platform::spawn(
        RawThreadConfig::default(),
        Box::new(move || {
            probe_flag.store(1, Ordering::Release);
            done.send(()).expect("报告探测线程进展");
        }),
    );
    let progressed = result.recv_timeout(ABORT_GUARD);
    gate.store(1, Ordering::Release);
    Platform::wake_all(&gate);
    for handle in handles {
        handle.join().expect("阻塞线程应被放行");
    }
    probe_handle
        .expect("启动探测线程")
        .join()
        .expect("新线程必须得到执行载体");
    assert!(
        all_waiting
            .expect("应收到全部阻塞线程登记")
            .expect("读取阻塞线程 syscall"),
        "全部阻塞线程应实际进入 futex"
    );
    assert_eq!(progressed, Ok(()), "新线程必须在 gate 放行前推进");
    assert_eq!(probe.load(Ordering::Acquire), 1);
}

// ───────────── Fault ─────────────
//
// 直接 report 与线程 panic 都会触发进程级熔断，因此分别在独立进程中执行。

#[test]
fn fault_first_wins_counts_cascade_and_wakes_waiters() {
    run_in_fresh_fault_process(check_fault_first_wins_counts_cascade_and_wakes_waiters);
}

fn check_fault_first_wins_counts_cascade_and_wakes_waiters() {
    require_procfs();
    let (entered, waiting) = mpsc::channel();
    let (done, result) = mpsc::channel();
    // 用宿主句柄核对订阅者正常退出。PAL join 会把熔断时仍在等待的目标裁定为 WorldAborted。
    let waiter = thread::spawn(move || {
        entered.send(tid()).expect("登记 Fault 等待者");
        let wake = Platform::wait_while_healthy(Some(GUARD)).expect("可阻塞");
        done.send(wake).expect("返回 Fault 等待结果");
    });
    let tid = waiting.recv_timeout(GUARD).expect("获取 Fault 等待者编号");
    let queued = wait_until(|| is_waiting_on_fault(tid));
    let first = FaultRecord {
        code: FaultCode(1),
        thread_id: 11,
        cascade: 0,
    };
    let second = FaultRecord {
        code: FaultCode(2),
        thread_id: 12,
        cascade: 0,
    };
    Platform::report(first);
    let count = super::native::last_fault_wake_count();
    let outcome = result.recv_timeout(WAKE_GUARD);
    let exited = wait_until(|| host_thread_exited(tid));
    if matches!(exited, Ok(true)) {
        waiter.join().expect("熔断必须唤醒等待者");
    }
    assert!(
        queued.expect("读取 Fault 等待者 syscall"),
        "应进入 Fault futex"
    );
    assert!(count >= 1, "必须实际唤醒 Fault 等待者");
    assert_eq!(outcome, Ok(FutexWaitOutcome::Woken));
    assert!(
        exited.expect("检查熔断订阅者退出状态"),
        "熔断订阅者应已退出"
    );
    Platform::report(second);
    assert_eq!(
        Platform::wait_while_healthy(Some(Duration::ZERO)),
        Ok(FutexWaitOutcome::ValueMismatch),
        "熔断字必须置位"
    );
    let seen = Platform::poll().expect("应有故障记录");
    assert_eq!((seen.code, seen.thread_id), (first.code, first.thread_id));
    assert_eq!(seen.cascade, 1, "第二次报告只累加级联计数");
    assert!(matches!(
        Platform::spawn(RawThreadConfig::default(), Box::new(|| {})),
        Err(SpawnFailure::WorldAborted(record)) if record == seen
    ));
}

#[test]
fn fault_interrupts_unfinished_join_and_long_sleep() {
    run_in_fresh_fault_process(|| {
        require_procfs();
        let (release, gate) = mpsc::channel();
        let (target_entered, target_waiting) = mpsc::channel();
        let (entry_done, entry_exited) = mpsc::channel();
        let target = spawn_plain(move || {
            target_entered.send(tid()).expect("登记目标线程");
            gate.recv_timeout(GUARD)
                .expect("目标线程应在测试收尾时放行");
            entry_done.send(()).expect("报告目标入口已结束");
        });

        let target_tid = target_waiting
            .recv_timeout(GUARD)
            .expect("获取目标线程编号");
        let entry_address = target.entry_wait_address();
        let (join_entered, join_waiting) = mpsc::channel();
        let (join_done, joined) = mpsc::channel();
        let joiner = thread::spawn(move || {
            join_entered.send(tid()).expect("登记 join 线程");
            let result = target.join();
            join_done.send(result).expect("返回 join 结果");
        });
        let (sleep_entered, sleep_waiting) = mpsc::channel();
        let (sleep_done, slept) = mpsc::channel();
        let sleeper = thread::spawn(move || {
            sleep_entered.send(tid()).expect("登记 sleep 线程");
            let result = Platform::sleep(Duration::from_secs(60));
            sleep_done.send(result).expect("返回 sleep 结果");
        });
        let join_tid = join_waiting
            .recv_timeout(GUARD)
            .expect("获取 join 线程编号");
        let sleep_tid = sleep_waiting
            .recv_timeout(GUARD)
            .expect("获取 sleep 线程编号");
        let queued = wait_until(|| {
            Ok(is_join_waiting(join_tid, entry_address)? && is_waiting_on_fault(sleep_tid)?)
        });

        let root = FaultRecord {
            code: FaultCode(17),
            thread_id: 42,
            cascade: 0,
        };
        let reported = Instant::now();
        Platform::report(root);
        let join_result = joined.recv_timeout(ABORT_GUARD.saturating_sub(reported.elapsed()));
        let sleep_result = slept.recv_timeout(ABORT_GUARD.saturating_sub(reported.elapsed()));
        release.send(()).expect("放行尚未完成的目标线程");
        entry_exited
            .recv_timeout(GUARD)
            .expect("目标线程放行后应结束");
        let exited = wait_until(|| host_thread_exited(target_tid));
        if join_result.is_ok() {
            joiner.join().expect("join 等待者应结束");
        }
        if sleep_result.is_ok() {
            sleeper.join().expect("sleep 等待者应结束");
        }
        assert!(queued.expect("读取 join 与 sleep 等待者 syscall"));
        assert!(
            exited.expect("检查已 detach 的目标退出状态"),
            "已 detach 的目标应实际退出"
        );
        assert_eq!(Platform::poll(), Some(root), "放行后不得产生级联 panic");
        assert_eq!(join_result, Ok(Err(RawJoinFailure::WorldAborted(root))));
        assert_eq!(sleep_result, Ok(Err(SleepFailure::WorldAborted(root))));
    });
}

#[test]
fn fault_preserves_join_result_when_host_thread_has_already_exited() {
    run_in_fresh_fault_process(|| {
        require_procfs();
        let (entered, registered) = mpsc::channel();
        let target = spawn_plain(move || entered.send(tid()).expect("登记目标线程"));
        let tid = registered.recv_timeout(GUARD).expect("获取目标线程编号");
        assert!(wait_until(|| host_thread_exited(tid)).expect("检查目标线程是否已退出"));
        let root = FaultRecord {
            code: FaultCode(20),
            thread_id: 42,
            cascade: 0,
        };
        Platform::report(root);
        target.join().expect("已退出线程的成功结果仍然可回收");
        assert_eq!(
            Platform::sleep(Duration::ZERO),
            Err(SleepFailure::WorldAborted(root))
        );
    });
}

#[test]
fn fault_interrupts_join_while_thread_local_destructor_waits() {
    run_in_fresh_fault_process(|| {
        require_procfs();
        struct GatedTls(mpsc::Sender<()>, mpsc::Receiver<()>);
        impl Drop for GatedTls {
            fn drop(&mut self) {
                self.0.send(()).expect("TLS 析构已开始");
                self.1.recv_timeout(GUARD).expect("应放行 TLS 析构");
            }
        }
        thread_local! {
            static EXIT_GATE: std::cell::OnceCell<GatedTls> = const { std::cell::OnceCell::new() };
        }

        let (entered, waiting) = mpsc::channel();
        let (release, gate) = mpsc::channel();
        let target = spawn_plain(move || {
            EXIT_GATE.with(|value| assert!(value.set(GatedTls(entered, gate)).is_ok()));
        });
        waiting.recv_timeout(GUARD).expect("TLS 析构应开始");
        let (join_entered, join_waiting) = mpsc::channel();
        let (done, joined) = mpsc::channel();
        let joiner = thread::spawn(move || {
            join_entered.send(tid()).expect("登记 join 线程");
            done.send(target.join()).expect("返回 join 结果");
        });
        let join_tid = join_waiting
            .recv_timeout(GUARD)
            .expect("获取 join 线程编号");
        let queued = wait_until(|| is_waiting_on_fault(join_tid));
        let root = FaultRecord {
            code: FaultCode(18),
            thread_id: 42,
            cascade: 0,
        };
        Platform::report(root);
        let result = joined.recv_timeout(ABORT_GUARD);
        release.send(()).expect("放行 TLS 析构");
        joiner.join().expect("join 等待者应结束");
        assert!(queued.expect("读取 TLS 阶段 joiner syscall"));
        assert_eq!(result, Ok(Err(RawJoinFailure::WorldAborted(root))));
    });
}

#[test]
fn fault_during_host_wait_stays_a_failure_after_target_exits() {
    run_in_fresh_fault_process(|| {
        require_procfs();
        struct GatedTls(mpsc::Sender<libc::pid_t>, mpsc::Receiver<()>);
        impl Drop for GatedTls {
            fn drop(&mut self) {
                self.0.send(tid()).expect("登记 TLS 析构线程");
                self.1.recv_timeout(GUARD).expect("应放行 TLS 析构");
            }
        }
        thread_local! {
            static EXIT_GATE: std::cell::OnceCell<GatedTls> = const { std::cell::OnceCell::new() };
        }

        let (entered, waiting) = mpsc::channel();
        let (release, gate) = mpsc::channel();
        let target = spawn_plain(move || {
            EXIT_GATE.with(|slot| assert!(slot.set(GatedTls(entered, gate)).is_ok()));
        });
        let target_tid = waiting.recv_timeout(GUARD).expect("TLS 析构应开始");
        let (at_wait, paused) = mpsc::channel();
        let (resume, join_gate) = mpsc::channel();
        let joiner = thread::spawn(move || {
            super::native::set_after_host_wait_hook(move || {
                at_wait.send(()).expect("join 已观察到宿主还在运行");
                join_gate.recv_timeout(GUARD).expect("应恢复 join");
            });
            target.join()
        });
        paused.recv_timeout(GUARD).expect("join 应进入宿主等待");
        let root = FaultRecord {
            code: FaultCode(21),
            thread_id: 42,
            cascade: 0,
        };
        Platform::report(root);
        release.send(()).expect("熔断后放行 TLS 析构");
        let exited = wait_until(|| host_thread_exited(target_tid));
        resume.send(()).expect("恢复暂停的 join");
        let outcome = joiner.join().expect("joiner 应退出");
        assert!(exited.expect("检查目标退出状态"), "应先观察到目标退出");
        assert_eq!(outcome, Err(RawJoinFailure::WorldAborted(root)));
    });
}

#[test]
fn fault_join_before_first_probe_abort_then_exit() {
    check_fault_and_host_exit_order(true, true);
}

#[test]
fn fault_join_before_first_probe_exit_then_abort() {
    check_fault_and_host_exit_order(true, false);
}

#[test]
fn fault_join_after_busy_probe_abort_then_exit() {
    check_fault_and_host_exit_order(false, true);
}

#[test]
fn fault_join_after_busy_probe_exit_then_abort() {
    check_fault_and_host_exit_order(false, false);
}

fn check_fault_and_host_exit_order(before_first_probe: bool, abort_first: bool) {
    run_in_fresh_fault_process(|| {
        require_procfs();
        struct GatedTls(mpsc::Sender<libc::pid_t>, mpsc::Receiver<()>);
        impl Drop for GatedTls {
            fn drop(&mut self) {
                self.0.send(tid()).expect("登记 TLS 析构线程");
                self.1.recv_timeout(GUARD).expect("应放行 TLS 析构");
            }
        }
        thread_local! {
            static EXIT_GATE: std::cell::OnceCell<GatedTls> = const { std::cell::OnceCell::new() };
        }

        let (entered, waiting) = mpsc::channel();
        let (release, tls_gate) = mpsc::channel();
        let target = spawn_plain(move || {
            EXIT_GATE.with(|slot| assert!(slot.set(GatedTls(entered, tls_gate)).is_ok()));
        });
        let target_tid = waiting.recv_timeout(GUARD).expect("TLS 析构应开始");
        let (at_probe, paused) = mpsc::channel();
        let (resume, join_gate) = mpsc::channel();
        let joiner = thread::spawn(move || {
            let pause = move || {
                at_probe.send(()).expect("登记 join 探测暂停点");
                join_gate.recv_timeout(GUARD).expect("应恢复 join");
            };
            if before_first_probe {
                super::native::set_before_try_join_hook(pause);
            } else {
                super::native::set_after_host_wait_hook(pause);
            }
            target.join()
        });
        paused.recv_timeout(GUARD).expect("join 应到达探测暂停点");
        let root = FaultRecord {
            code: FaultCode(u16::MAX),
            thread_id: 0,
            cascade: 0,
        };
        if abort_first {
            Platform::report(root);
            assert!(!host_thread_exited(target_tid).expect("检查仍在析构的目标"));
        }
        release.send(()).expect("放行 TLS 析构");
        let exited = wait_until(|| host_thread_exited(target_tid));
        if !abort_first {
            assert!(
                *exited.as_ref().expect("检查目标退出状态"),
                "应在熔断前退出"
            );
            Platform::report(root);
        }
        resume.send(()).expect("恢复暂停的 join");
        let outcome = joiner.join().expect("joiner 应退出");
        if abort_first {
            assert!(exited.expect("检查目标退出状态"), "应在恢复 join 前退出");
            assert_eq!(outcome, Err(RawJoinFailure::WorldAborted(root)));
        } else {
            assert_eq!(outcome, Ok(()));
        }
    });
}

#[test]
fn fault_join_marker_first_while_later_key_runs() {
    run_in_fresh_fault_process(|| check_join_with_later_key(false, false));
}

#[test]
fn fault_join_marker_first_after_physical_exit() {
    run_in_fresh_fault_process(|| check_join_with_later_key(false, true));
}

#[test]
fn fault_join_fault_first_while_later_key_runs() {
    run_in_fresh_fault_process(|| check_join_with_later_key(true, false));
}

#[test]
fn fault_join_fault_first_after_physical_exit() {
    run_in_fresh_fault_process(|| check_join_with_later_key(true, true));
}

fn check_join_with_later_key(fault_first: bool, target_exits_first: bool) {
    require_procfs();
    struct Gate(mpsc::Sender<libc::pid_t>, mpsc::Receiver<()>);
    impl Drop for Gate {
        fn drop(&mut self) {
            self.0.send(tid()).expect("报告析构开始");
            self.1.recv_timeout(GUARD).expect("应放行析构");
        }
    }
    thread_local! {
        static ELF_GATE: std::cell::OnceCell<Gate> = const { std::cell::OnceCell::new() };
    }
    unsafe extern "C" fn drop_gate(ptr: *mut libc::c_void) {
        // SAFETY：目标仅登记一次，glibc 清除 key 值后调用，取回 Box 所有权。
        drop(unsafe { Box::from_raw(ptr.cast::<Gate>()) });
    }

    // 先初始化 PAL 的 key，glibc 按索引顺序访问析构，本用例的 key 后执行。
    spawn_plain(|| {}).join().expect("初始化 PAL 退出 key");
    let mut key = 0;
    // SAFETY：key 可写，回调接管目标线程登记的 Box。
    assert_eq!(
        unsafe { libc::pthread_key_create(&mut key, Some(drop_gate)) },
        0
    );

    let (elf_entered, elf_waiting) = mpsc::channel();
    let (elf_release, elf_gate) = mpsc::channel();
    let (key_entered, key_waiting) = mpsc::channel();
    let (key_release, key_gate) = mpsc::channel();
    let target = spawn_plain(move || {
        ELF_GATE.with(|slot| assert!(slot.set(Gate(elf_entered, elf_gate)).is_ok()));
        let ptr = Box::into_raw(Box::new(Gate(key_entered, key_gate)));
        // SAFETY：key 保持有效至目标退出。成功登记后由 drop_gate 取回 Box。
        let result = unsafe { libc::pthread_setspecific(key, ptr.cast()) };
        if result != 0 {
            // SAFETY：登记失败，Box 所有权仍属于本线程。
            drop(unsafe { Box::from_raw(ptr) });
            panic!("登记后置 POSIX key 失败，errno={result}");
        }
    });
    let target_tid = elf_waiting.recv_timeout(GUARD).expect("等待 ELF TLS 析构");
    let root = FaultRecord {
        code: FaultCode(202),
        thread_id: 909,
        cascade: 0,
    };
    if fault_first {
        Platform::report(root);
    }
    elf_release.send(()).expect("放行 ELF TLS 析构");
    assert_eq!(key_waiting.recv_timeout(GUARD), Ok(target_tid));

    let (paused, pause) = mpsc::channel();
    let (proceed, resume) = mpsc::channel();
    let (finished, result) = mpsc::channel();
    let joiner = thread::spawn(move || {
        super::native::set_before_try_join_hook(move || {
            paused.send(()).expect("报告 joiner 已暂停");
            resume.recv_timeout(GUARD).expect("应恢复 joiner");
        });
        finished.send(target.join()).expect("回传 join 结果");
    });
    pause.recv_timeout(GUARD).expect("等待首次物理回收探测");
    assert!(!host_thread_exited(target_tid).expect("读取目标状态"));
    if !fault_first {
        Platform::report(root);
    }
    if target_exits_first {
        key_release.send(()).expect("放行后置 key 析构");
        assert!(wait_until(|| host_thread_exited(target_tid)).expect("检查目标已物理退出"));
    }
    proceed.send(()).expect("恢复 joiner");
    let outcome = result.recv_timeout(ABORT_GUARD);
    if !target_exits_first {
        assert!(!host_thread_exited(target_tid).expect("检查后置 key 仍在析构"));
        key_release.send(()).expect("放行后置 key 析构");
        assert!(wait_until(|| host_thread_exited(target_tid)).expect("检查 detach 后已退出"));
    }
    joiner.join().expect("回收 joiner");
    // SAFETY：唯一使用该 key 的目标已物理退出。
    assert_eq!(unsafe { libc::pthread_key_delete(key) }, 0);
    let expected = if fault_first {
        Err(RawJoinFailure::WorldAborted(root))
    } else {
        Ok(())
    };
    assert_eq!(outcome, Ok(expected));
}

#[test]
fn fault_join_after_pending_entry_probe_exit_then_abort() {
    run_in_fresh_fault_process(|| {
        require_procfs();
        let (entered, waiting) = mpsc::channel();
        let (release, entry_gate) = mpsc::channel();
        let target = spawn_plain(move || {
            entered.send(tid()).expect("登记目标入口线程");
            entry_gate.recv_timeout(GUARD).expect("应放行目标入口");
        });
        let target_tid = waiting.recv_timeout(GUARD).expect("目标入口应开始");
        let (at_probe, paused) = mpsc::channel();
        let (resume, join_gate) = mpsc::channel();
        let joiner = thread::spawn(move || {
            super::native::set_after_entry_pending_hook(move || {
                at_probe.send(()).expect("登记入口仍在运行的探测");
                join_gate.recv_timeout(GUARD).expect("应恢复 join");
            });
            target.join()
        });
        paused.recv_timeout(GUARD).expect("join 应看到入口仍在运行");
        release.send(()).expect("放行目标入口");
        assert!(wait_until(|| host_thread_exited(target_tid)).expect("检查目标退出状态"));
        Platform::report(FaultRecord {
            code: FaultCode(u16::MAX),
            thread_id: 0,
            cascade: 0,
        });
        resume.send(()).expect("恢复暂停的 join");
        assert_eq!(joiner.join().expect("joiner 应退出"), Ok(()));
    });
}

#[test]
fn fault_preserves_later_targets_local_panic_during_payload_drop() {
    run_in_fresh_fault_process(|| {
        struct Payload(mpsc::Sender<()>, mpsc::Receiver<()>);
        impl Drop for Payload {
            fn drop(&mut self) {
                self.0.send(()).expect("通知 payload 开始析构");
                self.1.recv_timeout(GUARD).expect("应放行 payload 析构");
            }
        }

        let (start, gate) = mpsc::channel();
        let (at_drop, dropping) = mpsc::channel();
        let (finish, drop_gate) = mpsc::channel();
        let target = spawn_plain(move || {
            gate.recv_timeout(GUARD).expect("应放行目标入口");
            std::panic::panic_any(Payload(at_drop, drop_gate));
        });
        let thread_id = target.thread_id();
        let root = FaultRecord {
            code: FaultCode(22),
            thread_id: 42,
            cascade: 0,
        };
        Platform::report(root);
        start.send(()).expect("先熔断再触发目标 panic");
        dropping
            .recv_timeout(GUARD)
            .expect("目标已经报告本地 panic");
        let (done, joined) = mpsc::channel();
        let joiner = thread::spawn(move || done.send(target.join()).expect("返回 join 结果"));
        let result = joined.recv_timeout(ABORT_GUARD);
        finish.send(()).expect("收尾时放行 panic payload 析构");
        assert_eq!(Platform::poll(), Some(FaultRecord { cascade: 1, ..root }));
        assert_eq!(
            result,
            Ok(Err(RawJoinFailure::Panicked(FaultRecord {
                code: FaultCode::PANIC,
                thread_id,
                cascade: 0,
            })))
        );
        joiner.join().expect("joiner 应退出");
    });
}

fn check_completion_wake_failure(already_waiting: bool) {
    require_procfs();
    let (entered, registered) = mpsc::channel();
    let (release, gate) = mpsc::channel();
    let target = spawn_plain(move || {
        entered.send(tid()).expect("登记目标线程");
        gate.recv_timeout(GUARD).expect("应放行目标入口");
        // 在目标线程的 PAL 内下一次唤醒注入 EIO，std 和其它线程不受影响。
        super::native::inject_wake_errors(libc::EIO, 1);
    });
    let target_tid = registered.recv_timeout(GUARD).expect("获取目标线程编号");
    let thread_id = target.thread_id();
    let joined = if already_waiting {
        let entry_address = target.entry_wait_address();
        let (entered, waiting) = mpsc::channel();
        let (done, result) = mpsc::channel();
        let joiner = thread::spawn(move || {
            entered.send(tid()).expect("登记 joiner");
            done.send(target.join()).expect("回传 join 结果");
        });
        let join_tid = waiting.recv_timeout(GUARD).expect("获取 joiner 线程编号");
        let waiting = wait_until(|| is_join_waiting(join_tid, entry_address));
        release.send(()).expect("joiner 入队后放行目标入口");
        let joined = result.recv_timeout(ABORT_GUARD);
        if joined.is_ok() {
            joiner.join().expect("joiner 应退出");
        }
        assert!(
            waiting.expect("读取 joiner syscall"),
            "注入前 joiner 应实际进入 futex"
        );
        joined.expect("完成通知失效后，等待中的 joiner 必须退场")
    } else {
        release.send(()).expect("放行目标入口");
        let exited = wait_until(|| host_thread_exited(target_tid));
        let joined = target.join();
        assert!(exited.expect("检查目标退出状态"), "目标应已退出");
        joined
    };
    let root = FaultRecord {
        code: super::native::COMPLETION_WAKE_FAILED,
        thread_id,
        cascade: 0,
    };
    assert_eq!(Platform::poll(), Some(root), "必须锁存平台故障");
    assert_eq!(joined, Err(RawJoinFailure::WorldAborted(root)));
}

#[test]
fn thread_completion_wake_failure_is_visible_after_exit() {
    run_in_fresh_fault_process(|| check_completion_wake_failure(false));
}

#[test]
fn thread_completion_wake_failure_releases_waiting_joiner() {
    run_in_fresh_fault_process(|| check_completion_wake_failure(true));
}

#[test]
fn exit_key_creation_retries_after_capacity_is_released() {
    run_in_fresh_fault_process(|| {
        let mut keys = Vec::new();
        loop {
            let mut key = 0;
            // SAFETY：key 指向可写内存，夹具无需登记值或析构。
            match unsafe { libc::pthread_key_create(&mut key, None) } {
                0 => keys.push(key),
                libc::EAGAIN => break,
                errno => panic!("耗尽 POSIX key 时出现意外错误，errno={errno}"),
            }
        }
        let first = Platform::spawn(RawThreadConfig::default(), Box::new(|| {}));
        assert!(matches!(
            first,
            Err(SpawnFailure::HostRefused {
                kind: io::ErrorKind::WouldBlock
            })
        ));
        let freed = keys.pop().expect("夹具应分配到至少一个 key");
        // SAFETY：释放仅由夹具拥有且从未登记值的 key。
        assert_eq!(unsafe { libc::pthread_key_delete(freed) }, 0);
        spawn_plain(|| {})
            .join()
            .expect("释放容量后 spawn 应可重试");
        for key in keys {
            // SAFETY：释放仅由夹具拥有且从未登记值的 key。
            assert_eq!(unsafe { libc::pthread_key_delete(key) }, 0);
        }
    });
}

#[path = "fatal_tests.rs"]
mod fatal_tests;

#[test]
fn thread_successful_join_observes_tls_destruction() {
    struct FlagOnDrop(Arc<AtomicU32>);
    impl Drop for FlagOnDrop {
        fn drop(&mut self) {
            self.0.store(1, Ordering::Release);
        }
    }
    thread_local! {
        static FLAG: std::cell::OnceCell<FlagOnDrop> = const { std::cell::OnceCell::new() };
    }
    let done = Arc::new(AtomicU32::new(0));
    let thread_flag = Arc::clone(&done);
    spawn_plain(move || FLAG.with(|flag| assert!(flag.set(FlagOnDrop(thread_flag)).is_ok())))
        .join()
        .expect("线程应该正常完成");
    assert_eq!(
        done.load(Ordering::Acquire),
        1,
        "join 成功时 TLS 析构已完成"
    );
}

#[test]
fn fault_later_report_completes_publication_with_first_report_paused() {
    run_in_fresh_fault_process(|| {
        require_procfs();
        let (selected, paused) = mpsc::channel();
        let (release, resume) = mpsc::channel();
        let first = FaultRecord {
            code: FaultCode(19),
            thread_id: u64::MAX,
            cascade: 0,
        };
        let second = FaultRecord {
            thread_id: 6,
            ..first
        };
        let (entered, waiting) = mpsc::channel();
        let (woke, woken) = mpsc::channel();
        let waiter = thread::spawn(move || {
            entered.send(tid()).expect("登记 Fault 等待者");
            woke.send(Platform::wait_while_healthy(Some(GUARD)))
                .expect("回传唤醒结果");
        });
        let tid = waiting.recv_timeout(GUARD).expect("获取 Fault 等待者编号");
        let queued = wait_until(|| is_waiting_on_fault(tid));

        let first_reporter = thread::spawn(move || {
            super::native::set_after_claim_hook(move || {
                selected.send(()).expect("首个报告已选中");
                resume.recv_timeout(GUARD).expect("首个报告必须被放行");
            });
            Platform::report(first);
        });
        paused
            .recv_timeout(GUARD)
            .expect("首个报告必须停在 CAS 之后");
        let (done, observed) = mpsc::channel();
        let later = thread::spawn(move || {
            Platform::report(second);
            let status = Platform::poll();
            let refused = Platform::spawn(RawThreadConfig::default(), Box::new(|| {}));
            done.send((status, refused)).expect("回传后到者的观察");
        });
        let result = observed.recv_timeout(ABORT_GUARD);
        let wake = woken.recv_timeout(WAKE_GUARD);
        let wake_count = super::native::last_fault_wake_count();
        release.send(()).expect("放行首个报告");
        first_reporter.join().expect("首个报告线程");
        later.join().expect("后到报告线程");
        waiter.join().expect("Fault 等待者");
        assert!(
            queued.expect("读取 Fault 等待者 syscall"),
            "应进入 Fault futex"
        );
        let (polled, spawn) = result.expect("首个报告暂停时后到报告必须返回");
        let expected = FaultRecord {
            cascade: 1,
            ..first
        };
        assert_eq!(polled, Some(expected));
        assert!(matches!(spawn, Err(SpawnFailure::WorldAborted(record)) if record == expected));
        assert!(wake_count >= 1, "首个报告暂停时后到者必须实际唤醒等待者");
        assert_eq!(wake, Ok(Ok(FutexWaitOutcome::Woken)));
    });
}

#[test]
fn fault_concurrent_reports_preserve_one_root_and_count_every_cascade() {
    run_in_fresh_fault_process(|| {
        const REPORTERS: u32 = 32;
        let start = Arc::new(AtomicU32::new(0));
        let handles: Vec<_> = (0..REPORTERS)
            .map(|index| {
                let start = Arc::clone(&start);
                thread::spawn(move || {
                    while start.load(Ordering::Acquire) == 0 {
                        let outcome = Platform::wait32(&start, 0, Some(GUARD)).expect("可等待开闸");
                        assert_ne!(outcome, FutexWaitOutcome::TimedOut, "报告起闸超时");
                    }
                    // 报告自带的 cascade 不计入进程观测值。
                    Platform::report(FaultRecord {
                        code: FaultCode(u16::try_from(index % 4).expect("故障码")),
                        thread_id: u64::from(index),
                        cascade: u32::MAX,
                    });
                    Platform::poll().expect("report 返回后必须已熔断")
                })
            })
            .collect();
        start.store(1, Ordering::Release);
        Platform::wake_all(&start);
        let observed: Vec<_> = handles
            .into_iter()
            .map(|handle| handle.join().expect("报告线程"))
            .collect();
        let root = Platform::poll().expect("应有全局根因");
        assert!(root.thread_id < u64::from(REPORTERS));
        assert_eq!(u64::from(root.code.0), root.thread_id % 4);
        assert_eq!(root.cascade, REPORTERS - 1);
        assert!(
            observed
                .iter()
                .all(|seen| (seen.thread_id, seen.code) == (root.thread_id, root.code))
        );
    });
}
