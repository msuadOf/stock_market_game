import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import * as perf from "./libos-collect-performance.mjs";
import { compareLibosEndToEndPerformance } from "./libos-end-to-end-performance.mjs";
import { validateLibosReceipt } from "./libos-paired-performance.mjs";
import {
  checkSourceRoot, normalizeToolchain, parseArgs, planPairs, runCli, validateCpuSet,
} from "./libos-collect-end-to-end.mjs";
import { browserArgs, nativeArgs, TARGET_FEATURES, TOOLCHAIN, validateBuildArguments } from "./libos-build-end-to-end.mjs";

// 测试只使用注入的假运行器与假依赖，不启动浏览器、不运行 cargo、不读取真实 CPU 亲和集。
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const WARMUP = 8;
const WINDOW = Object.freeze({
  ticksPerDay: 60, warmupTicks: 8, bridgeTicks: 52, measurementStartTick: 60,
  measuredTicks: 240, measuredTradingDays: 4, measurementEndTick: 300,
});
const MEASURED = 240;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const SOURCE_SHA = "1".repeat(40);
const TREE_A = "b".repeat(64);
const TREE_B = "d".repeat(64);
const LOCK = "c".repeat(64);
const WASM_SHA = sha256("wasm-bytes");
const GLUE_SHA = sha256("glue-bytes");
const FIXTURE_SHA = sha256("fixture-bytes");
const AFFINITY_4 = "Name:\tnode\nCpus_allowed_list:\t0-3\n";
const affinity = (list) => `Name:\tnode\nCpus_allowed_list:\t${list}\n`;
const TOOLCHAIN_RAW = {
  native: "rustc 1.98.0-nightly (9f8e7d6c5 2026-09-04)\nbinary: rustc\ncommit-hash: 9f8e7d6c5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d\ncommit-date: 2026-09-04\nhost: x86_64-unknown-linux-gnu\nrelease: 1.98.0-nightly\nLLVM version: 21.1.1\n",
  browser: "rustc 1.98.0-nightly (9f8e7d6c5 2026-09-04)\nbinary: rustc\ncommit-hash: 9f8e7d6c5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d\ncommit-date: 2026-09-04\nhost: x86_64-unknown-linux-gnu\nrelease: 1.98.0-nightly\nLLVM version: 21.1.1\n",
};
const TOOLCHAIN_NORMALIZED = {
  native: "rustc 1.98.0-nightly (9f8e7d6c5 2026-09-04);commit-hash: 9f8e7d6c5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d;host: x86_64-unknown-linux-gnu",
  browser: "rustc 1.98.0-nightly (9f8e7d6c5 2026-09-04);commit-hash: 9f8e7d6c5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d;host: x86_64-unknown-linux-gnu",
};
const NATIVE_FEATURES = ["host-parity"];
const BROWSER_FEATURES = [];
// Browser 明细故意不等于 cpuNs 的分项合计，确保采集与下游只透传原始值、不重算 cpuNs。
const BROWSER_CPU_BY_PROCESS = Object.freeze([
  Object.freeze({ id: 12, type: "browser", deltaNs: 7_000_000 }),
  Object.freeze({ id: 34, type: "renderer", deltaNs: 13_000_000 }),
]);

// 假 witness 必须通过真实 measuredAuthority：300 个 tick、四个测量日结，测量窗内有玩家/NPC 受理和双 Desk 玩家成交。
function witnessFor(elapsedNs) {
  const trace = [];
  let seq = 0;
  for (let tick = 1; tick <= WINDOW.measurementEndTick; tick++) {
    const from = seq;
    const facts = [
      { event: { OrderAccepted: { account: "0" } } },
      { event: { OrderAccepted: { account: "7" } } },
      { event: { Trade: { code: "Shanghai", maker: "0", taker: "7" } } },
      { event: { Trade: { code: "Shenzhen", maker: "8", taker: "0" } } },
      { event: { Trade: { code: "Shenzhen", maker: "8", taker: "9" } } },
    ];
    seq += facts.length;
    trace.push({ kind: "tick", tick, from, to: seq, facts });
    if ([60, 120, 180, 240, 300].includes(tick)) {
      const civilDate = tick === 60 ? "2030-01-05" : `2030-01-${String(tick / 60 + 6).padStart(2, "0")}`;
      trace.push({ kind: "civil", tick, from: seq, to: seq, civilDate, facts: [] });
    }
  }
  return {
    trace,
    inputs: [],
    checkpoint: { ingress_receipt_cursors: { next_account_ordinal: 1, next_stock_ordinal: 1 } },
    measuredCheckpoint: { ingress_receipt_cursors: { next_account_ordinal: 2, next_stock_ordinal: 2 } },
    desks: 2,
    groups: 1,
    metrics: {
      elapsedNs, cpuNs: 100_000_000, memoryPeak: 16_777_216, startupNs: 30_000_000,
      shutdownNs: 20_000_000, tickNs: Array(MEASURED).fill(100_000),
    },
  };
}

