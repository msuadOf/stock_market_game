import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { compareLibosEndToEndPerformance } from "./libos-end-to-end-performance.mjs";
import { summarizeEndToEnd } from "./libos-summarize-end-to-end.mjs";

const heading = "烟测汇总：跨端性能仅供观察";
const hash = "a".repeat(64);
const batchId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const otherBatchId = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";

// 收据 fixture 桩。数值特意打乱，覆盖最近秩与排序后的三对中位数；两侧 authority 保持深等。
function receipt(target, batch = batchId) {
  const browser = target === "browser";
  const runs = browser ? [[1, 3, 2, 8000, 800], [3, 1, 4, 1000, 200], [2, 5, 6, 16000, 400]]
    : [[3, 4, 3, 2000, 200], [1, 2, 1, 1000, 100], [2, 1, 2, 4000, 300]];
  return {
    schema: "libos-performance-receipt-v1",
    sourceSha: "1".repeat(40),
    sourceTreeSha256: hash,
    lockSha256: hash,
    artifactSha256: (browser ? "b" : "c").repeat(64),
    context: {
      target, platform: "linux-fixture", machineId: "fixture", executionVersion: hash,
      host: browser ? "browser-worker-shared-wasm" : "native-server-api-ws",
      hostVersion: browser ? "Chromium fixture" : "Node fixture",
      toolchain: "nightly fixture",
      features: browser ? [] : ["host-parity"],
      profile: "release", cpuSet: [0, 1], workerCount: 3, workloadSha256: hash,
      warmupTicks: 8, measuredTicks: 240,
    },
    samples: runs.map(([pair, p50, index, elapsedNs, startupNs]) => ({
      pairId: `pair-${pair}`, measurementId: `${batch}/cccccccc-cccc-4ccc-accc-cccccccccc${browser ? 2 : 1}${pair}`,
      elapsedNs, startupNs, shutdownNs: 100, cpuNs: 200,
      cpuByProcess: browser
        ? [{ id: 2, type: "renderer", deltaNs: 200 }]
        : [{ id: 1, type: "server", deltaNs: 200 }],
      memoryPeak: 4,
      tickNs: [...Array(118).fill(1), ...Array(109).fill(p50),
        p50 + index + 1, ...Array(12).fill(p50 + index + 3)],
      authority: {
        firstCommittedTick: 61, lastCommittedTick: 300, lastCommittedSeq: 100,
        readyReceiptSha256: "f".repeat(64), factsSha256: "d".repeat(64),
        activeGroups: 1, deskExchanges: ["Shanghai", "Shenzhen"], playerAccepts: 1, npcOrders: 2,
      },
    })),
  };
}

