import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { preparePalSysroot } from "../../../packages/libos/tools/prepare-pal-sysroot.mjs";

const run = promisify(execFile);
const mode = process.argv[2];
if (!["abort", "unwind"].includes(mode)) throw new Error("构建模式必须为 abort 或 unwind");
const root = process.cwd();
const rustc = (await run("rustup", ["which", "--toolchain", "nightly-2026-09-05", "rustc"])).stdout.trim();
const sysroot = path.join(root, `.tmp/ws1l-${mode}-sysroot2`);
await preparePalSysroot(rustc, sysroot);
const { stdout } = await run("cargo", ["+nightly-2026-09-05", "-Zunstable-options", "config", "get", "--format=json", "target.wasm32-unknown-unknown.rustflags"], { cwd: path.join(root, "apps/web-wasm") });
const flags = JSON.parse(stdout).target["wasm32-unknown-unknown"].rustflags;
if (flags.filter(flag => flag.startsWith("panic=")).join() !== "panic=unwind") throw new Error("产品 panic flags 已变化");
const encoded = flags.map(flag => mode === "abort" && flag === "panic=unwind" ? "panic=abort" : flag).join("\x1f");
const wrapper = path.join(root, `.tmp/ws1l-${mode}-rustc-wrapper2`);
await run(rustc, [path.join(root, "scripts/wasm-panic/rustc-wrapper.rs"), "-o", wrapper]);
const child = spawn("wasm-pack", ["build", "apps/web-wasm", "--target", "web", "--release", "--no-opt", "--out-dir", `.tmp/ws1l-${mode}-pkg2`, "--features=verification-harness"], {
  cwd: root,
  env: { ...process.env, RUSTUP_TOOLCHAIN: "nightly-2026-09-05", CARGO_TARGET_DIR: path.join(root, `.tmp/ws1l-${mode}-target2`), CARGO_BUILD_JOBS: "16", CARGO_ENCODED_RUSTFLAGS: encoded, RUSTC_WRAPPER: wrapper, WASM_PANIC_SYSROOT: sysroot },
  stdio: "inherit",
});
await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`wasm-pack exited ${code ?? signal}`))); });
console.log(`WS1l ${mode} verification-harness 构建完成`);
