//! 在独立进程注入 Native PAL 错误，核对 stderr 异常时的线程或进程退场。

use super::{
    GUARD, Platform, RawJoin, RawThread, RawThreadConfig, drain_child_output, host_thread_exited,
    is_join_waiting_on_both, is_waiting_on_address, require_procfs, spawn_plain, syscall_args, tid,
    wait_for_child, wait_until,
};
use core::sync::atomic::{AtomicU32, Ordering};
use std::io::{self, Write};
use std::os::{
    fd::{AsRawFd, OwnedFd},
    unix::{net::UnixStream, process::ExitStatusExt},
};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use super::super::native::{
    COMPLETION_WAKE_FAILED, EXIT_REGISTRATION_FAILED, FatalOperation, NativeJoin, fatal_diagnostic,
    inject_exit_registration_error, inject_wake_errors, last_fault_wake_count,
    recoverable_completion_wake_diagnostic, set_before_fatal_abort_hook,
};
use super::{FaultRecord, RawFault, RawJoinFailure};

const EXIT_LIMIT: Duration = Duration::from_secs(3);

#[derive(Clone, Copy)]
enum Failure {
    CompletionAndFaultWake,
    Registration,
}

#[derive(Clone, Copy)]
enum Stderr {
    Normal,
    FullDevice,
    Closed,
    FullBlockingPipe,
    ContendedPipe,
}

#[test]
fn double_wake_failure_aborts_with_normal_stderr() {
    check_abort(Failure::CompletionAndFaultWake, Stderr::Normal);
}

#[test]
fn double_wake_failure_aborts_with_full_device_stderr() {
    check_abort(Failure::CompletionAndFaultWake, Stderr::FullDevice);
}

#[test]
fn double_wake_failure_aborts_with_closed_stderr() {
    check_abort(Failure::CompletionAndFaultWake, Stderr::Closed);
}

#[test]
fn double_wake_failure_aborts_with_blocking_stderr() {
    check_abort(Failure::CompletionAndFaultWake, Stderr::FullBlockingPipe);
}

#[test]
fn registration_failure_aborts_with_normal_stderr() {
    check_abort(Failure::Registration, Stderr::Normal);
}

#[test]
fn registration_failure_aborts_with_full_device_stderr() {
    check_abort(Failure::Registration, Stderr::FullDevice);
}

#[test]
fn registration_failure_aborts_with_closed_stderr() {
    check_abort(Failure::Registration, Stderr::Closed);
}

#[test]
fn registration_failure_aborts_with_blocking_stderr() {
    check_abort(Failure::Registration, Stderr::FullBlockingPipe);
}

#[test]
fn double_wake_failure_aborts_with_contended_stderr() {
    check_abort(Failure::CompletionAndFaultWake, Stderr::ContendedPipe);
}

#[test]
fn registration_failure_aborts_with_contended_stderr() {
    check_abort(Failure::Registration, Stderr::ContendedPipe);
}

#[test]
fn recoverable_wake_failure_exits_with_full_device_stderr() {
    check_recoverable(Stderr::FullDevice);
}

#[test]
fn recoverable_wake_failure_exits_with_contended_stderr() {
    check_recoverable(Stderr::ContendedPipe);
}

fn run_stderr_case(
    stderr_mode: Stderr,
    run_child: impl FnOnce(),
) -> (ExitStatus, String, String, Duration) {
    const CHILD_CASE: &str = "LIBOS_PAL_TEST_STDERR_CASE";
    let current = thread::current();
    let case = current.name().expect("测试线程应带有测试全名");
    if std::env::var_os(CHILD_CASE).as_deref() == Some(case.as_ref()) {
        let _stderr_peer = configure_stderr(stderr_mode);
        run_child();
        // 退出进程时一并回收夹具线程，保持 stderr 在验证期间受阻。
        std::process::exit(0);
    }

    let started = Instant::now();
    let mut child = Command::new(std::env::current_exe().expect("读取测试二进制路径"))
        .args(["--exact", case, "--nocapture"])
        .env(CHILD_CASE, case)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("启动退场测试子进程");
    let stdout = drain_child_output(child.stdout.take().expect("捕获子进程 stdout"));
    let stderr = drain_child_output(child.stderr.take().expect("捕获子进程 stderr"));
    let status = wait_for_child(&mut child, EXIT_LIMIT.saturating_sub(started.elapsed()));
    let elapsed = started.elapsed();
    let stdout = stdout.join().expect("应已读完 stdout");
    let stderr = stderr.join().expect("应已读完 stderr");
    let stdout = String::from_utf8_lossy(&stdout);
    let stderr = String::from_utf8_lossy(&stderr);
    let status =
        status.unwrap_or_else(|error| panic!("独立用例 {case}：{error}\n{stdout}\n{stderr}"));
    println!("{case}：{status}，耗时 {elapsed:?}\n{stdout}{stderr}");
    (status, stdout.into_owned(), stderr.into_owned(), elapsed)
}

