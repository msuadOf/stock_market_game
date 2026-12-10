import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  BOUNDARY_CASES, BROWSER_BOUNDARY_IMPORTS, evaluateBoundaryCosts, summarizeBoundarySamples,
  validateBrowserBoundaryImports,
} from "./libos-boundary-cost.mjs";
import * as boundary from "./libos-boundary-cost.mjs";

const actualFailedImports = [
  { module: "env", name: "memory", kind: "memory" },
  { module: "env", name: "host_clock_now", kind: "function" },
  { module: "env", name: "pal_blocking_worker", kind: "function" },
  { module: "env", name: "benchmark_relative_now", kind: "function" },
];

test("Run 47621388893 的真实四项 import 必须被合同接受，缺失或额外项仍拒绝", () => {
  assert.deepEqual(validateBrowserBoundaryImports(actualFailedImports), actualFailedImports);
  assert.throws(() => validateBrowserBoundaryImports(actualFailedImports.slice(1)), /WASM 探针 import 边界漂移/);
  assert.throws(() => validateBrowserBoundaryImports([...actualFailedImports,
    { module: "env", name: "pal_submit", kind: "function" }]), /WASM 探针 import 边界漂移/);
});

test("Worker 与采集器使用同一份四项合同，两个实例都提供真实阻塞角色", () => {
  const source = readFileSync(new URL("./libos-boundary-worker.mjs", import.meta.url), "utf8");
  const workerImports = [...source.matchAll(/"(env:[a-z_]+:(?:memory|function))"/g)].map((match) => match[1]);
  assert.deepEqual(workerImports, BROWSER_BOUNDARY_IMPORTS);
  assert.match(source, /function palBlockingWorker\(\)/);
  assert.match(source, /Number\(self instanceof DedicatedWorkerGlobalScope &&\s*Reflect\.get\(self, "name"\) !== "libos-control"\)/);
  assert.equal((source.match(/palBlockingWorker,|pal_blocking_worker: palBlockingWorker/g) ?? []).length, 2,
    "契约实例和正式计时实例必须装配同一实现");
});

test("只保留有判定价值的边界操作", () => {
  assert.deepEqual(BOUNDARY_CASES, {
    native: ["clock-now", "buffered-recv", "spawn-join", "shutdown-wake"],
    browser: ["clock-now", "buffered-recv"],
  });
});

const samples = (direct = 2000, facade = 2002) => Array.from({ length: 31 }, (_, i) => ({
  order: i % 2 ? "facade-direct" : "direct-facade",
  operations: 100, segments: 1, directNs: direct, facadeNs: facade,
}));

const shutdownPlan = {
  pairCount: 512,
  blockCount: 128,
  slotsPerBlock: 4,
  order: ["direct-facade", "facade-direct", "facade-direct", "direct-facade"],
};
const shutdownCalibration = () => ({
  mode: "independent-abba-warmup",
  order: shutdownPlan.order,
  observedResolutionNs: 1,
  selection: "first-candidate-meeting-minimum-batch",
  candidates: [16, 32, 64, 128, 256].map((operations) => ({
    operations,
    segments: operations,
    minimumBatchNs: 2_000_000,
    minimumArmNs: operations * 10_000,
    samples: shutdownPlan.order.map((order) => ({
      order,
      directNs: operations * 10_000,
      facadeNs: operations * 10_002,
    })),
  })),
  finalOperations: 256,
  finalSegments: 256,
});
const shutdownSamples = () => Array.from({ length: 512 }, (_, index) => ({
  case: "shutdown-wake",
  pairId: `pair-${index + 1}`,
  blockId: `block-${Math.floor(index / 4) + 1}`,
  slot: index % 4,
  plan: shutdownPlan,
  calibration: index === 0 ? shutdownCalibration() : null,
  order: shutdownPlan.order[index % 4],
  operations: 256,
  segments: 256,
  directNs: 5_120_000,
  facadeNs: 5_120_512,
  observedResolutionNs: 1,
}));

test("给出配对中位数区间与显式计时量化裕量", () => {
  const report = summarizeBoundarySamples(samples(), 1);
  assert.equal(report.pairs, 31);
  assert.equal(report.medianDeltaNsPerOperation, .02);
  assert.ok(report.signIntervalCoverage >= .95);
  assert.deepEqual(report.resolutionAdjustedIntervalNsPerOperation, [0, .04]);
});

