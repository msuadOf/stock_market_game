import assert from "node:assert/strict";
import { test } from "node:test";
import { main, combineGateResults, INNER_EXECUTION_MS, LOCKED_WASM_BINDGEN, LOCKED_TOOLCHAIN, LOCKED_WASM_PACK, parseWasmBindgenPin } from "./verify-wasm-thread-combo.mjs";
import { FRONTEND_DIST_GATE_RED, FRONTEND_DIST_REUSE_MISS } from "./frontend-build-identity.mjs";

// R3-2 组合验证入口·纯逻辑合同（重执行面由入口本体在长验收预算内承载）。

test("锁定矩阵常量与设计 §6.3 R3-1 一致", () => {
  assert.equal(LOCKED_TOOLCHAIN, "nightly-2026-09-05");
  assert.equal(LOCKED_WASM_PACK, "wasm-pack 0.13.1");
  assert.equal(LOCKED_WASM_BINDGEN, "0.2.122");
});

test("wasm-bindgen 锁版解析接受精确锁定并拒绝浮动/未锁形态", () => {
  assert.equal(parseWasmBindgenPin('wasm-bindgen = "=0.2.93"\n'), "0.2.93");
  // 浮动版本（^0.2 / "0.2"）与未声明都不满足锁定矩阵——返回 null/异值由门 1 判红。
  assert.equal(parseWasmBindgenPin('wasm-bindgen = "0.2"\n'), null);
  assert.equal(parseWasmBindgenPin('wasm-bindgen = "^0.2.93"\n'), null);
  assert.equal(parseWasmBindgenPin("serde = \"1\"\n"), null);
});

test("组合结果聚合：未登记红门使整体失败，登记红/跳过显式呈现", () => {
  const summary = combineGateResults([
    { gate: "lock-matrix", status: "green", detail: "" },
    { gate: "shared-memory-gate", status: "red", detail: "threads-xform 阻断（已登记）" },
    { gate: "browser-combo", status: "skipped", detail: "阶段 2" },
  ]);
  assert.equal(summary.green, false);
  assert.deepEqual(summary.red, ["shared-memory-gate"]);
  assert.deepEqual(summary.skipped, ["browser-combo"]);
  const allGreen = combineGateResults([{ gate: "lock-matrix", status: "green", detail: "" }]);
  assert.equal(allGreen.green, true);
});


test("组合长入口由进程外共享300000ms supervisor驱动且显式jobs", async () => {
  const calls = [];
  await main(["--jobs", "16"], { run: async (options) => { calls.push(options); }, env: {}, nodeExecutable: "/node" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].timeoutMs, 300000);
  assert.equal(calls[0].cleanupReserveMs, 1000);
  assert.equal(calls[0].timeoutMs - calls[0].cleanupReserveMs, 299000);
  assert.equal(calls[0].command, "/node");
  assert.ok(calls[0].args.includes("--internal-worker"));
  assert.deepEqual(calls[0].args.slice(-2), ["--jobs", "16"]);
  assert.equal(calls[0].env.STOCK_GAME_WASM_COMBO_INTERNAL_WORKER, "1");
  await assert.rejects(main(["--internal-worker"], { env: {} }), /supervisor/);
});

test("browser 内层 supervisor 提前结束，为外层清理保留窗口", async () => {
  const calls = [];
  await main(["--browser"], {
    env: {}, nodeExecutable: "/node", acquire: async () => async () => {}, allocate: async () => "/tmp/combo-budget",
    cleanup: async () => {}, run: async (options) => { calls.push(options); },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].timeoutMs, 299000);
  assert.equal(calls[0].cleanupReserveMs, 1000);
  assert.equal(calls[0].timeoutMs - calls[0].cleanupReserveMs, 298000);
  assert.equal(INNER_EXECUTION_MS, 298000);
  assert.equal(calls[0].timeoutMs + calls[0].cleanupReserveMs, 300000);
});

