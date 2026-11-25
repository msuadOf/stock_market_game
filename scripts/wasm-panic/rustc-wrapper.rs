use std::convert::TryFrom;
use std::env;
use std::ffi::OsStr;
use std::process::{Command, ExitCode};

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(message) => {
            eprintln!("rustc wrapper: {message}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<ExitCode, String> {
    let sysroot = env::var_os("WASM_PANIC_SYSROOT")
        .filter(|value| !value.is_empty())
        .ok_or("必须提供 WASM_PANIC_SYSROOT")?;
    let mut args = env::args_os().skip(1);
    let rustc = args.next().ok_or("必须提供 rustc 路径")?;
    let args: Vec<_> = args.collect();
    if args.iter().any(|arg| {
        arg == OsStr::new("--sysroot") || arg.to_string_lossy().starts_with("--sysroot=")
    }) {
        return Err("禁止覆盖 WASM_PANIC_SYSROOT".into());
    }
    // Cargo 可通过符号链接或解析后的绝对路径编译私有 std。
    let canonical = std::fs::canonicalize(&sysroot)
        .map_err(|error| format!("无法解析私有 sysroot：{error}"))?;
    let remap = |path: &OsStr| {
        let mut arg = std::ffi::OsString::from("--remap-path-prefix=");
        arg.push(path);
        arg.push("=/rust/libos-sysroot");
        arg
    };
    let mut compiler = Command::new(rustc);
    compiler.arg(remap(&sysroot));
    if canonical.as_os_str() != sysroot {
        compiler.arg(remap(canonical.as_os_str()));
    }
    let status = compiler
        .arg("--sysroot")
        .arg(sysroot)
        .args(args)
        .status()
        .map_err(|error| format!("无法运行 rustc：{error}"))?;
    Ok(status.code().and_then(|code| u8::try_from(code).ok()).map_or(ExitCode::FAILURE, ExitCode::from))
}