test("用最近秩计算每次运行，再比较每侧三对中位数", () => {
  const native = receipt("native");
  const browser = receipt("browser");
  const original = structuredClone(native);
  const summary = summarizeEndToEnd(native, browser);
  assert.equal(summary.banner, heading);
  const { throughputCvPct: nativeCv, ...nativeSummary } = summary.native;
  const { throughputCvPct: browserCv, ...browserSummary } = summary.browser;
  assert.equal(nativeCv.toFixed(2), "65.47");
  assert.equal(browserCv.toFixed(2), "132.42");
  assert.deepEqual(nativeSummary, {
    runs: [
      { pairId: "pair-3", p50Ns: 4, p95Ns: 8, throughput: 120_000_000, elapsedNs: 2000, startupNs: 200,
        cpuNs: 200, cpuByProcess: [{ id: 1, type: "server", deltaNs: 200 }], cpuPerTickNs: 200 / 240 },
      { pairId: "pair-1", p50Ns: 2, p95Ns: 4, throughput: 240_000_000, elapsedNs: 1000, startupNs: 100,
        cpuNs: 200, cpuByProcess: [{ id: 1, type: "server", deltaNs: 200 }], cpuPerTickNs: 200 / 240 },
      { pairId: "pair-2", p50Ns: 1, p95Ns: 4, throughput: 60_000_000, elapsedNs: 4000, startupNs: 300,
        cpuNs: 200, cpuByProcess: [{ id: 1, type: "server", deltaNs: 200 }], cpuPerTickNs: 200 / 240 },
    ],
    median: { p50Ns: 2, p95Ns: 4, throughput: 120_000_000, elapsedNs: 2000, startupNs: 200,
      cpuNs: 200, cpuPerTickNs: 200 / 240 },
  });
  assert.deepEqual(browserSummary, {
    runs: [
      { pairId: "pair-1", p50Ns: 3, p95Ns: 6, throughput: 30_000_000, elapsedNs: 8000, startupNs: 800,
        cpuNs: 200, cpuByProcess: [{ id: 2, type: "renderer", deltaNs: 200 }], cpuPerTickNs: 200 / 240 },
      { pairId: "pair-3", p50Ns: 1, p95Ns: 6, throughput: 240_000_000, elapsedNs: 1000, startupNs: 200,
        cpuNs: 200, cpuByProcess: [{ id: 2, type: "renderer", deltaNs: 200 }], cpuPerTickNs: 200 / 240 },
      { pairId: "pair-2", p50Ns: 5, p95Ns: 12, throughput: 15_000_000, elapsedNs: 16000, startupNs: 400,
        cpuNs: 200, cpuByProcess: [{ id: 2, type: "renderer", deltaNs: 200 }], cpuPerTickNs: 200 / 240 },
    ],
    median: { p50Ns: 3, p95Ns: 6, throughput: 30_000_000, elapsedNs: 8000, startupNs: 400,
      cpuNs: 200, cpuPerTickNs: 200 / 240 },
  });
  assert.deepEqual(summary.browserRelativePct,
    { p50Ns: 50, p95Ns: 50, throughput: -75, elapsedNs: 300, startupNs: 100, cpuNs: 0,
      cpuPerTickNs: { pct: 0, asserted: false } });
  assert.deepEqual(native, original);
});

const budget = () => ({ schema: "libos-end-to-end-budget-v2", gates: {
  throughputLossPct: 30, p50RisePct: 30, p95RisePct: 30,
  nativeCpuPerTickMaxNs: 5_000_000, browserCpuPerTickMaxNs: 20_000_000,
} });

function setCpuPerTick(value, samples) {
  for (const sample of samples) {
    sample.tickNs.fill(1000);
    sample.cpuNs = value * 240;
    sample.elapsedNs = 100_000_000_000;
    sample.cpuByProcess[0].deltaNs = sample.cpuNs;
  }
}

test("汇总保留 CPU 原始证据并把 rise 明确标为不断言的诊断", () => {
  const native = receipt("native");
  const browser = receipt("browser");
  setCpuPerTick(1_000_000, native.samples);
  setCpuPerTick(20_000_001, browser.samples);
  const summary = summarizeEndToEnd(native, browser);
  assert.equal(summary.native.median.cpuPerTickNs, 1_000_000);
  assert.equal(summary.browser.median.cpuPerTickNs, 20_000_001);
  assert.equal(summary.browserRelativePct.cpuPerTickNs.asserted, false);
  assert.ok(Math.abs(summary.browserRelativePct.cpuPerTickNs.pct - 1900.0001) < 1e-10);
  assert.equal(Object.hasOwn(summary, "pass"), false);
  assert.equal(Object.hasOwn(summary, "failures"), false);
  assert.equal(summary.native.runs[0].cpuNs, 240_000_000);
  assert.deepEqual(summary.native.runs[0].cpuByProcess, [{ id: 1, type: "server", deltaNs: 240_000_000 }]);
  const report = compareLibosEndToEndPerformance(native, browser, budget());
  assert.equal(report.cpuRiseDiagnostic.asserted, false);
  assert.deepEqual(report.failures.map(({ gate }) => gate), ["browserCpuPerTickMaxNs"]);
});