function fakeRunner({ elapsedNs = { native: 80_000_000, browser: 80_000_000 }, fail = () => false } = {}) {
  const calls = [];
  const runExperiment = async (options) => {
    calls.push(options);
    if (fail(options, calls.length)) throw new Error("注入的运行失败");
    const artifact = options.mode === "native"
      ? { nativeSha256: sha256(await readFile(options.serverBin, "utf8")) }
      : { wasmSha256: WASM_SHA, glueSha256: GLUE_SHA };
    const witness = witnessFor(elapsedNs[options.mode]);
    // Native 旧探针不提供进程明细；不伪造明细，也不把 undefined 改写成空数组。
    witness.metrics.cpuByProcess = options.mode === "browser"
      ? structuredClone(BROWSER_CPU_BY_PROCESS) : undefined;
    return {
      artifact,
      fixtureSha256: FIXTURE_SHA,
      contract: options.contract,
      fixedAcceptedFacts: { state: "unsupported" },
      witness,
      hostVersion: options.mode === "native" ? "node-test" : "chromium-test",
    };
  };
  return { runExperiment, calls };
}

function fakeIdentity(trees = [TREE_A]) {
  let index = 0;
  return async () => {
    const tree = trees[Math.min(index, trees.length - 1)];
    index++;
    return { sourceSha: SOURCE_SHA, sourceTreeSha256: tree, lockSha256: LOCK, clean: false };
  };
}

function harness(runner = fakeRunner(), overrides = {}) {
  const out = [];
  const err = [];
  const deps = {
    readAffinity: async () => AFFINITY_4,
    readBootId: async () => "boot-test-1\n",
    identity: fakeIdentity(),
    readToolchain: async (_root, target) => TOOLCHAIN_RAW[target],
    readBuilds: async () => ({
      toolchain: { native: TOOLCHAIN_RAW.native, browser: TOOLCHAIN_RAW.browser },
      native: { args: ["+nightly-2026-09-05", "build", "--locked", "--release", "--features", "host-parity"], toolchain: TOOLCHAIN },
      browser: { args: ["build", "apps/web-wasm", "--target", "web", "--release", "--locked"], toolchain: TOOLCHAIN,
        wasmSha256: WASM_SHA, glueSha256: GLUE_SHA },
    }),
    readLoad: async () => ({ at: "2026-12-04T00:00:00.000Z", load: "1.00 2.00 3.00 4/5 6" }),
    runExperiment: runner.runExperiment,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    ...overrides,
  };
  return { deps, out, err };
}

