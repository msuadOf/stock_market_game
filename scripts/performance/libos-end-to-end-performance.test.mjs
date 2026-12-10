import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compareLibosEndToEndPerformance } from "./libos-end-to-end-performance.mjs";

const H = "a".repeat(64);
const GATES = ["throughputLossPct", "p50RisePct", "p95RisePct", "nativeCpuPerTickMaxNs", "browserCpuPerTickMaxNs"];
const BATCH = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const measurementId = (target, variant, index) =>
  `${BATCH}/${target === "native" ? "11111111" : "22222222"}-1111-4111-8111-${String(index + 1).padStart(12, "0")}`;

function budget(overrides = {}) {
  return { schema: "libos-end-to-end-budget-v2", gates: { throughputLossPct: 30, p50RisePct: 30, p95RisePct: 30,
    nativeCpuPerTickMaxNs: 5_000_000, browserCpuPerTickMaxNs: 20_000_000, ...overrides } };
}

function receipt(target, variant, overrides = {}) {
  const browser = target === "browser";
  const context = {
    target,
    platform: "linux-x64",
    machineId: "bench-1",
    host: browser ? "browser-worker-shared-wasm" : "native-server-api-ws",
    hostVersion: browser ? "Chromium 130" : process.version,
    executionVersion: H,
    toolchain: "rustc 1.82.0",
    profile: "release",
    features: browser ? [] : ["host-parity"],
    cpuSet: [1, 2, 3, 4],
    workerCount: 4,
    workloadSha256: H,
    warmupTicks: 12,
    measuredTicks: 40,
    ...(overrides.context ?? {}),
  };
  return {
    schema: "libos-performance-receipt-v1",
    sourceSha: "1".repeat(40),
    sourceTreeSha256: H,
    lockSha256: H,
    artifactSha256: browser ? "b".repeat(64) : "c".repeat(64),
    context,
    samples: Array.from({ length: 3 }, (_, i) => ({
      pairId: `pair-${i}`,
      measurementId: measurementId(target, variant, i),
      elapsedNs: 100_000_000,
      cpuNs: browser ? 348_000_000 : 88_000_000,
      cpuByProcess: browser
        ? [{ id: 2, type: "renderer", deltaNs: 348_000_000 }]
        : [{ id: 1, type: "server", deltaNs: 88_000_000 }],
      memoryPeak: browser ? 360 : 16_777_216,
      startupNs: 30_000_000,
      shutdownNs: 20_000_000,
      tickNs: Array(40).fill(1_000_000),
      authority: {
        firstCommittedTick: 13, lastCommittedTick: 52, lastCommittedSeq: 71,
        readyReceiptSha256: H, factsSha256: H, activeGroups: 1,
        deskExchanges: ["Shanghai", "Shenzhen"], playerAccepts: 1, npcOrders: 2,
        ...(overrides.authority ?? {}),
      },
      ...(overrides.sample ?? {}),
    })),
    ...(overrides.top ?? {}),
  };
}

test("缺少预算时拒绝给出任何通过结论", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  assert.throws(() => compareLibosEndToEndPerformance(native, browser), /预算/);
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, {}), /预算/);
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, { schema: "other", gates: budget().gates }), /schema/);
  const missing = budget();
  delete missing.gates.p95RisePct;
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, missing), /门槛/);
});

test("同源码树两端按 30% 线判定，等价实现全部门通过", () => {
  const report = compareLibosEndToEndPerformance(receipt("native", "native"), receipt("browser", "browser"), budget());
  assert.equal(report.schema, "libos-end-to-end-comparison-v2");
  assert.equal(report.pass, true);
  assert.deepEqual(report.failures, []);
  for (const gate of GATES.slice(0, 3)) assert.equal(report.medianRegressionPct[gate], 0);
  assert.equal(report.medianRegressionPct.nativeCpuPerTickMaxNs, 2_200_000);
  assert.equal(report.medianRegressionPct.browserCpuPerTickMaxNs, 8_700_000);
  assert.deepEqual(report.memoryUnits, { native: "rss-bytes", browser: "wasm-pages" });
  assert.equal(report.cpuRiseDiagnostic.asserted, false);
  assert.ok(Math.abs(report.cpuRiseDiagnostic.medianPct - 295.4545454545455) < 1e-10);
  assert.deepEqual(report.pairs[0].native.cpuByProcess,
    [{ id: 1, type: "server", deltaNs: 88_000_000 }]);
  assert.deepEqual(report.pairs[0].browser.cpuByProcess,
    [{ id: 2, type: "renderer", deltaNs: 348_000_000 }]);
  assert.equal(report.pairs[0].native.cpuNs, 88_000_000);
  assert.equal(report.pairs[0].browser.cpuNs, 348_000_000);
  assert.equal(report.pairs[0].native.cpuPerTickNs, 2_200_000);
  assert.equal(report.pairs[0].browser.cpuPerTickNs, 8_700_000);
  assert.equal(report.pairs[0].cpuRiseDiagnostic.asserted, false);
  assert.ok(Math.abs(report.pairs[0].cpuRiseDiagnostic.pct - 295.4545454545455) < 1e-10);
});

