import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function recordWasmPackArgs(noOpt, runnerArgs = []) {
  const root = await mkdtemp(path.join(tmpdir(), "browser-fixture-batch-test-"));
  try {
    const fixture = path.join(root, "agents/wasm-tombstone-followup/browser-fixture");
    const bin = path.join(root, "bin");
    await mkdir(fixture, { recursive: true });
    await mkdir(bin);
    for (const directory of [".cargo", "packages/engine", "packages/libos", "apps/web-wasm", "apps/web/src", "scripts/wasm-panic"]) {
      await mkdir(path.join(root, directory), { recursive: true });
    }
    await writeFile(path.join(root, "Cargo.toml"), "");
    await writeFile(path.join(root, "Cargo.lock"), "");
    await writeFile(path.join(root, "rust-toolchain.toml"), "");
    await writeFile(path.join(fixture, "batch.sh"), await readFile(path.join(repository, "agents/wasm-tombstone-followup/browser-fixture/batch.sh")));
    await writeFile(path.join(bin, "rustc"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await writeFile(path.join(bin, "ps"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await writeFile(path.join(bin, "wasm-pack"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$WASM_PACK_ARGS_LOG"\nprintf "%s\\n" "${WASM_PACK_NO_OPT:-}" > "$WASM_PACK_NO_OPT_LOG"\n', { mode: 0o755 });
    const argsLog = path.join(root, "wasm-pack.args");
    const envLog = path.join(root, "wasm-pack.no-opt");
    const nodeArgsLog = path.join(root, "node.args");
    await writeFile(path.join(bin, "node"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$NODE_ARGS_LOG"\n', { mode: 0o755 });
    const env = {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      TMPDIR: root,
      WASM_PANIC_SYSROOT: path.join(root, "sysroot"),
      CARGO_TARGET_DIR: path.join(root, "target"),
      WASM_PKG: path.join(root, "pkg"),
      CARGO_BUILD_JOBS: "2",
      WASM_PACK_ARGS_LOG: argsLog,
      WASM_PACK_NO_OPT_LOG: envLog,
      NODE_ARGS_LOG: nodeArgsLog,
    };
    delete env.RUSTC_WRAPPER;
    delete env.RUSTC_WORKSPACE_WRAPPER;
    delete env.WASM_PACK_NO_OPT;
    if (noOpt !== undefined) env.WASM_PACK_NO_OPT = noOpt;
    const result = spawnSync("sh", [path.join(fixture, "batch.sh"), ...runnerArgs], { cwd: root, env, encoding: "utf8", timeout: 2000 });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return {
      args: (await readFile(argsLog, "utf8")).trimEnd().split("\n"),
      env: await readFile(envLog, "utf8"),
      nodeArgs: (await readFile(nodeArgsLog, "utf8")).trimEnd().split("\n"),
      output: `${result.stdout}\n${result.stderr}`,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("batch.sh 仅在显式 WASM_PACK_NO_OPT=1 时为 verification-harness 追加 --no-opt", { timeout: 10000 }, async () => {
  const result = await recordWasmPackArgs("1");
  assert.ok(result.args.includes("--no-opt"));
  assert.ok(result.args.indexOf("--no-opt") < result.args.indexOf("--features"), "--no-opt 必须位于 --features 之前，避免 wasm-pack 将其透传给 Cargo");
  assert.equal(result.env, "1\n");
  assert.match(result.output, /no-opt=--no-opt/);
});

test("batch.sh 未设置 WASM_PACK_NO_OPT 时保持默认优化构建", { timeout: 10000 }, async () => {
  const result = await recordWasmPackArgs();
  assert.ok(!result.args.includes("--no-opt"));
  assert.equal(result.env, "\n");
  assert.match(result.output, /no-opt=否/);
  assert.deepEqual(result.nodeArgs, ["agents/wasm-tombstone-followup/browser-fixture/run.mjs"]);
});

test("batch.sh 将唯一 epoch contract 参数透传给 runner", { timeout: 10000 }, async () => {
  const result = await recordWasmPackArgs(undefined, ["--watchdog-epoch-contract"]);
  assert.deepEqual(result.nodeArgs, ["agents/wasm-tombstone-followup/browser-fixture/run.mjs", "--watchdog-epoch-contract"]);
});

test("batch.sh 拒绝未知或重复参数", { timeout: 10000 }, async () => {
  for (const runnerArgs of [["--unknown"], ["--watchdog-epoch-contract", "--watchdog-epoch-contract"]]) {
    await assert.rejects(recordWasmPackArgs(undefined, runnerArgs), /仅接受可选 --watchdog-epoch-contract/);
  }
});