test("拒绝同向测量、次数不均以及接近分辨率的样本", () => {
  assert.throws(() => summarizeBoundarySamples(samples().map((row) => ({ ...row, order: "direct-facade" })), 1), /配对顺序/);
  assert.throws(() => summarizeBoundarySamples(samples(), 100), /量化/);
  assert.throws(() => summarizeBoundarySamples(samples().slice(1), 1), /31/);
  assert.throws(() => summarizeBoundarySamples(samples().map((row, i) => ({ ...row, operations: row.operations + i })), 1), /操作数/);
});

test("Native shutdown-wake 固定为 512 对、128 个完整 ABBA 块", () => {
  const rows = shutdownSamples();
  assert.equal(rows.length, 512);
  assert.equal(new Set(rows.map((row) => row.blockId)).size, 128);
  assert.deepEqual(rows.slice(0, 4).map((row) => row.order), shutdownPlan.order);
  assert.deepEqual(rows.slice(4, 8).map((row) => row.order), shutdownPlan.order);
  assert.equal(rows.filter((row) => row.order === "direct-facade").length, 256);
  assert.equal(rows.filter((row) => row.order === "facade-direct").length, 256);
});

test("shutdown-wake 汇总保留 512 个原始配对并使用原符号区间算法", () => {
  const report = summarizeBoundarySamples(shutdownSamples(), 1, shutdownPlan);
  assert.equal(report.pairs, 512);
  assert.deepEqual(report.samplingPlan, shutdownPlan);
  assert.equal(report.p95DirectBatchMeanNsPerOperation, 20_000);
  assert.equal(report.p95FacadeBatchMeanNsPerOperation, 20_002);
  assert.equal(report.timerGuardNsPerOperation, 2);
  assert.ok(report.signIntervalCoverage >= .95);
});

test("shutdown-wake collector 拒绝缺样、重复 pairId 和乱序", () => {
  assert.throws(() => boundary.validateShutdownWakeSamples(shutdownSamples().slice(1)), /512/);
  const duplicate = shutdownSamples();
  duplicate[1].pairId = duplicate[0].pairId;
  assert.throws(() => boundary.validateShutdownWakeSamples(duplicate), /pairId/);
  const reordered = shutdownSamples();
  [reordered[1], reordered[2]] = [reordered[2], reordered[1]];
  assert.throws(() => boundary.validateShutdownWakeSamples(reordered), /pairId|顺序/);
});

test("shutdown-wake collector 校验 blockId、slot 与固定 plan", () => {
  const wrongBlock = shutdownSamples();
  wrongBlock[4].blockId = "block-1";
  assert.throws(() => boundary.validateShutdownWakeSamples(wrongBlock), /blockId/);
  const wrongSlot = shutdownSamples();
  wrongSlot[3].slot = 0;
  assert.throws(() => boundary.validateShutdownWakeSamples(wrongSlot), /slot/);
  const wrongPlan = shutdownSamples();
  wrongPlan[0].plan = { ...shutdownPlan, pairCount: 511 };
  assert.throws(() => boundary.validateShutdownWakeSamples(wrongPlan), /plan/);
});

test("shutdown-wake 校准 witness 独立于正式样本且不可缺失或漂移", () => {
  const rows = shutdownSamples();
  const validated = boundary.validateShutdownWakeSamples(rows);
  assert.equal(validated.calibration.mode, "independent-abba-warmup");
  assert.equal(validated.calibration.finalOperations, 256);
  assert.equal(rows.filter((row) => row.calibration !== null).length, 1);
  const changedFormal = shutdownSamples();
  changedFormal[511].directNs += 1;
  assert.deepEqual(
    boundary.validateShutdownWakeSamples(changedFormal).calibration,
    validated.calibration,
    "正式样本不得参与校准 witness",
  );
  const missing = shutdownSamples();
  missing[0].calibration = null;
  assert.throws(() => boundary.validateShutdownWakeSamples(missing), /calibration|witness/);
  const wrongOrder = shutdownSamples();
  wrongOrder[0].calibration.candidates[0].samples[1].order = "direct-facade";
  assert.throws(() => boundary.validateShutdownWakeSamples(wrongOrder), /calibration|witness/);
  const wrongFinal = shutdownSamples();
  wrongFinal[0].calibration.finalOperations = 128;
  assert.throws(() => boundary.validateShutdownWakeSamples(wrongFinal), /calibration|witness/);
});

