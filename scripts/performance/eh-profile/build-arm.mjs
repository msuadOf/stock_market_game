// Build one product replay arm with the same private sysroot preparation as the frontend.
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { executeBuildCommand } from "../../build-targets.mjs";
import { withFrontendWasmSysroot } from "../../frontend-wasm-sysroot.mjs";
import { executeWasmPackBuild } from "../../wasm-pack-build.mjs";

const [arm, targetDirectory] = process.argv.slice(2);
if (!["abort", "unwind", "legacy"].includes(arm) || !targetDirectory) {
  throw new Error("usage: node build-arm.mjs abort|unwind|legacy CARGO_TARGET_DIR");
}
const root = path.resolve(import.meta.dirname, "../../..");
const flags = execFileSync("python3", ["-c", "import sys,units; print(chr(31).join(units.flags(sys.argv[1])), end='')", arm], {
  cwd: import.meta.dirname, encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
});
const out = path.join(root, "apps/web-wasm/wasm-pack-output/eh-audit", arm, "pkg");
await mkdir(path.dirname(out), { recursive: true });
const command = {
  command: "wasm-pack", cwd: root,
  args: ["build", "apps/web-wasm", "--target", "web", "--release", "--out-dir", out,
    "--features", "verification-harness,libos/native-async", "--locked"],
  env: { RUSTUP_TOOLCHAIN: "nightly-2026-09-05", CARGO_TARGET_DIR: path.resolve(targetDirectory),
    CARGO_ENCODED_RUSTFLAGS: flags, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? "6" },
};
await withFrontendWasmSysroot(command, configured => executeWasmPackBuild(root, configured, executeBuildCommand));