test("browser 子命令 remaining 不超过内层有效执行预算并随时间收紧", async () => {
  const { runBrowserCombo } = await import("./verify-wasm-thread-combo.mjs");
  const calls = [];
  const runBrowserAt = async (now) => {
    calls.length = 0;
    await runBrowserCombo({ jobs: 8, startedAt: 1000, now: () => now, run: async (options) => calls.push(options), root: "/repo",
      prepare: async () => ({ env: {}, cleanup: async () => {} }), verifyShared: async () => [],
      verifyReusable: async () => ({ source: "receipt", wasmSha256: "a".repeat(64), glueSha256: "b".repeat(64), distSha256: "c".repeat(64) }) });
  };
  await runBrowserAt(2000);
  assert.ok(calls.every((call) => call.timeoutMs === 298000));
  await runBrowserAt(62000);
  assert.ok(calls.every((call) => call.timeoutMs === 238000));
  assert.ok(calls.every((call) => call.timeoutMs <= 298000));
});

test("verification-harness 使用 PAL sysroot，不能回退到普通 pinned sysroot", { timeout: 10000 }, async () => {
  const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { prepareBrowserFailureFixture } = await import("./verify-wasm-thread-combo.mjs");
  assert.equal(typeof prepareBrowserFailureFixture, "function");
  const root = await mkdtemp(path.join(tmpdir(), "combo-pal-sysroot-test-"));
  const directory = path.join(root, "workspace");
  const optimizer = path.join(root, "target/binaryen-132-linux-x64");
  await mkdir(directory);
  await mkdir(optimizer, { recursive: true });
  await writeFile(path.join(optimizer, "wasm-opt"), "test optimizer\n");
  const calls = [];
  try {
    const fixture = await prepareBrowserFailureFixture(root, directory, async (rustc, destination) => {
      calls.push({ rustc, destination });
    }, async () => optimizer);
    assert.equal(calls.length, 1);
    assert.match(calls[0].rustc, /rustc$/);
    assert.equal(calls[0].destination, path.join(directory, "sysroot"));
    assert.equal(fixture.env.WASM_PANIC_SYSROOT, path.join(directory, "sysroot"));
    assert.equal(fixture.env.WASM_PACK_NO_OPT, "1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("browser combo fixture 固定 Binaryen 132，PATH 前置且不丢失原路径", { timeout: 10000 }, async () => {
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { prepareBrowserFailureFixture } = await import("./verify-wasm-thread-combo.mjs");
  const root = await mkdtemp(path.join(tmpdir(), "combo-binaryen-test-"));
  const directory = path.join(root, "workspace");
  const optimizer = path.join(root, "target/binaryen-132-linux-x64");
  await mkdir(directory);
  await mkdir(optimizer, { recursive: true });
  await writeFile(path.join(optimizer, "wasm-opt"), "locked Binaryen 132 fixture\n");
  const optimizerCalls = [];
  const output = [];
  const originalWrite = process.stdout.write;
  const originalPath = process.env.PATH;
  try {
    process.stdout.write = (chunk) => { output.push(String(chunk)); return true; };
    const fixture = await prepareBrowserFailureFixture(root, directory, async () => {}, async (receivedRoot) => {
      optimizerCalls.push(receivedRoot);
      return optimizer;
    });
    assert.deepEqual(optimizerCalls, [root]);
    assert.equal(fixture.env.PATH, `${optimizer}${path.delimiter}${originalPath}`);
    const sha256 = createHash("sha256").update(await readFile(path.join(optimizer, "wasm-opt"))).digest("hex");
    assert.deepEqual(fixture.optimizer, { directory: optimizer, executable: path.join(optimizer, "wasm-opt"), version: 132, sha256 });
    assert.match(output.join(""), /\[combo\/optimizer\]/);
    assert.ok(output.join("").includes(optimizer));
    assert.ok(output.join("").includes(sha256));
  } finally {
    process.stdout.write = originalWrite;
    await rm(root, { recursive: true, force: true });
  }
});

test("browser combo 隔离 WASM_PACK_NO_OPT，仅 verification-harness 使用 no-opt", { timeout: 10000 }, async () => {
  const { runBrowserCombo } = await import("./verify-wasm-thread-combo.mjs");
  const calls = [];
  const originalNoOpt = process.env.WASM_PACK_NO_OPT;
  process.env.WASM_PACK_NO_OPT = "ambient";
  try {
    await runBrowserCombo({ jobs: 8, startedAt: 1000, now: () => 2000, run: async (options) => calls.push(options), root: "/repo",
      prepare: async () => ({ env: { WASM_PACK_NO_OPT: "1" }, cleanup: async () => {} }), verifyShared: async () => [],
      verifyReusable: async () => ({ source: "receipt", wasmSha256: "a".repeat(64), glueSha256: "b".repeat(64), distSha256: "c".repeat(64) }) });
  } finally {
    if (originalNoOpt === undefined) delete process.env.WASM_PACK_NO_OPT;
    else process.env.WASM_PACK_NO_OPT = originalNoOpt;
  }
  const batch = calls.find(({ args }) => args[0].endsWith("batch.sh"));
  const fullHost = calls.find(({ args }) => args[0].endsWith("full-host.mjs"));
  assert.equal(batch.env.WASM_PACK_NO_OPT, "1");
  assert.equal(fullHost.env.WASM_PACK_NO_OPT, "1");
  assert.ok(calls.filter(({ args }) => !args[0].endsWith("batch.sh") && !args[0].endsWith("full-host.mjs"))
    .every(({ env }) => env.WASM_PACK_NO_OPT === "ambient"));
});

test("浏览器组合入口按同一预算构建产品并执行真实 host 与故障注入", async () => {
  const { runBrowserCombo } = await import("./verify-wasm-thread-combo.mjs");
  const calls = [];
  await runBrowserCombo({ jobs: 8, startedAt: 1000, now: () => 2000, run: async (options) => calls.push(options), root: "/repo", prepare: async () => ({ env: {}, cleanup: async () => {} }), verifyShared: async (directory) => assert.equal(directory, "/repo/apps/web/wasm-pkg"),
    verifyReusable: async () => { throw Object.assign(new Error("dist hash drift"), { code: FRONTEND_DIST_REUSE_MISS }); }, verifyPostBuild: async () => ({}) });
  assert.equal(calls.length, 5);
  const productSubsequence = calls.map(({ args }) => args[0]).filter((filename) => !filename.endsWith("batch.sh"));
  assert.deepEqual(productSubsequence.map((filename) => filename.split("/").at(-1)), [
    "frontend-build.mjs", "browser-combo-dist.mjs", "browser-runtime.mjs", "full-host.mjs",
  ]);
  assert.equal(calls.filter(({ args }) => args[0].endsWith("batch.sh")).length, 1);
  const build = calls.find(({ args }) => args[0].endsWith("frontend-build.mjs"));
  const dist = calls.find(({ args }) => args[0].endsWith("browser-combo-dist.mjs"));
  assert.ok(calls.every((call) => call.timeoutMs === 298000));
  assert.ok(calls.every((call) => call.cleanupReserveMs === 1000));
  assert.ok(calls.every((call) => call.timeoutMs - call.cleanupReserveMs === 297000));
  assert.equal(build.env.CARGO_BUILD_JOBS, "8");
  assert.equal(dist.env.CARGO_BUILD_JOBS, "8");
});

test("receipt jobs=8、combo jobs=32 时复用校验不接收 combo jobs", { timeout: 10000 }, async () => {
  const { runBrowserCombo } = await import("./verify-wasm-thread-combo.mjs");
  const calls = [];
  let reuseOptions;
  await runBrowserCombo({ jobs: 32, startedAt: 1000, now: () => 2000, run: async (options) => calls.push(options), root: "/repo",
    prepare: async () => ({ env: {}, cleanup: async () => {} }), verifyShared: async () => [],
    verifyReusable: async (options) => {
      reuseOptions = options;
      return { source: "receipt", wasmSha256: "a".repeat(64), glueSha256: "b".repeat(64), distSha256: "c".repeat(64) };
    } });
  assert.equal(Object.hasOwn(reuseOptions, "jobs"), false);
  assert.deepEqual(calls.map(({ args }) => args[0].split("/").at(-1)), [
    "batch.sh", "browser-combo-dist.mjs", "browser-runtime.mjs", "full-host.mjs",
  ]);
});

test("browser combo 门禁红直接失败且 frontend-build 调用数为 0", { timeout: 10000 }, async () => {
  const { runBrowserCombo } = await import("./verify-wasm-thread-combo.mjs");
  const calls = [];
  let postBuildCalls = 0;
  await assert.rejects(runBrowserCombo({ jobs: 8, startedAt: 1000, now: () => 2000, run: async (options) => calls.push(options), root: "/repo",
    prepare: async () => ({ env: {}, cleanup: async () => {} }), verifyShared: async () => [],
    verifyReusable: async () => { throw Object.assign(new Error("release gate red"), { code: FRONTEND_DIST_GATE_RED }); },
    verifyPostBuild: async () => { postBuildCalls += 1; } }), /FRONTEND_DIST_GATE_RED.*release gate red/);
  assert.equal(postBuildCalls, 0);
  assert.equal(calls.filter(({ args }) => args[0].endsWith("frontend-build.mjs")).length, 0);
  assert.equal(calls.filter(({ args }) => args[0].endsWith("batch.sh")).length, 1);
});

test("组合 supervisor 在子进程失败后清理本批目录，重跑使用新目录", async () => {
  const cleaned = [];
  const paths = ["/tmp/combo-a", "/tmp/combo-b"];
  const seen = [];
  const dependencies = {
    env: {}, nodeExecutable: "/node", acquire: async () => async () => {},
    allocate: async () => paths.shift(),
    cleanup: async (directory) => cleaned.push(directory),
    run: async (options) => { seen.push(options); throw new Error("deadline"); },
  };
  await assert.rejects(main(["--browser"], dependencies), /deadline/);
  await assert.rejects(main(["--browser"], dependencies), /deadline/);
  assert.deepEqual(cleaned, ["/tmp/combo-a", "/tmp/combo-b"]);
  assert.deepEqual(seen.map(({ env }) => env.STOCK_GAME_WASM_COMBO_DIR), cleaned);
  assert.ok(seen.every(({ timeoutMs }) => timeoutMs === 299000));
  assert.ok(seen.every(({ cleanupReserveMs }) => cleanupReserveMs === 1000));
});

test("真实进程超时后删除工作目录，随后可再次运行", { timeout: 10000 }, async () => {
  const { mkdtemp, access, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { runBoundedCommand } = await import("./run-with-deadline.mjs");
  const directories = [];
  const evidence = await mkdtemp(path.join(tmpdir(), "combo-tree-test-"));
  let sequence = 0;
  const options = {
    env: process.env, acquire: async () => async () => {},
    allocate: async () => { const directory = await mkdtemp(path.join(tmpdir(), "combo-timeout-test-")); directories.push(directory); return directory; },
    run: (spec) => {
      const filename = path.join(evidence, String(sequence++));
      const source = "const {spawn}=require('node:child_process');const {writeFileSync}=require('node:fs');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);writeFileSync(process.argv[1],String(child.pid));setInterval(()=>{},1000)";
      return runBoundedCommand({ ...spec, command: process.execPath, args: ["-e", source, filename], timeoutMs: 500, cleanupReserveMs: 100 });
    },
  };
  await assert.rejects(main(["--browser"], options), /timed out|deadline/i);
  await assert.rejects(main(["--browser"], options), /timed out|deadline/i);
  for (const directory of directories) await assert.rejects(access(directory), { code: "ENOENT" });
  try {
    for (let index = 0; index < sequence; index++) {
      const pid = Number(await readFile(path.join(evidence, String(index)), "utf8"));
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    }
  } finally { await rm(evidence, { recursive: true, force: true }); }
});