const spawnJoinPlan = {
  pairCount: 512,
  blockCount: 128,
  slotsPerBlock: 4,
  order: ["direct-facade", "facade-direct", "facade-direct", "direct-facade"],
};
const spawnJoinSamples = () => Array.from({ length: 512 }, (_, index) => ({
  case: "spawn-join",
  pairId: `pair-${index + 1}`,
  blockId: `block-${Math.floor(index / 4) + 1}`,
  slot: index % 4,
  plan: spawnJoinPlan,
  calibration: index === 0 ? {
    mode: "independent-abba-warmup",
    order: spawnJoinPlan.order,
    observedResolutionNs: 1,
    selection: "first-candidate-meeting-minimum-batch",
    candidates: [16, 32, 64, 128, 256].map((operations) => ({
      operations, segments: 1, minimumBatchNs: 2_000_000, minimumArmNs: operations * 10_000,
      samples: spawnJoinPlan.order.map((order) => ({
        order, directNs: operations * 10_000, facadeNs: operations * 10_002,
      })),
    })),
    finalOperations: 256,
    finalSegments: 1,
  } : null,
  order: spawnJoinPlan.order[index % 4],
  operations: 256,
  segments: 1,
  directNs: 5_120_000,
  facadeNs: 5_120_512,
  observedResolutionNs: 1,
}));

test("Native spawn-join 固定为 512 对、128 块、两侧各 256 第一臂，其他 case 不变", () => {
  assert.deepEqual(boundary.SPAWN_JOIN_BOUNDARY_PLAN, spawnJoinPlan);
  assert.deepEqual(boundary.STANDARD_BOUNDARY_PLAN, {
    pairCount: 31, blockCount: null, slotsPerBlock: null,
    order: ["direct-facade", "facade-direct"],
  });
  const rows = spawnJoinSamples();
  assert.equal(rows.length, 512);
  assert.equal(new Set(rows.map((row) => row.blockId)).size, 128);
  assert.equal(rows.filter((row) => row.order === "direct-facade").length, 256);
  assert.equal(rows.filter((row) => row.order === "facade-direct").length, 256);
  assert.deepEqual(rows.slice(0, 4).map((row) => row.order), spawnJoinPlan.order);
  const report = summarizeBoundarySamples(rows, 1, spawnJoinPlan);
  assert.equal(report.pairs, 512);
  assert.deepEqual(report.samplingPlan, spawnJoinPlan);
  assert.deepEqual(report.resolutionAdjustedIntervalNsPerOperation, [1.9921875, 2.0078125]);
});

test("spawn-join collector 严格校验独立校准 witness 与全部样本元数据", () => {
  const rows = spawnJoinSamples();
  const validated = boundary.validateSpawnJoinSamples(rows);
  assert.equal(validated.calibration.finalOperations, 256);
  assert.equal(validated.calibration.finalSegments, 1);
  const changedFormal = spawnJoinSamples();
  changedFormal[511].directNs += 1;
  assert.deepEqual(boundary.validateSpawnJoinSamples(changedFormal).calibration, validated.calibration);
  assert.throws(() => boundary.validateSpawnJoinSamples(rows.slice(1)), /512/);
  for (const [mutate, pattern] of [
    [(invalid) => { invalid[1].pairId = invalid[0].pairId; }, /pairId/],
    [(invalid) => { invalid[4].blockId = "block-1"; }, /blockId/],
    [(invalid) => { invalid[3].slot = 0; }, /slot/],
    [(invalid) => { invalid[0].plan = { ...spawnJoinPlan, pairCount: 511 }; }, /plan/],
    [(invalid) => { invalid[1].order = "direct-facade"; }, /顺序/],
    [(invalid) => { invalid[0].calibration = null; }, /witness/],
    [(invalid) => { invalid[1].calibration = invalid[0].calibration; }, /witness/],
    [(invalid) => { invalid[0].calibration.finalOperations = 128; }, /spawn-join/],
    [(invalid) => { invalid[0].calibration.candidates[1].samples[1].order = "direct-facade"; }, /witness/],
    [(invalid) => { invalid[0].calibration.finalSegments = 16; }, /spawn-join/],
  ]) {
    const invalid = spawnJoinSamples();
    mutate(invalid);
    assert.throws(() => boundary.validateSpawnJoinSamples(invalid), pattern);
  }
});