test("CPU/tick 按各宿主绝对门槛的中位数判定，旧 rise 不再导致失败", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  for (const sample of native.samples) {
    sample.cpuNs = 200_000_001;
    sample.cpuByProcess[0].deltaNs = sample.cpuNs;
  }
  const nativeFailure = compareLibosEndToEndPerformance(native, browser, budget());
  assert.equal(nativeFailure.pass, false);
  assert.deepEqual(nativeFailure.failures.map(({ gate }) => gate), ["nativeCpuPerTickMaxNs"]);
  const browserFailure = compareLibosEndToEndPerformance(
    (() => { const value = receipt("native", "native");
      value.context.measuredTicks = 200;
      for (const sample of value.samples) {
        sample.elapsedNs = 1_000_000_001; sample.tickNs = Array(200).fill(5_000_000);
        sample.authority.lastCommittedTick = 212;
      }
      return value;
    })(),
    (() => { const value = receipt("browser", "browser");
      value.context.measuredTicks = 200;
      for (const sample of value.samples) {
        sample.elapsedNs = 1_000_000_001; sample.tickNs = Array(200).fill(5_000_000);
        sample.cpuNs = 4_000_000_001; sample.cpuByProcess[0].deltaNs = sample.cpuNs;
        sample.authority.lastCommittedTick = 212;
      }
      return value;
    })(), budget({ browserCpuPerTickMaxNs: 20_000_000 }));
  assert.equal(browserFailure.pass, false);
  assert.deepEqual(browserFailure.failures.map(({ gate }) => gate), ["browserCpuPerTickMaxNs"]);
  assert.ok(browserFailure.cpuRiseDiagnostic.medianPct > 30);
  assert.equal(browserFailure.cpuRiseDiagnostic.asserted, false);
});

test("百分数门允许 0%，等价实现可以零回退通过", () => {
  const zeroPctBudget = budget({ throughputLossPct: 0, p50RisePct: 0, p95RisePct: 0 });
  const report = compareLibosEndToEndPerformance(receipt("native", "native"),
    receipt("browser", "browser"), zeroPctBudget);
  assert.equal(report.pass, true);
  assert.deepEqual(report.failures, []);
  assert.equal(report.budget.gates.throughputLossPct, 0);
});

test("百分数门拒绝负数和非有限值", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  for (const gate of GATES.slice(0, 3)) {
    for (const value of [-1, -0.01, NaN, Infinity, -Infinity]) {
      assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget({ [gate]: value })),
        (error) => error.message.includes(gate) && error.message.includes("0 到 100"));
    }
  }
});

test("拒绝旧 CPU rise 预算和零值/非有限绝对 CPU 门槛", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget({ cpuPerTickRisePct: 30 })), /门槛/);
  for (const gate of ["nativeCpuPerTickMaxNs", "browserCpuPerTickMaxNs"]) {
    for (const value of [0, -1, NaN, Infinity]) {
      assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget({ [gate]: value })), /门槛/);
    }
  }
});