fn check_abort(failure: Failure, stderr_mode: Stderr) {
    let (status, stdout, stderr, elapsed) = run_stderr_case(stderr_mode, || {
        fail_with_queued_joiner(failure, matches!(stderr_mode, Stderr::ContendedPipe))
    });
    assert_eq!(
        status.signal(),
        Some(libc::SIGABRT),
        "{status}\n{stdout}\n{stderr}"
    );
    let expected = match failure {
        Failure::CompletionAndFaultWake => "FUTEX_WAKE_PRIVATE",
        Failure::Registration => "pthread_setspecific",
    };
    assert!(
        stdout.contains(&format!("确认进程内诊断：{expected}")),
        "{stdout}"
    );
    assert!(stderr.is_empty(), "致命路径应避免向 stderr 写入\n{stderr}");
    assert!(stdout.contains("确认 joiner 已入队"), "{stdout}");
    if matches!(stderr_mode, Stderr::ContendedPipe) {
        assert!(stdout.contains("确认 splice 持有 pipe mutex"), "{stdout}");
        assert!(
            stdout.contains("确认 joiner 已入队 futex_waitv"),
            "{stdout}"
        );
        assert!(stdout.contains("确认内核唤醒已入队 joiner"), "{stdout}");
    }
    assert!(
        elapsed <= EXIT_LIMIT,
        "隔离子进程超过 {EXIT_LIMIT:?} 才结束：{elapsed:?}"
    );
}

fn check_recoverable(stderr_mode: Stderr) {
    let (status, stdout, stderr, elapsed) = run_stderr_case(stderr_mode, fail_completion_wake_once);
    assert!(status.success(), "{status}\n{stdout}\n{stderr}");
    assert!(
        stdout.contains("确认完成槽、POSIX 退出标记和物理退出"),
        "{stdout}"
    );
    assert!(
        stdout.contains("确认两个 joiner 返回同一根因并完成 detach"),
        "{stdout}"
    );
    assert!(stderr.is_empty(), "{stderr}");
    if matches!(stderr_mode, Stderr::ContendedPipe) {
        assert!(stdout.contains("确认 splice 持有 pipe mutex"), "{stdout}");
    }
    assert!(
        elapsed <= EXIT_LIMIT,
        "隔离子进程超过 {EXIT_LIMIT:?}：{elapsed:?}"
    );
}