const browserClockPlan = {
  pairCount: 512,
  blockCount: 128,
  slotsPerBlock: 4,
  order: ["direct-facade", "facade-direct", "facade-direct", "direct-facade"],
};
const browserClockSamples = () => Array.from({ length: 512 }, (_, index) => ({
  case: "clock-now",
  pairId: `pair-${index + 1}`,
  blockId: `block-${Math.floor(index / 4) + 1}`,
  slot: index % 4,
  plan: browserClockPlan,
  calibration: index === 0 ? {
    mode: "independent-abba-warmup",
    order: browserClockPlan.order,
    observedResolutionNs: 1,
    selection: "first-candidate-meeting-minimum-batch",
    candidates: [4096, 8192].map((operations) => ({
      operations, segments: 1, minimumBatchNs: 2_000_000, minimumArmNs: operations * 300,
      samples: browserClockPlan.order.map((order) => ({
        order, directNs: operations * 300, facadeNs: operations * 300 + 2,
      })),
    })),
    finalOperations: 8192,
    finalSegments: 1,
  } : null,
  order: browserClockPlan.order[index % 4],
  operations: 8192,
  segments: 1,
  directNs: 81_920_000,
  facadeNs: 81_920_016,
  observedResolutionNs: 1,
}));

test("Browser clock-now 固定 512 对、128 块、两侧各 256 第一臂且不改变其他 case", () => {
  assert.deepEqual(boundary.BROWSER_CLOCK_NOW_BOUNDARY_PLAN, browserClockPlan);
  const rows = browserClockSamples();
  assert.equal(rows.length, 512);
  assert.equal(rows.filter((row) => row.order === "direct-facade").length, 256);
  assert.equal(rows.filter((row) => row.order === "facade-direct").length, 256);
  assert.equal(new Set(rows.map((row) => row.blockId)).size, 128);
  assert.deepEqual(rows.slice(0, 4).map((row) => row.order), browserClockPlan.order);
  const report = summarizeBoundarySamples(rows, 1, browserClockPlan);
  assert.equal(report.pairs, 512);
  assert.deepEqual(report.samplingPlan, browserClockPlan);
  assert.deepEqual(report.resolutionAdjustedIntervalNsPerOperation, [14 / 8192, 18 / 8192]);
  assert.equal(report.timerGuardNsPerOperation, 2 / 8192);
  assert.ok(report.signIntervalCoverage >= .95);
});

test("Browser clock-now collector 严格校验独立校准 witness 与全部样本元数据", () => {
  const validated = boundary.validateBrowserClockNowSamples(browserClockSamples());
  assert.equal(validated.calibration.finalOperations, 8192);
  assert.equal(validated.calibration.finalSegments, 1);
  const rows = browserClockSamples();
  rows[511].directNs += 1;
  assert.deepEqual(boundary.validateBrowserClockNowSamples(rows).calibration, validated.calibration);
  assert.throws(() => boundary.validateBrowserClockNowSamples(rows.slice(1)), /512/);
  for (const [mutate, pattern] of [
    [(rows) => { rows[1].pairId = rows[0].pairId; }, /pairId/],
    [(rows) => { rows[4].blockId = "block-1"; }, /blockId/],
    [(rows) => { rows[3].slot = 0; }, /slot/],
    [(rows) => { rows[0].plan = { ...browserClockPlan, pairCount: 511 }; }, /plan/],
    [(rows) => { rows[1].order = "direct-facade"; }, /顺序/],
    [(rows) => { rows[0].calibration = null; }, /witness/],
    [(rows) => { rows[1].calibration = rows[0].calibration; }, /witness/],
    [(rows) => { rows[0].calibration.finalOperations = 4096; }, /clock-now/],
    [(rows) => { rows[0].calibration.candidates[1].samples[1].order = "direct-facade"; }, /witness/],
  ]) {
    const invalid = browserClockSamples();
    mutate(invalid);
    assert.throws(() => boundary.validateBrowserClockNowSamples(invalid), pattern);
  }
});

