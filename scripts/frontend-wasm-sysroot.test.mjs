import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { withFrontendWasmSysroot } from "./frontend-wasm-sysroot.mjs";

const options = (tempRoot) => ({
  tempRoot,
  environment: {},
  resolveRustc: async () => "/toolchain/bin/rustc",
  prepare: async (rustc, destination) => {
    assert.equal(rustc, "/toolchain/bin/rustc");
    await mkdir(destination, { recursive: true });
  },
  compile: async (rustc, args) => {
    assert.equal(rustc, "/toolchain/bin/rustc");
    assert.match(args[0], /rustc-wrapper\.rs$/);
  },
  host: "linux",
});

test("受控 sysroot 将解析出的 panic 显式写入实际构建 command.env", { timeout: 10000 }, async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), "frontend-sysroot-panic-"));
  try {
    for (const [environment, commandEnv, expected] of [
      [{}, {}, "unwind"],
      [{ LIBOS_WASM_PANIC: "abort" }, {}, "abort"],
      [{ LIBOS_WASM_PANIC: "abort" }, { LIBOS_WASM_PANIC: "unwind" }, "unwind"],
    ]) {
      const command = { command: "wasm-pack", args: ["build"], env: { ...commandEnv } };
      await withFrontendWasmSysroot(command, async (configured) => {
        assert.equal(configured.env.LIBOS_WASM_PANIC, expected);
        assert.equal(command.env.LIBOS_WASM_PANIC, commandEnv.LIBOS_WASM_PANIC);
      }, { ...options(tempRoot), environment });
    }
    await withFrontendWasmSysroot({ command: "wasm-pack", args: [], env: {} }, async (configured) => {
      assert.equal(configured.env.WASM_PACK_NO_OPT, "1");
    }, { ...options(tempRoot), environment: { WASM_PACK_NO_OPT: "1" } });
    await withFrontendWasmSysroot({ command: "wasm-pack", args: [], env: { WASM_PACK_NO_OPT: "0" } }, async (configured) => {
      assert.equal(configured.env.WASM_PACK_NO_OPT, "0");
    }, { ...options(tempRoot), environment: { WASM_PACK_NO_OPT: "1" } });
    assert.deepEqual(await readdir(tempRoot), []);
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
});

test("受控 sysroot 拒绝非法 panic 且不创建临时目录", { timeout: 10000 }, async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), "frontend-sysroot-invalid-"));
  try {
    await assert.rejects(withFrontendWasmSysroot({ command: "wasm-pack", args: [], env: { LIBOS_WASM_PANIC: "other" } }, async () => assert.fail("不得执行构建"), options(tempRoot)), /LIBOS_WASM_PANIC/);
    assert.deepEqual(await readdir(tempRoot), []);
  } finally { await rm(tempRoot, { recursive: true, force: true }); }
});
