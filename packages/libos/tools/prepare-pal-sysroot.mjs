// 独立验证使用固定源码的私有副本，保留产品已有的早期 panic 钩子。
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { appendFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { preparePinnedSysroot } from "../../../scripts/wasm-panic/prepare-sysroot.mjs";

const tlsPatch = `
#[cfg(all(target_arch = "wasm32", target_feature = "atomics"))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn libos_pal_destroy_tls() {
    unsafe { destructors::run() };
    crate::rt::thread_cleanup();
}
`;

export async function preparePalSysroot(rustc, destination) {
  await preparePinnedSysroot(rustc, destination);
  try {
    if (createHash("sha256").update(tlsPatch).digest("hex") !== "a474fd3e546e87090f98024ade847896f9b7976bf1566fd5eedf72a35159eedb") {
      throw new Error("TLS 补丁摘要不匹配");
    }
    const std = join(destination, "lib/rustlib/src/rust/library/std/src");
    const tls = join(std, "sys/thread_local/mod.rs");
    await appendFile(tls, tlsPatch);
    for (const [file, digest] of [
      [tls, "801062144d66e816be832cd317d02d5644c80a803d088c9d2022672db348a679"],
      [join(std, "panicking.rs"), "ed40ab33ab8f8bb1e30af15d03b7d82679a5a8ffb8804baf8c9301f9c7d2082c"],
    ]) {
      if (createHash("sha256").update(await readFile(file)).digest("hex") !== digest) {
        throw new Error("私有 std 补丁产物摘要不匹配: " + file);
      }
    }
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await preparePalSysroot(...process.argv.slice(2));
}