const browserBufferedPlan = {
  pairCount: 512,
  blockCount: 128,
  slotsPerBlock: 4,
  order: ["direct-facade", "facade-direct", "facade-direct", "direct-facade"],
};
const browserBufferedSamples = () => Array.from({ length: 512 }, (_, index) => ({
  case: "buffered-recv",
  pairId: `pair-${index + 1}`,
  blockId: `block-${Math.floor(index / 4) + 1}`,
  slot: index % 4,
  plan: browserBufferedPlan,
  calibration: index === 0 ? {
    mode: "independent-abba-warmup",
    order: browserBufferedPlan.order,
    observedResolutionNs: 1,
    selection: "first-candidate-meeting-minimum-batch",
    candidates: [{
      operations: 4096, segments: 1, minimumBatchNs: 2_000_000, minimumArmNs: 4096 * 500,
      samples: browserBufferedPlan.order.map((order) => ({
        order, directNs: 4096 * 500, facadeNs: 4096 * 500 + 2,
      })),
    }],
    finalOperations: 4096,
    finalSegments: 1,
  } : null,
  order: browserBufferedPlan.order[index % 4],
  operations: 4096,
  segments: 1,
  directNs: 4096 * 500,
  facadeNs: 4096 * 500 + 2,
  observedResolutionNs: 1,
}));

test("Browser buffered-recv 固定 512 对、128 块、两侧各 256 第一臂且其他 case 不变", () => {
  assert.deepEqual(boundary.BROWSER_BUFFERED_RECV_BOUNDARY_PLAN, browserBufferedPlan);
  assert.deepEqual(boundary.BROWSER_CLOCK_NOW_BOUNDARY_PLAN, browserClockPlan);
  assert.deepEqual(boundary.STANDARD_BOUNDARY_PLAN, {
    pairCount: 31, blockCount: null, slotsPerBlock: null,
    order: ["direct-facade", "facade-direct"],
  });
  const rows = browserBufferedSamples();
  assert.equal(rows.length, 512);
  assert.equal(new Set(rows.map((row) => row.blockId)).size, 128);
  assert.equal(rows.filter((row) => row.order === "direct-facade").length, 256);
  assert.equal(rows.filter((row) => row.order === "facade-direct").length, 256);
  assert.deepEqual(rows.slice(0, 4).map((row) => row.order), browserBufferedPlan.order);
  assert.deepEqual(rows.slice(4, 8).map((row) => row.order), browserBufferedPlan.order);
  const report = summarizeBoundarySamples(rows, 1, browserBufferedPlan);
  assert.equal(report.pairs, 512);
  assert.deepEqual(report.samplingPlan, browserBufferedPlan);
  assert.deepEqual(report.resolutionAdjustedIntervalNsPerOperation,
    [2 / 4096 - 2 / 4096, 2 / 4096 + 2 / 4096]);
  assert.equal(report.timerGuardNsPerOperation, 2 / 4096);
  assert.ok(report.signIntervalCoverage >= .95);
});

test("Browser buffered-recv collector 严格校验独立校准 witness 与全部样本元数据", () => {
  const validated = boundary.validateBrowserBufferedRecvSamples(browserBufferedSamples());
  assert.equal(validated.calibration.finalOperations, 4096);
  assert.equal(validated.calibration.finalSegments, 1);
  const rows = browserBufferedSamples();
  rows[511].directNs += 1;
  assert.deepEqual(boundary.validateBrowserBufferedRecvSamples(rows).calibration, validated.calibration);
  assert.throws(() => boundary.validateBrowserBufferedRecvSamples(rows.slice(1)), /512/);
  for (const [mutate, pattern] of [
    [(rows) => { rows[1].pairId = rows[0].pairId; }, /pairId/],
    [(rows) => { rows[4].blockId = "block-1"; }, /blockId/],
    [(rows) => { rows[3].slot = 0; }, /slot/],
    [(rows) => { rows[0].plan = { ...browserBufferedPlan, pairCount: 511 }; }, /plan/],
    [(rows) => { rows[1].order = "direct-facade"; }, /顺序/],
    [(rows) => { rows[0].calibration = null; }, /witness/],
    [(rows) => { rows[1].calibration = rows[0].calibration; }, /witness/],
    [(rows) => { rows[0].calibration.finalOperations = 8192; }, /buffered-recv/],
    [(rows) => { rows[0].calibration.candidates[0].samples[1].order = "direct-facade"; }, /witness/],
  ]) {
    const invalid = browserBufferedSamples();
    mutate(invalid);
    assert.throws(() => boundary.validateBrowserBufferedRecvSamples(invalid), pattern);
  }
});

