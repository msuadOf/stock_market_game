fn main() {
    let family = std::env::var("CARGO_CFG_TARGET_FAMILY").unwrap_or_default();
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let mut flags = Vec::new();
    if family == "wasm" {
        flags.push("libos_wasm");
    } else {
        flags.push("libos_native");
    }
    if family.split(',').any(|f| f == "unix") {
        flags.push("libos_unix");
    }
    if os == "linux" {
        flags.push("libos_linux");
    }
    println!("cargo:cfg_flags={}", flags.join(","));
    println!("cargo:rerun-if-changed=build.rs");
}