async function makeCtx(t, serverContent = "fake-server-binary") {
  await mkdir(path.join(repoRoot, ".tmp"), { recursive: true });
  const dir = await mkdtemp(path.join(repoRoot, ".tmp", "libos-collect-e2e-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = path.join(dir, "server-bin");
  const chromium = path.join(dir, "chromium-bin");
  await writeFile(server, serverContent);
  await writeFile(chromium, "fake-chromium-bin");
  return { sourceRoot: path.join(dir, "source"), server, chromium, output: path.join(dir, "out") };
}

const argvOf = (c) => ["--source-root", c.sourceRoot, "--native-server", c.server,
  "--browser-executable", c.chromium, "--output", c.output];

async function assertNoReceipts(output) {
  for (const name of ["native.json", "browser.json"]) {
    await assert.rejects(() => stat(path.join(output, name)), { code: "ENOENT" });
  }
}

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

test("T0 构建计划锁定 nightly、release、locked 与目标 features", { timeout: 10_000 }, () => {
  assert.equal(TOOLCHAIN, "nightly-2026-09-05");
  assert.deepEqual(TARGET_FEATURES, { native: ["host-parity"], browser: [] });
  assert.deepEqual(nativeArgs(8), ["+nightly-2026-09-05", "build", "--locked", "--release", "-p", "server",
    "--bin", "server", "--features", "host-parity", "--jobs", "8"]);
  assert.deepEqual(browserArgs("/repo", 8), ["build", "--mode", "no-install", "apps/web-wasm", "--target", "web", "--release",
    "--out-dir", "/repo/apps/web-wasm/wasm-pack-output/libos-perf/wasm/pkg", "--locked"]);
  assert.doesNotThrow(() => validateBuildArguments("/repo", { args: nativeArgs(8) }, { args: browserArgs("/repo", 8) }));
  assert.throws(() => validateBuildArguments("/repo", { args: [...nativeArgs(8).slice(0, -1), "bad"] },
    { args: browserArgs("/repo", 8) }), /jobs/);
});

test("T1 planPairs 返回三对交错顺序且 pairId 唯一", { timeout: 10_000 }, () => {
  assert.deepEqual(planPairs(), [
    { pairId: "pair-1", order: ["native", "browser"] },
    { pairId: "pair-2", order: ["browser", "native"] },
    { pairId: "pair-3", order: ["native", "browser"] },
  ]);
});

test("T2 CPU 校验要求恰好 4 个升序且无重复的逻辑 CPU", { timeout: 10_000 }, () => {
  const four = Array.from({ length: 4 }, (_, i) => i);
  assert.deepEqual(validateCpuSet(affinity("0-3")).cpuSet, four);
  assert.deepEqual(validateCpuSet(affinity("0-1,2-3")).cpuSet, four);
  for (const list of ["0-2", "0-4"]) assert.throws(() => validateCpuSet(affinity(list)), /4/u);
  for (const list of ["3,2", "2-3,3-4", "0-2,2"]) assert.throws(() => validateCpuSet(affinity(list)), /CPU/u);
  assert.throws(() => validateCpuSet("Name:\tnode\n"), /CPU/u);
});

test("T3 参数校验：相对路径、未知、重复、缺失参数均拒绝", { timeout: 10_000 }, () => {
  const base = ["--source-root", "/a", "--native-server", "/b", "--browser-executable", "/c", "--output", "/d"];
  assert.deepEqual(parseArgs(base), { sourceRoot: "/a", nativeServer: "/b", browserExecutable: "/c", output: "/d" });
  assert.throws(() => parseArgs(base.map((value, i) => (i === 7 ? "out" : value))), /绝对路径/u);
  assert.throws(() => parseArgs([...base, "--pairs", "5"]), /未知参数/u);
  assert.throws(() => parseArgs([...base, "--output", "/e"]), /重复/u);
  assert.throws(() => parseArgs(base.slice(0, 6)), /缺少必需参数/u);
  assert.throws(() => parseArgs(base.slice(0, 7)), /缺少参数值/u);
});

test("T3b 源码根必须是 git 仓库根；输出目录已存在则拒绝且不启动任何运行", { timeout: 10_000 }, async (t) => {
  const c = await makeCtx(t);
  await mkdir(c.sourceRoot);
  await assert.rejects(() => checkSourceRoot(c.sourceRoot), /仓库根目录/u);
  await mkdir(c.output);
  const runner = fakeRunner();
  const { deps, err } = harness(runner);
  assert.equal(await runCli(argvOf(c), deps), 2);
  assert.match(err.join(""), /已存在/u);
  assert.equal(runner.calls.length, 0);
});

test("T4 假运行器注入下完整走 3 对并写出两份通过校验的收据", { timeout: 10_000 }, async (t) => {
  const c = await makeCtx(t);
  const runner = fakeRunner();
  assert.equal(await runCli(argvOf(c), harness(runner).deps), 0);
  assert.deepEqual(runner.calls.map((call) => call.mode),
    ["native", "browser", "browser", "native", "native", "browser"]);
  for (const call of runner.calls) {
    assert.equal(call.warmupTicks, undefined);
    assert.deepEqual(call.window, WINDOW);
    assert.equal(call.window.warmupTicks, WARMUP);
    assert.equal(call.ticksPerDay, undefined);
    assert.equal(call.expectedGroups, 1);
    assert.equal(call.contract, "free-restart");
    assert.equal(call.sourceRoot, c.sourceRoot);
  }
  assert.equal(runner.calls[0].serverBin, c.server);
  assert.equal(runner.calls[1].browserExecutable, c.chromium);
  const native = await readJson(path.join(c.output, "native.json"));
  const browser = await readJson(path.join(c.output, "browser.json"));
  validateLibosReceipt(native, "native");
  validateLibosReceipt(browser, "browser");
  assert.equal(native.context.target, "native");
  assert.equal(browser.context.target, "browser");
  assert.equal(native.context.warmupTicks, WARMUP);
  assert.equal(native.context.measuredTicks, MEASURED);
  assert.equal(browser.context.warmupTicks, WARMUP);
  assert.equal(browser.context.measuredTicks, MEASURED);
  assert.equal(native.samples.length, 3);
  assert.deepEqual(native.samples.map((s) => s.pairId), ["pair-1", "pair-2", "pair-3"]);
  for (const sample of native.samples) {
    assert.equal(sample.cpuByProcess, undefined, "Native 无明细时必须保持 undefined，不伪造进程数据");
  }
  for (const sample of browser.samples) {
    assert.deepEqual(sample.cpuByProcess, BROWSER_CPU_BY_PROCESS, "Browser 必须保留完整原始进程明细");
  }
  for (const sample of [...native.samples, ...browser.samples]) {
    assert.deepEqual(Object.keys(sample).sort(), ["authority",
      ...(Object.hasOwn(sample, "cpuByProcess") ? ["cpuByProcess"] : []), "cpuNs", "elapsedNs", "measurementId",
      "memoryPeak", "pairId", "shutdownNs", "startupNs", "tickNs"]);
    assert.equal(sample.tickNs.length, MEASURED);
    assert.equal(sample.authority.firstCommittedTick, 61);
    assert.equal(sample.authority.lastCommittedTick, 300);
    assert.equal(sample.authority.lastCommittedSeq, 1500);
  }
  assert.equal(native.artifactSha256, sha256(await readFile(c.server, "utf8")));
  assert.equal(browser.artifactSha256, sha256(JSON.stringify({ glue: GLUE_SHA, wasm: WASM_SHA })));
  assert.notEqual(native.artifactSha256, browser.artifactSha256);
  for (const pairId of ["pair-1", "pair-2", "pair-3"]) {
    for (const side of ["native", "browser"]) {
      const evidence = await readJson(path.join(c.output, `${side}-${pairId}-evidence.json`));
      assert.equal(evidence.parameters.warmupTicks, WARMUP);
      assert.equal(evidence.parameters.measuredTicks, MEASURED);
      assert.equal(evidence.parameters.bridgeTicks, 52);
      assert.equal(evidence.parameters.measuredTradingDays, 4);
      assert.equal(evidence.parameters.measurementStartTick, 60);
      assert.equal(evidence.parameters.measurementEndTick, 300);
      assert.equal(evidence.sample.tickNs.length, MEASURED);
      assert.deepEqual(evidence.sample.cpuByProcess, side === "browser" ? BROWSER_CPU_BY_PROCESS : undefined);
      assert.equal(evidence.sample.cpuNs, 100_000_000, "进程明细不得覆盖原始 cpuNs");
    }
  }
  const parameters = await readJson(path.join(c.output, "parameters.json"));
  assert.equal(parameters.concurrency.warmupTicks, WARMUP);
  assert.equal(parameters.concurrency.measuredTicks, MEASURED);
  assert.equal(parameters.concurrency.bridgeTicks, 52);
  assert.equal(parameters.concurrency.measuredTradingDays, 4);
  assert.equal(parameters.concurrency.measurementStartTick, 60);
  assert.equal(parameters.concurrency.measurementEndTick, 300);
});

test("T5 同一假数据经判定器通过；浏览器耗时放大 1.5 倍则吞吐门失败", { timeout: 10_000 }, async (t) => {
  const budget = await readJson(path.join(here, "libos-end-to-end-budget-v2.json"));
  const collectWith = async (browserElapsedNs) => {
    const c = await makeCtx(t);
    const runner = fakeRunner({ elapsedNs: { native: 80_000_000, browser: browserElapsedNs } });
    assert.equal(await runCli(argvOf(c), harness(runner).deps), 0);
    const native = await readJson(path.join(c.output, "native.json"));
    const browser = await readJson(path.join(c.output, "browser.json"));
    return { native, browser };
  };
  const same = await collectWith(80_000_000);
  const passing = compareLibosEndToEndPerformance(same.native, same.browser, budget);
  assert.equal(passing.pass, true);
  assert.deepEqual(passing.failures, []);
  for (const pair of passing.pairs) {
    assert.equal(pair.native.cpuByProcess, undefined);
    assert.deepEqual(pair.browser.cpuByProcess, BROWSER_CPU_BY_PROCESS, "comparison 必须原样透传 Browser 明细");
    assert.equal(pair.native.cpuNs, 100_000_000);
    assert.equal(pair.browser.cpuNs, 100_000_000, "comparison 不得用进程明细重算 cpuNs");
  }
  const slow = await collectWith(120_000_000);
  const failing = compareLibosEndToEndPerformance(slow.native, slow.browser, budget);
  assert.equal(failing.pass, false);
  assert.ok(failing.failures.some(({ gate }) => gate === "throughputLossPct"));
});

test("T6 两端使用同一锁定工具链，features 按目标真实构建记录", { timeout: 10_000 }, async (t) => {
  const c = await makeCtx(t);
  const { deps, err } = harness();
  assert.equal(await runCli(argvOf(c), deps), 0);
  assert.deepEqual(err, []);
  const native = await readJson(path.join(c.output, "native.json"));
  const browser = await readJson(path.join(c.output, "browser.json"));
  assert.deepEqual(native.context.features, TARGET_FEATURES.native);
  assert.deepEqual(browser.context.features, TARGET_FEATURES.browser);
  assert.equal(native.context.toolchain, TOOLCHAIN_NORMALIZED.native);
  assert.equal(browser.context.toolchain, TOOLCHAIN_NORMALIZED.browser);
});

test("T6b 工具链不一致时在启动产品前拒绝", { timeout: 10_000 }, async (t) => {
  const c = await makeCtx(t);
  const runner = fakeRunner();
  const { deps, err } = harness(runner, {
    readToolchain: async (_root, target) => target === "native" ? TOOLCHAIN_RAW.native : TOOLCHAIN_RAW.native.replace("9f8e7d6c5", "000000000"),
  });
  assert.equal(await runCli(argvOf(c), deps), 2);
  assert.match(err.join(""), /工具链不一致/);
  assert.deepEqual(runner.calls, []);
  await assertNoReceipts(c.output);
});

test("T7 两侧 artifactSha256 相同则拒绝写收据", { timeout: 10_000 }, async (t) => {
  // 把 Native 制品内容设为 Browser 复合摘要的原文，使两侧摘要相同，专门触发制品摘要守卫。
  const c = await makeCtx(t, JSON.stringify({ glue: GLUE_SHA, wasm: WASM_SHA }));
  const { deps, err } = harness();
  assert.equal(await runCli(argvOf(c), deps), 2);
  assert.match(err.join(""), /制品摘要/u);
  await assertNoReceipts(c.output);
});

test("T8 测量中源码树摘要变化则拒绝写收据", { timeout: 10_000 }, async (t) => {
  const c = await makeCtx(t);
  const { deps, err } = harness(fakeRunner(), { identity: fakeIdentity([TREE_A, TREE_B]) });
  assert.equal(await runCli(argvOf(c), deps), 2);
  assert.match(err.join(""), /测量中源码树变化/u);
  await assertNoReceipts(c.output);
});

test("T9 某次运行失败：停止后续运行、退出码 2、保留已写 evidence、不写收据", { timeout: 10_000 }, async (t) => {
  const c = await makeCtx(t);
  const runner = fakeRunner({ fail: (options, n) => options.mode === "browser" && n === 2 });
  const { deps, err } = harness(runner);
  assert.equal(await runCli(argvOf(c), deps), 2);
  const message = err.join("");
  assert.match(message, /browser/u);
  assert.match(message, /pair-1/u);
  assert.match(message, /注入的运行失败/u);
  assert.equal(runner.calls.length, 2);
  const evidence = await readJson(path.join(c.output, "native-pair-1-evidence.json"));
  assert.ok(evidence.sample && evidence.facts && evidence.receiptWitness && evidence.parameters);
  await assertNoReceipts(c.output);
});

test("T10 采集器复用的 identity、sha、exactJson 已导出且可调用", { timeout: 10_000 }, () => {
  assert.equal(typeof perf.identity, "function");
  assert.equal(typeof perf.sha, "function");
  assert.equal(typeof perf.exactJson, "function");
  assert.equal(perf.sha("x"), sha256("x"));
});

test("T11 两侧同一 toolchain 原文、构建参数与负载记录写入批次收据", { timeout: 10_000 }, async (t) => {
  const c = await makeCtx(t);
  const { deps } = harness();
  assert.equal(await runCli(argvOf(c), deps), 0);
  const parameters = await readJson(path.join(c.output, "parameters.json"));
  assert.equal(parameters.toolchain.native.raw, TOOLCHAIN_RAW.native);
  assert.equal(parameters.toolchain.browser.raw, TOOLCHAIN_RAW.browser);
  assert.equal(parameters.toolchain.native.normalized, TOOLCHAIN_NORMALIZED.native);
  assert.equal(parameters.toolchain.browser.normalized, TOOLCHAIN_NORMALIZED.browser);
  assert.equal(parameters.affinityLine, "Cpus_allowed_list:\t0-3");
  assert.equal(parameters.observations.length, 6);
  assert.ok(parameters.observations.every(({ loadBefore, loadAfter }) =>
    assert.deepEqual(loadBefore, loadAfter) === undefined));
  const native = await readJson(path.join(c.output, "native.json"));
  const browser = await readJson(path.join(c.output, "browser.json"));
  assert.equal(native.context.toolchain, normalizeToolchain(TOOLCHAIN_RAW.native));
  assert.equal(browser.context.toolchain, normalizeToolchain(TOOLCHAIN_RAW.browser));
  assert.equal(native.context.toolchain, browser.context.toolchain);
  assert.deepEqual(native.context.features, NATIVE_FEATURES);
  assert.deepEqual(browser.context.features, BROWSER_FEATURES);
  assert.ok(parameters.buildArgs.native.includes("--release"));
  assert.ok(parameters.buildArgs.browser.includes("--release"));
});

test("T12 validateLibosReceipt 与 runCli 拒绝 tickNs.length !== 240 或 lastCommittedTick === 248", { timeout: 10_000 }, async (t) => {
  const c = await makeCtx(t);
  assert.equal(await runCli(argvOf(c), harness().deps), 0);
  const validNative = await readJson(path.join(c.output, "native.json"));

  const badTickLen = structuredClone(validNative);
  badTickLen.samples[0].tickNs = badTickLen.samples[0].tickNs.slice(0, 239);
  assert.throws(() => validateLibosReceipt(badTickLen, "native"), /测量窗相符/u);

  const badLastTick = structuredClone(validNative);
  badLastTick.samples[0].authority.lastCommittedTick = 248;
  assert.throws(() => validateLibosReceipt(badLastTick, "native"), /测量窗相符/u);

  // runCli 在样本 tickNs.length !== 240 时必须拒绝写收据并返回退出码 2
  const cBadTicks = await makeCtx(t);
  const badTickRunner = {
    async runExperiment(options) {
      const base = await fakeRunner().runExperiment(options);
      base.witness.metrics.tickNs = Array(239).fill(100_000);
      return base;
    },
  };
  const hBadTicks = harness(badTickRunner);
  assert.equal(await runCli(argvOf(cBadTicks), hBadTicks.deps), 2);
  assert.match(hBadTicks.err.join(""), /tickNs|测量窗/u);
  await assertNoReceipts(cBadTicks.output);

  // runCli 在权威 trace 截断至 tick=248（lastCommittedTick !== 300）时必须拒绝写收据并返回退出码 2
  const cBadCommit = await makeCtx(t);
  const badCommitRunner = {
    async runExperiment(options) {
      const base = await fakeRunner().runExperiment(options);
      base.witness.trace = base.witness.trace.filter((entry) => entry.tick <= 248);
      return base;
    },
  };
  const hBadCommit = harness(badCommitRunner);
  assert.equal(await runCli(argvOf(cBadCommit), hBadCommit.deps), 2);
  assert.match(hBadCommit.err.join(""), /测量窗|日结/u);
  await assertNoReceipts(cBadCommit.output);
});