test("Browser clock-now Worker 负责独立 ABBA 校准、512 正式配对和 f64 batch 返回", () => {
  const source = readFileSync(new URL("./libos-boundary-worker.mjs", import.meta.url), "utf8");
  assert.match(source, /function sampleCase\(caseId, name, operations, plan, samples\)/);
  assert.match(source, /sampleCase\(0, "clock-now", 4096, BROWSER_CLOCK_NOW_BOUNDARY_PLAN, samples\)/);
  assert.match(source, /sampleCase\(1, "buffered-recv", 4096, BROWSER_BUFFERED_RECV_BOUNDARY_PLAN, samples\)/);
  assert.match(source, /sampleCase\(3, "idle-deadline", 16, STANDARD_BOUNDARY_PLAN, samples\)/);
  assert.match(source, /const candidates = \[\];/);
  assert.match(source, /for \(const order of plan\.order\)/);
  assert.match(source, /if \(minimumArmNs >= minimumBatchNs\) break;/);
  assert.match(source, /for \(let pair = 0; pair < plan\.pairCount; pair\+\+\)/);
  assert.match(source, /calibration: pair === 0 \? calibration : null/);
  const abbaSchedule = source.slice(source.indexOf("const candidates = []"));
  assert.ok(abbaSchedule.indexOf("const calibration =") < abbaSchedule.indexOf("for (let pair"));
});