test("任一门越线即失败，并按中位数逐门报告", () => {
  const browser = receipt("browser", "browser");
  for (const sample of browser.samples) { sample.tickNs.fill(1_400_000); sample.elapsedNs = 150_000_000; }
  const report = compareLibosEndToEndPerformance(receipt("native", "native"), browser, budget());
  assert.equal(report.pass, false);
  assert.deepEqual(report.failures.map(({ gate }) => gate), ["throughputLossPct", "p50RisePct", "p95RisePct"]);
  assert.equal(report.medianRegressionPct.p50RisePct, 40);
  assert.ok(Math.abs(report.medianRegressionPct.throughputLossPct - 100 / 3) < 1e-10);
});

test("拒绝把内存、启动或收尾门槛混入端到端预算", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget({ memoryRisePct: 30 })), /门槛/);
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget({ startupRisePct: 30 })), /门槛/);
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget({ shutdownRisePct: 30 })), /门槛/);
});

test("拒绝不同源码树、锁文件、机器、CPU 集、线程数、工作负载或执行版本", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  const cases = [
    [(side) => { side.sourceSha = "2".repeat(40); }, /源码/],
    [(side) => { side.sourceTreeSha256 = "d".repeat(64); }, /源码树/],
    [(side) => { side.lockSha256 = "e".repeat(64); }, /锁文件/],
    [(side) => { side.context.machineId = "bench-2"; }, /context.machineId/],
    [(side) => { side.context.cpuSet = [5, 6, 7, 8]; }, /context.cpuSet/],
    [(side) => { side.context.workerCount = 8; }, /context.workerCount/],
    [(side) => { side.context.workloadSha256 = "f".repeat(64); }, /context.workloadSha256/],
    [(side) => { side.context.executionVersion = "g".repeat(64); }, /context.executionVersion/],
  ];
  for (const [mutate, pattern] of cases) {
    const other = receipt("browser", "browser");
    mutate(other);
    assert.throws(() => compareLibosEndToEndPerformance(native, other, budget()), pattern);
  }
});

test("两端制品摘要必须不同且都记录，宿主版本可不同", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  browser.artifactSha256 = native.artifactSha256;
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget()), /制品/);
  const other = receipt("browser", "browser");
  other.context.hostVersion = "Chromium 131";
  const report = compareLibosEndToEndPerformance(native, other, budget());
  assert.equal(report.pass, true);
});

test("features 必须匹配各目标锁定构建，而不是跨目标伪造为同一集合", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  browser.context.features = ["host-parity"];
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget()), /features/);
  const other = receipt("native", "native");
  other.context.features = [];
  assert.throws(() => compareLibosEndToEndPerformance(other, receipt("browser", "browser"), budget()), /features/);
});

test("拒绝受理轨迹不同、配对缺失或方向颠倒的样本", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  browser.samples[1].authority.factsSha256 = "b".repeat(64);
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget()), /authority/);
  const shifted = receipt("browser", "browser");
  shifted.samples[1].pairId = "pair-other";
  assert.throws(() => compareLibosEndToEndPerformance(native, shifted, budget()), /pair/);
  const swapped = receipt("browser", "browser");
  swapped.context.target = "native";
  assert.throws(() => compareLibosEndToEndPerformance(native, swapped, budget()), /target/);
});

test("同侧重复 measurementId 被拒绝", () => {
  const native = receipt("native", "native");
  native.samples[1].measurementId = native.samples[0].measurementId;
  assert.throws(() => compareLibosEndToEndPerformance(native, receipt("browser", "browser"), budget()), /measurementId/);
});

test("跨 Native/Browser 复用 measurementId 被拒绝", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  browser.samples[0].measurementId = native.samples[0].measurementId;
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget()), /measurementId/);
});

test("两端混用不同 batchId 被拒绝", () => {
  const native = receipt("native", "native");
  const browser = receipt("browser", "browser");
  browser.samples[1].measurementId = browser.samples[1].measurementId.replace(BATCH, "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb");
  assert.throws(() => compareLibosEndToEndPerformance(native, browser, budget()), /batchId|批次/);
});

test("命令行缺少预算文件时以不可判定退出，不输出通过结论", () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "libos-end-to-end-performance.mjs");
  let failure;
  try {
    execFileSync(process.execPath, [script, "native.json", "browser.json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) { failure = error; }
  assert.ok(failure, "缺少预算文件必须失败");
  assert.equal(failure.status, 2);
  assert.match(failure.stderr, /预算/);
  assert.ok(!failure.stdout.includes('"pass": true'));
});