test("CPU/tick 中位数恰好 5ms 与 20ms 时通过", () => {
  const native = receipt("native");
  const browser = receipt("browser");
  setCpuPerTick(5_000_000, native.samples);
  setCpuPerTick(20_000_000, browser.samples);
  const summary = summarizeEndToEnd(native, browser);
  assert.equal(summary.native.median.cpuPerTickNs, 5_000_000);
  assert.equal(summary.browser.median.cpuPerTickNs, 20_000_000);
  const report = compareLibosEndToEndPerformance(native, browser, budget());
  assert.equal(report.pass, true);
  assert.deepEqual(report.failures, []);
});

test("CPU/tick 中位数超过 5ms 或 20ms 时分别失败", () => {
  for (const [side, gate] of [["native", "nativeCpuPerTickMaxNs"], ["browser", "browserCpuPerTickMaxNs"]]) {
    const native = receipt("native");
    const browser = receipt("browser");
    setCpuPerTick(5_000_000, native.samples);
    setCpuPerTick(20_000_000, browser.samples);
    setCpuPerTick(side === "native" ? 5_000_001 : 20_000_001, side === "native" ? native.samples : browser.samples);
    const report = compareLibosEndToEndPerformance(native, browser, budget());
    assert.equal(report.pass, false);
    assert.deepEqual(report.failures, [{ gate, observed: side === "native" ? 5_000_001 : 20_000_001,
      limit: side === "native" ? 5_000_000 : 20_000_000 }]);
  }
});

test("非均匀三对 CPU/tick 按最近秩中位数而非均值判定", () => {
  for (const [nativeCpu, browserCpu, nativeMedian, browserMedian, expectedPass] of [
    [[1_000_000, 2_000_000, 100_000_000], [5_000_000, 7_000_000, 100_000_000], 2_000_000, 7_000_000, true],
    [[6_000_000, 7_000_000, 100_000_000], [21_000_000, 22_000_000, 100_000_000], 7_000_000, 22_000_000, false],
  ]) {
    const native = receipt("native");
    const browser = receipt("browser");
    for (const [index, value] of nativeCpu.entries()) setCpuPerTick(value, [native.samples[index]]);
    for (const [index, value] of browserCpu.entries()) setCpuPerTick(value, [browser.samples[index]]);
    const summary = summarizeEndToEnd(native, browser);
    assert.equal(summary.native.median.cpuPerTickNs, nativeMedian);
    assert.equal(summary.browser.median.cpuPerTickNs, browserMedian);
    const report = compareLibosEndToEndPerformance(native, browser, budget());
    assert.equal(report.pass, expectedPass, JSON.stringify(report.failures));
    assert.deepEqual(report.medianRegressionPct.nativeCpuPerTickMaxNs, nativeMedian);
    assert.deepEqual(report.medianRegressionPct.browserCpuPerTickMaxNs, browserMedian);
  }
});

test("拒绝缺失配对、错侧和无效测量", () => {
  const native = receipt("native");
  const browser = receipt("browser");
  assert.throws(() => summarizeEndToEnd(browser, native), /native\.context\.target/u);
  browser.samples[0].pairId = "pair-4";
  assert.throws(() => summarizeEndToEnd(native, browser), /pair-1/u);
  browser.samples.pop();
  assert.throws(() => summarizeEndToEnd(native, browser), /samples/u);
  const invalid = receipt("browser");
  invalid.samples[0].elapsedNs = 0;
  assert.throws(() => summarizeEndToEnd(native, invalid), /elapsedNs/u);
});

test("相同 pairId 来自不同批次时拒绝汇总", () => {
  assert.throws(() => summarizeEndToEnd(receipt("native"), receipt("browser", otherBatchId)), {
    code: "BATCH_ID_MISMATCH", field: "batchId", message: /批次标识不一致/u,
  });
});