fn fail_completion_wake_once() {
    require_procfs();
    static PANICS: AtomicU32 = AtomicU32::new(0);
    std::panic::set_hook(Box::new(|info| {
        PANICS.fetch_add(1, Ordering::Relaxed);
        println!("观察到 panic，tid={}，{info}", tid());
    }));

    struct ExitGate(mpsc::Sender<libc::pid_t>, mpsc::Receiver<()>);
    impl Drop for ExitGate {
        fn drop(&mut self) {
            self.0.send(tid()).expect("回传目标的 TLS 析构线程号");
            self.1.recv_timeout(GUARD).expect("等待放行 TLS 析构");
        }
    }
    thread_local! {
        static EXIT_GATE: std::cell::OnceCell<ExitGate> = const { std::cell::OnceCell::new() };
    }

    let (tls_started, tls_waiting) = mpsc::channel();
    let (release_tls, tls_gate) = mpsc::channel();
    let (target_started, target_waiting) = mpsc::channel();
    let (release_target, target_gate) = mpsc::channel();
    let target = spawn_plain(move || {
        EXIT_GATE.with(|slot| assert!(slot.set(ExitGate(tls_started, tls_gate)).is_ok()));
        target_started.send(tid()).expect("回传目标线程号");
        target_gate
            .recv_timeout(GUARD)
            .expect("等待两个 joiner 入队");
        inject_wake_errors(libc::EIO, 1);
    });
    let target_tid = target_waiting.recv_timeout(GUARD).expect("读取目标线程号");
    let thread_id = target.thread_id();
    let completion = target.observe_completion();

    let (spectator_started, spectator_waiting) = mpsc::channel();
    let (release_spectator, spectator_gate) = mpsc::channel();
    let spectator = spawn_plain(move || {
        spectator_started.send(tid()).expect("回传旁观线程号");
        spectator_gate
            .recv_timeout(GUARD)
            .expect("等待放行旁观线程");
    });
    let spectator_tid = spectator_waiting
        .recv_timeout(GUARD)
        .expect("读取旁观线程号");

    let target_join = queue_joiner(target);
    let spectator_join = queue_joiner(spectator);
    assert!(
        wait_until(|| {
            Ok(is_join_waiting_on_both(target_join.0, target_join.1)?
                && is_join_waiting_on_both(spectator_join.0, spectator_join.1)?)
        })
        .expect("读取两个 joiner 的等待向量"),
        "两个 joiner 都应入队 futex_waitv"
    );
    println!("确认两个 joiner 已入队 futex_waitv");
    release_target
        .send(())
        .expect("放行目标注入单次完成唤醒错误");

    let root = FaultRecord {
        code: COMPLETION_WAKE_FAILED,
        thread_id,
        cascade: 0,
    };
    for (_, _, result) in [target_join, spectator_join] {
        assert_eq!(
            result.recv_timeout(GUARD),
            Ok(Err(RawJoinFailure::WorldAborted(root)))
        );
    }
    assert_eq!(Platform::poll(), Some(root));
    // 结果在 join 返回后发送。两个目标仍存活，pthread_tryjoin_np 尚不能回收它们。
    assert!(!host_thread_exited(target_tid).expect("检查目标仍存活"));
    assert!(!host_thread_exited(spectator_tid).expect("检查旁观线程仍存活"));
    println!("确认两个 joiner 返回同一根因并完成 detach：{root:?}");

    // 先打开析构闸门，收到 TLS 通知后再核对 PAL 的 POSIX key 标记和真实退出。
    release_tls.send(()).expect("放行 TLS 析构");
    release_spectator
        .send(())
        .expect("放行已 detach 的旁观线程");
    let tls = tls_waiting.recv_timeout(GUARD);
    if tls.is_err() {
        let syscall = syscall_args::<2>(target_tid, libc::SYS_write).expect("读取目标 syscall");
        let wchan = std::fs::read_to_string(format!("/proc/self/task/{target_tid}/wchan"));
        panic!(
            "目标 TLS 析构未开始：tid={target_tid}，{tls:?}，write 参数={syscall:?}，wchan={wchan:?}"
        );
    }
    assert_eq!(tls, Ok(target_tid));
    // joiner 可能先于目标保存唤醒计数返回。TLS 通知证明目标已越过记录点。
    assert_eq!(
        last_fault_wake_count(),
        2,
        "熔断唤醒须命中两个已入队 joiner"
    );
    assert!(
        wait_until(|| {
            Ok(host_thread_exited(target_tid)? && host_thread_exited(spectator_tid)?)
        })
        .expect("检查已 detach 的线程是否物理退出"),
        "已 detach 的两个线程应物理退出"
    );
    let (outcome_written, exit_marked) = completion();
    let panics = PANICS.load(Ordering::Relaxed);
    assert_eq!(
        (outcome_written, exit_marked, panics),
        (true, true, 0),
        "物理退出后核对完成槽写入、POSIX 退出标记和 panic 次数"
    );
    let diagnostic = recoverable_completion_wake_diagnostic();
    assert_eq!(diagnostic >> 32, target_tid as u64);
    assert_eq!(diagnostic as u32, libc::EIO as u32);
    assert_eq!(fatal_diagnostic(), 0);
    println!("确认完成槽、POSIX 退出标记和物理退出，panic 次数为 {panics}");
    println!(
        "确认可恢复唤醒诊断，tid={target_tid}，errno={}",
        diagnostic as u32
    );
}

