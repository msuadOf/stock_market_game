import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { preparePalSysroot } from "../../../packages/libos/tools/prepare-pal-sysroot.mjs";
import { stat } from "node:fs/promises";

const run = promisify(execFile);
const root = process.cwd();
const rustc = (await run("rustup", ["which", "--toolchain", "nightly-2026-09-05", "rustc"])).stdout.trim();
const sysroot = path.join(root, ".tmp/ws1k-sysroot4");
await preparePalSysroot(rustc, sysroot);
const { stdout } = await run("cargo", ["+nightly-2026-09-05", "-Zunstable-options", "config", "get", "--format=json", "target.wasm32-unknown-unknown.rustflags"], { cwd: path.join(root, "apps/web-wasm") });
const flags = JSON.parse(stdout).target["wasm32-unknown-unknown"].rustflags;
if (flags.filter(flag => flag.startsWith("panic=")).join() !== "panic=unwind") throw new Error("unexpected product panic flags");
const encoded = flags.map(flag => flag === "panic=unwind" ? "panic=abort" : flag).join("\x1f");
const wrapper = path.join(root, ".tmp/ws1k-rustc-wrapper");
await run(rustc, [path.join(root, "scripts/wasm-panic/rustc-wrapper.rs"), "-o", wrapper]);
// 仓库既有 LICENSE 为空，正式 executeWasmPackBuild 门禁已显式拒绝；本脚本仅构建
// 本地 verification-harness 取证制品，不发布、不复制 LICENSE，也不修改该用户文件。
if ((await stat(path.join(root, "LICENSE"))).size !== 0) throw new Error("LICENSE 已变化，必须重新评估构建门禁");
process.stderr.write("WS1k 警告：LICENSE 为既有空文件，正式打包门禁不可用；仅运行本地 verification-harness 构建。\n");
const child = (await import("node:child_process")).spawn("wasm-pack", ["build", "apps/web-wasm", "--target", "web", "--release", "--no-opt", "--out-dir", ".tmp/ws1k-abort-pkg", "--features=verification-harness"], {
  cwd: root,
  env: { ...process.env, RUSTUP_TOOLCHAIN: "nightly-2026-09-05", CARGO_TARGET_DIR: path.join(root, ".tmp/ws1k-abort-target"), CARGO_BUILD_JOBS: "16", CARGO_ENCODED_RUSTFLAGS: encoded, RUSTC_WRAPPER: wrapper, WASM_PANIC_SYSROOT: sysroot },
  stdio: "inherit",
});
await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`wasm-pack exited ${code ?? signal}`))); });
console.log("WS1k abort verification-harness 构建完成");