test("同侧混入另一批次的样本时拒绝汇总", () => {
  const browser = receipt("browser");
  browser.samples[1].measurementId = receipt("browser", otherBatchId).samples[1].measurementId;
  assert.throws(() => summarizeEndToEnd(receipt("native"), browser), {
    code: "BATCH_ID_MISMATCH", field: "batchId", message: /批次标识不一致/u,
  });
});

test("跨侧复用 measurementId 时拒绝汇总且不计算跨端差值", () => {
  const native = receipt("native");
  const browser = receipt("browser");
  browser.samples[0].measurementId = native.samples[0].measurementId;
  assert.throws(() => summarizeEndToEnd(native, browser), /measurementId|复用/);
});

test("摘要拒绝 toolchain、目标 features 或制品身份漂移", () => {
  const native = receipt("native");
  const cases = [
    [(browser) => { browser.context.toolchain = "other nightly"; }, /toolchain/],
    [(browser) => { browser.context.features = ["host-parity"]; }, /features/],
    [(browser) => { browser.artifactSha256 = native.artifactSha256; }, /artifactSha256|制品/],
  ];
  for (const [mutate, pattern] of cases) {
    const browser = receipt("browser");
    mutate(browser);
    assert.throws(() => summarizeEndToEnd(native, browser), pattern);
  }
});

test("摘要要求逐对完整 authority 深等", () => {
  const native = receipt("native");
  for (const field of ["lastCommittedSeq", "readyReceiptSha256", "factsSha256", "playerAccepts", "npcOrders"]) {
    const browser = receipt("browser");
    browser.samples[0].authority[field] = typeof browser.samples[0].authority[field] === "number"
      ? browser.samples[0].authority[field] + 1
      : "b".repeat(64);
    assert.throws(() => summarizeEndToEnd(native, browser), new RegExp(`authority\\.${field}`));
  }
});

for (const [field, mutate] of [
  ["context.workloadSha256", (browser) => { browser.context.workloadSha256 = "b".repeat(64); }],
  ["sourceTreeSha256", (browser) => { browser.sourceTreeSha256 = "b".repeat(64); }],
  ["context.machineId", (browser) => { browser.context.machineId = "another-fixture"; }],
  ["context.warmupTicks", (browser) => { browser.context.warmupTicks--; }],
  ["samples.pair-1.authority.firstCommittedTick", (browser) => {
    browser.samples[0].authority.firstCommittedTick++;
    browser.samples[0].authority.lastCommittedTick++;
  }],
]) {
  test(`同一批次的两侧 ${field} 不一致时拒绝汇总`, () => {
    const browser = receipt("browser");
    mutate(browser);
    assert.throws(() => summarizeEndToEnd(receipt("native"), browser), {
      code: "BATCH_FIELD_MISMATCH", field, message: /不一致/u,
    });
  });
}