fn queue_joiner(
    target: NativeJoin,
) -> (
    libc::pid_t,
    usize,
    mpsc::Receiver<Result<(), RawJoinFailure>>,
) {
    let address = target.entry_wait_address();
    let (entered, waiting) = mpsc::channel();
    let (done, result) = mpsc::channel();
    thread::spawn(move || {
        entered.send(tid()).expect("回传 joiner 线程号");
        done.send(target.join()).expect("回传 join 结果");
    });
    (
        waiting.recv_timeout(GUARD).expect("读取 joiner 线程号"),
        address,
        result,
    )
}

fn configure_stderr(mode: Stderr) -> Option<OwnedFd> {
    let fd = libc::STDERR_FILENO;
    match mode {
        Stderr::Normal => None,
        Stderr::FullDevice => {
            let full = std::fs::OpenOptions::new()
                .write(true)
                .open("/dev/full")
                .expect("打开 /dev/full");
            set_stderr(&full);
            None
        }
        Stderr::Closed => {
            // SAFETY：子进程独占此重定向，没有持有 fd 2 所有权的 Rust 句柄。
            assert_eq!(unsafe { libc::close(fd) }, 0);
            None
        }
        Stderr::FullBlockingPipe => {
            let (reader, mut writer) = io::pipe().expect("创建阻塞 stderr 管道");
            // SAFETY：writer 拥有活跃的 pipe fd；F_GETPIPE_SZ 无额外参数。
            let capacity = unsafe { libc::fcntl(writer.as_raw_fd(), libc::F_GETPIPE_SZ) };
            assert!(
                capacity > 0,
                "读取 pipe 容量失败：{}",
                io::Error::last_os_error()
            );
            writer
                .write_all(&vec![0; capacity as usize])
                .expect("恰好填满阻塞 pipe");
            set_stderr(&writer);
            Some(reader.into())
        }
        Stderr::ContendedPipe => Some(contend_stderr_pipe().into()),
    }
}

fn contend_stderr_pipe() -> UnixStream {
    let (reader, mut writer) = io::pipe().expect("创建有余量的 stderr 管道");
    writer.write_all(b"x").expect("只在 stderr 管道放一个字节");
    set_stderr(&writer);

    let (sink, mut source) = UnixStream::pair().expect("创建 splice 的 socket");
    source
        .set_nonblocking(true)
        .expect("临时以非阻塞方式填满 socket");
    loop {
        match source.write(&[0; 4096]) {
            Ok(written) => assert!(written > 0, "应推进 socket 填充"),
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => break,
            Err(error) => panic!("填充 socket 失败：{error}"),
        }
    }
    source
        .set_nonblocking(false)
        .expect("splice 要以阻塞方式等待 socket");

    let pipe_fd = reader.as_raw_fd() as u64;
    let socket_fd = source.as_raw_fd() as u64;
    let (entered, waiting) = mpsc::channel();
    thread::spawn(move || {
        entered.send(tid()).expect("回传 splice 线程号");
        // SAFETY：两端 fd 都由本线程持有，偏移指针为空，splice 在 socket 满时阻塞。
        let result = unsafe {
            libc::splice(
                reader.as_raw_fd(),
                core::ptr::null_mut(),
                source.as_raw_fd(),
                core::ptr::null_mut(),
                1,
                0,
            )
        };
        panic!(
            "splice 不应提前退出：{result}，{}",
            io::Error::last_os_error()
        );
    });
    let holder = waiting.recv_timeout(GUARD).expect("读取 splice 线程号");
    let wchan = format!("/proc/self/task/{holder}/wchan");
    assert!(
        wait_until(|| {
            let symbol = std::fs::read_to_string(&wchan)?;
            if (symbol.contains("sock") || symbol.contains("unix"))
                && syscall_args::<6>(holder, libc::SYS_splice)?
                    == Some([pipe_fd, 0, socket_fd, 0, 1, 0])
            {
                println!(
                    "确认 splice 持有 pipe mutex，tid={holder}，pipe fd={pipe_fd}，socket fd={socket_fd}，wchan={symbol}"
                );
                return Ok(true);
            }
            Ok(false)
        })
        .expect("读取 splice 的内核等待点"),
        "splice 应持有 pipe mutex 并等待已满的 socket"
    );
    // 保留 socket 读端且不读取，避免 splice 放开 pipe mutex。
    sink
}

