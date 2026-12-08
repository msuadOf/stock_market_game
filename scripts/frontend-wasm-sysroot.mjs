import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { preparePalSysroot } from "../packages/libos/tools/prepare-pal-sysroot.mjs";

const execFileAsync = promisify(execFile);

async function resolvePinnedRustc() {
  const { stdout } = await execFileAsync("rustup", ["which", "--toolchain", "nightly-2026-09-05", "rustc"]);
  const rustc = stdout.trim();
  if (!path.isAbsolute(rustc) || rustc.includes("\n")) throw new Error("rustup did not return an absolute rustc path");
  return rustc;
}

export async function withFrontendWasmSysroot(command, run, { tempRoot = tmpdir(), environment = process.env, resolveRustc = resolvePinnedRustc, prepare = preparePalSysroot, compile = execFileAsync, host = process.platform } = {}) {
  if (environment.RUSTC_WRAPPER || command.env.RUSTC_WRAPPER || environment.RUSTC_WORKSPACE_WRAPPER || command.env.RUSTC_WORKSPACE_WRAPPER) throw new Error("existing RUSTC_WRAPPER or RUSTC_WORKSPACE_WRAPPER cannot be combined with the controlled sysroot");
  const panic = command.env.LIBOS_WASM_PANIC ?? environment.LIBOS_WASM_PANIC ?? "unwind";
  if (!["abort", "unwind"].includes(panic)) throw new Error("LIBOS_WASM_PANIC must be abort or unwind");
  const { stdout } = await execFileAsync("cargo", ["+nightly-2026-09-05", "-Zunstable-options", "config", "get", "--format=json", "target.wasm32-unknown-unknown.rustflags"], {
    cwd: path.resolve(import.meta.dirname, "../apps/web-wasm"),
  });
  const flags = JSON.parse(stdout).target["wasm32-unknown-unknown"].rustflags;
  if (flags.filter(flag => flag.startsWith("panic=")).join() !== "panic=unwind") throw new Error("unexpected product panic flags");
  const encoded = flags.map(flag => flag === "panic=unwind" ? `panic=${panic}` : flag).join("\x1f");
  const temporary = await mkdtemp(path.join(tempRoot, "stock-wasm-sysroot-"));
  try {
    const sysroot = path.join(temporary, "sysroot");
    const rustc = await resolveRustc();
    await prepare(rustc, sysroot);
    const wrapper = path.join(temporary, host === "win32" || host === "windows" ? "rustc-wrapper.exe" : "rustc-wrapper");
    await compile(rustc, [path.join(import.meta.dirname, "wasm-panic/rustc-wrapper.rs"), "-o", wrapper]);
    const buildEnv = { ...command.env, LIBOS_WASM_PANIC: panic };
    if (buildEnv.WASM_PACK_NO_OPT === undefined && environment.WASM_PACK_NO_OPT !== undefined) buildEnv.WASM_PACK_NO_OPT = environment.WASM_PACK_NO_OPT;
    return await run({ ...command, env: { ...buildEnv, CARGO_ENCODED_RUSTFLAGS: encoded, RUSTC_WRAPPER: wrapper, WASM_PANIC_SYSROOT: sysroot } });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