test("CLI 的 stdout 可解析为 JSON，stderr 输出带单位的中文报告", async (t) => {
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const root = path.join(repo, ".tmp");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, "libos-summary-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const native = path.join(dir, "native.json");
  const browser = path.join(dir, "browser.json");
  await Promise.all([
    writeFile(native, JSON.stringify(receipt("native"))),
    writeFile(browser, JSON.stringify(receipt("browser"))),
  ]);
  const script = fileURLToPath(new URL("./libos-summarize-end-to-end.mjs", import.meta.url));
  const run = () => spawnSync(process.execPath, [script, native, browser], { encoding: "utf8", timeout: 5000 });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).banner, heading);
  assert.equal(result.stderr.split("\n")[0], heading);
  assert.match(result.stderr, /Native pair-1.*p50.*ns.*240[0-9]{6}.*tick\/s/u);
  assert.match(result.stderr, /Browser 三对中位数/u);
  assert.match(result.stderr, /Browser 相对 Native.*-75(?:\.0+)?%/u);
  assert.match(result.stderr, /CPU\/tick 0(?:\.0+)?%.*诊断.*asserted=false/u);
  assert.deepEqual(JSON.parse(result.stdout).browserRelativePct.cpuPerTickNs, { pct: 0, asserted: false });

  const archive = path.join(dir, ".receipts-archive");
  await mkdir(archive);
  const archiveAlias = `${archive}${path.sep}..${path.sep}${path.basename(native)}`;
  const archived = spawnSync(process.execPath, [script, archiveAlias, browser], { encoding: "utf8", timeout: 5000 });
  assert.equal(archived.status, 0, archived.error?.message ?? archived.stderr);

  const drifted = receipt("browser");
  drifted.samples[0].authority.factsSha256 = "b".repeat(64);
  await writeFile(browser, JSON.stringify(drifted));
  const incomparable = run();
  assert.equal(incomparable.status, 2);
  assert.equal(incomparable.stdout, "");
  assert.ok(!incomparable.stdout.includes("browserRelativePct"));
  assert.match(incomparable.stderr, /authority\.factsSha256/);

  const mixed = receipt("browser", otherBatchId);
  await writeFile(browser, JSON.stringify(mixed));
  const differentBatch = run();
  assert.equal(differentBatch.status, 2);
  assert.equal(differentBatch.stdout, "");
  assert.deepEqual(JSON.parse(differentBatch.stderr), {
    code: "BATCH_ID_MISMATCH", field: "batchId", message: "Native 与 Browser 的批次标识不一致",
  });

  for (const sample of mixed.samples) sample.measurementId = sample.measurementId.split("/")[1];
  await writeFile(browser, JSON.stringify(mixed));
  const oldReceipt = run();
  assert.equal(oldReceipt.status, 2);
  assert.equal(oldReceipt.stdout, "");
  assert.match(oldReceipt.stderr, /BATCH_ID_MISSING.*缺少批次标识/u);

  await writeFile(browser, "{");
  const rejected = run();
  assert.equal(rejected.status, 2);
  assert.equal(rejected.stdout, "");
  assert.match(rejected.stderr, /browser\.json.*JSON/u);
});

for (const [directory, side] of [[".receipts-Pr0be1", "native"], [".rolledback-00000000-0000-4000-8000-000000000000", "browser"]]) {
  test(`CLI 拒绝从 ${directory} 读取 ${side} 收据`, async (t) => {
    const root = fileURLToPath(new URL("../../.tmp/", import.meta.url));
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(path.join(root, "libos-summary-fixture-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const staged = path.join(directory, "nested");
    await mkdir(path.join(dir, staged), { recursive: true });
    const native = path.join(side === "native" ? staged : "receipts", "native.json");
    const browser = path.join(side === "browser" ? staged : "receipts", "browser.json");
    await mkdir(path.join(dir, "receipts"));
    await Promise.all([
      writeFile(path.join(dir, native), JSON.stringify(receipt("native"))),
      writeFile(path.join(dir, browser), JSON.stringify(receipt("browser"))),
    ]);

    const script = fileURLToPath(new URL("./libos-summarize-end-to-end.mjs", import.meta.url));
    const paths = [path.join(dir, native), browser];
    const result = spawnSync(process.execPath, [script, ...paths], { cwd: dir, encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 2, result.error?.message ?? result.stderr);
    assert.equal(result.stdout, "");
    const diagnostic = JSON.parse(result.stderr);
    assert.equal(diagnostic.code, "UNPUBLISHED_RECEIPT_PATH");
    assert.equal(diagnostic.field, `${side}Path`);
    assert.ok(diagnostic.message.includes(paths[side === "native" ? 0 : 1]));
    const alias = path.join(dir, "alias.json");
    const index = side === "native" ? 0 : 1;
    await symlink(paths[index], alias);
    paths[index] = alias;
    const linked = spawnSync(process.execPath, [script, ...paths], { cwd: dir, encoding: "utf8", timeout: 5000 });
    assert.equal(linked.status, 2, linked.error?.message ?? linked.stderr);
    assert.equal(JSON.parse(linked.stderr).code, "UNPUBLISHED_RECEIPT_PATH");

  });
}