fn set_stderr(source: &impl AsRawFd) {
    // SAFETY：source fd 在调用期间有效，fd 2 在隔离子进程中专作 stderr。
    let fd = unsafe { libc::dup2(source.as_raw_fd(), libc::STDERR_FILENO) };
    assert_eq!(
        fd,
        libc::STDERR_FILENO,
        "重定向 stderr 失败：{}",
        io::Error::last_os_error()
    );
}

fn disable_core_dump() {
    // SAFETY：只修改隔离测试进程，避免 core_pattern 管道的收集器拖延退出。
    assert_eq!(unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) }, 0);
}

fn fail_with_queued_joiner(failure: Failure, require_waitv: bool) -> ! {
    require_procfs();
    let (release, gate) = mpsc::channel();
    let await_joiner = move || {
        let (thread_id, queued_on_waitv) = gate.recv_timeout(GUARD).expect("等待 joiner 入队");
        set_before_fatal_abort_hook(move || {
            verify_fatal_observation(failure, thread_id, queued_on_waitv)
        });
    };
    let target = match failure {
        Failure::CompletionAndFaultWake => spawn_plain(move || {
            await_joiner();
            inject_wake_errors(libc::EIO, 2);
        }),
        Failure::Registration => {
            inject_exit_registration_error(await_joiner);
            Platform::spawn(
                RawThreadConfig::default(),
                Box::new(|| {
                    // SAFETY：入口意外运行时，用与 SIGABRT 可区分的退出状态通知父进程。
                    unsafe { libc::_exit(97) };
                }),
            )
            .expect("应创建目标宿主线程")
        }
    };
    let thread_id = target.thread_id();
    let entry_address = target.entry_wait_address();
    let (entered, waiting) = mpsc::channel();
    thread::spawn(move || {
        entered.send(tid()).expect("回传 joiner 线程号");
        target.join()
    });
    let join_tid = waiting.recv_timeout(GUARD).expect("读取 joiner 线程号");
    let mut queued_on_waitv = false;
    assert!(
        wait_until(|| {
            if is_join_waiting_on_both(join_tid, entry_address)? {
                queued_on_waitv = true;
                println!("确认 joiner 已入队 futex_waitv，完成字={entry_address:#x}");
                return Ok(true);
            }
            if !require_waitv && is_waiting_on_address(join_tid, entry_address)? {
                println!("确认 joiner 已入队 FUTEX_WAIT_PRIVATE，完成字={entry_address:#x}");
                return Ok(true);
            }
            Ok(false)
        })
        .expect("读取 joiner 的准确等待字")
    );
    // 非 dumpable 进程无法打开上述 /proc 路径，因此在取样结束后设置。
    disable_core_dump();
    release
        .send((thread_id, queued_on_waitv))
        .expect("在 joiner 入队后放行目标");
    // joiner 可能先于 SIGABRT 被调度。继续持有 stderr 夹具，由父进程监督退场期限。
    thread::sleep(Duration::from_secs(3));
    panic!("故障应终止整个进程");
}

fn verify_fatal_observation(failure: Failure, thread_id: u64, queued_on_waitv: bool) {
    let (code, operation, errno, wake_errno, description) = match failure {
        Failure::CompletionAndFaultWake => (
            COMPLETION_WAKE_FAILED,
            FatalOperation::CompletionAndFaultWake,
            libc::EIO,
            libc::EIO,
            "FUTEX_WAKE_PRIVATE",
        ),
        Failure::Registration => (
            EXIT_REGISTRATION_FAILED,
            FatalOperation::ExitRegistration,
            libc::ENOMEM,
            0,
            "pthread_setspecific",
        ),
    };
    assert_eq!(
        Platform::poll(),
        Some(FaultRecord {
            code,
            thread_id,
            cascade: 0
        })
    );
    let diagnostic = fatal_diagnostic();
    assert_eq!(diagnostic >> 63, operation as u64);
    assert_eq!((diagnostic >> 32) as u32 & i32::MAX as u32, tid() as u32);
    assert_eq!((diagnostic >> 16) as u16, wake_errno as u16);
    assert_eq!(diagnostic as u16, errno as u16);
    println!("确认进程内诊断：{description}，errno={errno}，wake_errno={wake_errno}");
    if queued_on_waitv {
        let woken = last_fault_wake_count();
        assert_eq!(woken, 1, "熔断唤醒须命中唯一的无超时等待者");
        println!("确认内核唤醒已入队 joiner，FUTEX_WAKE_PRIVATE={woken}");
    }
}
