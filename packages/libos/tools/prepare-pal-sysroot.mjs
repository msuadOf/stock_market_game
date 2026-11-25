// 独立验证使用固定源码的私有副本，保留产品已有的早期 panic 钩子。
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { preparePinnedSysroot } from "../../../scripts/wasm-panic/prepare-sysroot.mjs";

const [rustc, destination] = process.argv.slice(2);
await preparePinnedSysroot(rustc, destination);
await appendFile(join(destination, "lib/rustlib/src/rust/library/std/src/sys/thread_local/mod.rs"), `
#[cfg(all(target_arch = "wasm32", target_feature = "atomics"))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn libos_pal_destroy_tls() {
    unsafe { destructors::run() };
    crate::rt::thread_cleanup();
}
`);