test("Browser clock-now 与 buffered-recv 独立执行 ABBA 校准和 1024 次正式 batch，其他 case 不变", () => {
  const source = readFileSync(new URL("./libos-boundary-worker.mjs", import.meta.url), "utf8");
  const start = source.indexOf("const STANDARD_BOUNDARY_PLAN =");
  const end = source.indexOf("const samples = [];", start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const batch = (caseId, facade, operations) => {
    calls.push({ caseId, facade, operations });
    return operations >= (caseId === 0 ? 8192 : 4096) ? 2_000_000 : 1_000_000;
  };
  const { sampleCase, BROWSER_BUFFERED_RECV_BOUNDARY_PLAN: bufferedPlan } = new Function("batch", "observedResolutionNs",
    `${source.slice(start, end)}\nreturn { sampleCase, BROWSER_BUFFERED_RECV_BOUNDARY_PLAN };`)(batch, 1);
  const rows = [];
  sampleCase(0, "clock-now", 4096, browserClockPlan, rows);
  assert.equal(calls.length, 16 + 512 * 2);
  const abbaFacades = [0, 1, 1, 0, 1, 0, 0, 1];
  assert.deepEqual(calls.slice(0, 8).map(({ facade }) => facade), abbaFacades);
  assert.deepEqual(calls.slice(8, 16).map(({ facade }) => facade), abbaFacades);
  assert.deepEqual(calls.slice(16, 24).map(({ facade }) => facade), abbaFacades);
  assert.ok(calls.slice(0, 8).every(({ operations }) => operations === 4096));
  assert.ok(calls.slice(8).every(({ operations }) => operations === 8192));
  assert.equal(boundary.validateBrowserClockNowSamples(rows).calibration.candidates.length, 2);
  assert.equal(calls.filter(({ facade }) => facade === 0).length, 520);
  assert.equal(calls.filter(({ facade }) => facade === 1).length, 520);
  assert.equal(rows.filter((row) => row.order === "direct-facade").length, 256);
  assert.equal(rows.filter((row) => row.order === "facade-direct").length, 256);
  calls.length = 0;
  sampleCase(1, "buffered-recv", 4096, bufferedPlan, rows);
  assert.equal(calls.length, 8 + 512 * 2);
  assert.deepEqual(calls.slice(0, 8).map(({ facade }) => facade), abbaFacades);
  assert.deepEqual(calls.slice(8, 16).map(({ facade }) => facade), abbaFacades);
  assert.ok(calls.every(({ operations }) => operations === 4096));
  const bufferedRows = rows.slice(-512);
  assert.equal(boundary.validateBrowserBufferedRecvSamples(bufferedRows).calibration.candidates.length, 1);
  assert.deepEqual(bufferedRows.slice(0, 4).map((row) => row.order), bufferedPlan.order);
  assert.equal(bufferedRows.filter((row) => row.order === "direct-facade").length, 256);
  assert.equal(bufferedRows.filter((row) => row.order === "facade-direct").length, 256);
  assert.equal(bufferedRows.filter((row) => row.calibration !== null).length, 1);
});

test("多段计时累计每一段量化裕量", () => {
  const segmented = samples(20_000, 20_010).map((row) => ({ ...row, segments: 5 }));
  const report = summarizeBoundarySamples(segmented, 1);
  assert.equal(report.segmentsPerArm, 5);
  assert.equal(report.timerGuardNsPerOperation, 0.1);
  assert.throws(() => summarizeBoundarySamples(segmented.map((row, index) => ({
    ...row, segments: index === 1 ? 6 : 5,
  })), 1), /段数/);
});

test("p95 只描述批均值分布，不宣称单次耗时的 p95", () => {
  const increasing = samples().map((pair, index) => ({
    ...pair,
    directNs: 2000 + index * 100,
    facadeNs: 2002 + index * 100,
  }));
  const report = summarizeBoundarySamples(increasing, 1);
  assert.equal(report.p95DirectBatchMeanNsPerOperation, 49);
  assert.equal(report.p95FacadeBatchMeanNsPerOperation, 49.02);
});

const policy = (name = "spawn-join") => ({
  schema: "libos-boundary-budget-v1",
  target: "native",
  cases: { [name]: { maxMedianDeltaNs: 10, maxMedianDeltaFraction: .1 } },
});
const evidence = (low, high, directMedian = 50) => ({
  medianDirectNsPerOperation: directMedian,
  resolutionAdjustedIntervalNsPerOperation: [low, high],
});

test("绝对和相对预算须同时满足，量化调整后的区间须完整落在预算内", () => {
  const operation = (low, high, median) => ({ "spawn-join": evidence(low, high, median) });
  assert.equal(evaluateBoundaryCosts(operation(2, 5, 50), "native", policy()).verdict, "pass");
  assert.equal(evaluateBoundaryCosts(operation(4, 6, 50), "native", policy()).verdict, "inconclusive");
  assert.equal(evaluateBoundaryCosts(operation(6, 9, 50), "native", policy()).verdict, "regression");
  const absoluteWins = evaluateBoundaryCosts(operation(11, 12, 500), "native", policy());
  assert.equal(absoluteWins.verdict, "regression");
  assert.equal(absoluteWins.cases["spawn-join"].limitNs, 10);
});

test("错误平台、缺项、额外预算或无效门槛不产生通过结论", () => {
  const operations = { "spawn-join": evidence(0, 2), "shutdown-wake": evidence(0, 2) };
  assert.throws(() => evaluateBoundaryCosts(operations, "browser", policy()), /匹配本次平台/);
  assert.throws(() => evaluateBoundaryCosts(operations, "native", policy()), /覆盖所有且仅覆盖/);
  const extra = policy();
  extra.cases["shutdown-wake"] = { maxMedianDeltaNs: 1, maxMedianDeltaFraction: -1 };
  assert.throws(() => evaluateBoundaryCosts(operations, "native", extra), /无效阈值/);
  assert.throws(() => evaluateBoundaryCosts({ "spawn-join": evidence(3, 1) }, "native", policy()), /无效配对区间/);
  assert.throws(() => evaluateBoundaryCosts({}, "native", policy()), /没有可判定操作/);
});
