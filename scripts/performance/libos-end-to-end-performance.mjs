// 端到端口径判定器：同一份源码树下，Native Server API/WS 与浏览器 shared-memory
// WASM Worker 的真实产品实验收据（libos-performance-receipt-v1）按各宿主绝对 CPU/tick
// 与跨端吞吐/延迟线判定。CPU/tick 跨宿主 rise 仅作诊断，不参与 pass/fail。
// 与 libos-paired-performance.mjs 的分工：那个工具只做**同目标**回归配对
// （baseline vs candidate）；本工具只回答「两端是否满足端到端预算」，互不替代。
// 预算必须先于采样写好，且必须显式提供；没有预算时拒绝给出任何通过结论。
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { TARGET_FEATURES } from "./libos-end-to-end-contract.mjs";
import {
  libosReceiptMetrics, validateLibosMeasurementBatch, validateLibosReceipt,
} from "./libos-paired-performance.mjs";

const BUDGET_SCHEMA = "libos-end-to-end-budget-v2";
const COMPARISON_SCHEMA = "libos-end-to-end-comparison-v2";
const HOSTS = new Map([["native", "native-server-api-ws"], ["browser", "browser-worker-shared-wasm"]]);
const MEMORY_UNITS = new Map([["native", "rss-bytes"], ["browser", "wasm-pages"]]);
// 端到端只判定游戏循环口径：吞吐、每 tick 延迟中位数与 p95、每 tick CPU。
// 内存单位（RSS 字节 vs 共享 WASM 页）与启动/收尾的结构性差异不可比，
// 因此预算里出现这些门一律拒绝，不允许把不可比指标混进通过结论。
const GATES = {
  throughputLossPct: ["throughput", -1],
  p50RisePct: ["p50Ns", 1],
  p95RisePct: ["p95Ns", 1],
  nativeCpuPerTickMaxNs: ["cpuPerTickNs", "native"],
  browserCpuPerTickMaxNs: ["cpuPerTickNs", "browser"],
};
const SHARED_CONTEXT_KEYS = ["platform", "machineId", "toolchain", "profile",
  "cpuSet", "workerCount", "workloadSha256", "warmupTicks", "measuredTicks", "executionVersion"];
const SHARED_PROVENANCE_KEYS = new Map([
  ["sourceSha", "源码提交"],
  ["sourceTreeSha256", "源码树摘要"],
  ["lockSha256", "锁文件摘要"],
]);

function fail(field, reason) {
  throw new Error(`${field}: ${reason}`);
}

function exactKeys(value, keys, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) {
    fail(label, `预算必须且只接受门槛字段 ${keys.join(", ")}`);
  }
}

function nearestRank(sorted, quantile) {
  return sorted[Math.ceil(sorted.length * quantile) - 1];
}

/** 预算必须显式提供、schema 确定、门集合与方向一致；不接受从样本倒推的默认值。 */
export function validateEndToEndBudget(budget) {
  if (budget === undefined) fail("budget", "缺少端到端预算：无预算时不得给出通过结论");
  exactKeys(budget, ["schema", "gates"], "budget");
  if (budget.schema !== BUDGET_SCHEMA) fail("budget.schema", `预算 schema 必须是 ${BUDGET_SCHEMA}`);
  exactKeys(budget.gates, Object.keys(GATES), "budget.gates");
  for (const [gate, value] of Object.entries(budget.gates)) {
    const absoluteCpu = gate.endsWith("CpuPerTickMaxNs");
    if (!Number.isFinite(value) || (absoluteCpu ? !Number.isSafeInteger(value) || value <= 0 : value < 0 || value > 100)) {
      fail(`budget.gates.${gate}`, absoluteCpu ? "门槛必须是正整数纳秒/tick" : "门槛必须是 0 到 100 之间的有限百分数");
    }
  }
  return budget;
}

function validateReceipt(value, target, measurementIds) {
  const label = target === "native" ? "native" : "browser";
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(label, "测量文件不是 JSON 对象");
  if (value.context?.target !== target) fail(`${label}.context.target`, `端到端口径要求该侧 target 为 ${target}`);
  return { pairs: validateLibosReceipt(value, label, measurementIds), receipt: value, label };
}

function validatePairingConditions(native, browser) {
  for (const [side, receipt] of [["native", native], ["browser", browser]]) {
    if (!isDeepStrictEqual(receipt.receipt.context.features, TARGET_FEATURES[side])) {
      fail(`${side}.context.features`, `features 必须匹配该目标锁定构建 ${JSON.stringify(TARGET_FEATURES[side])}`);
    }
  }
  for (const key of SHARED_CONTEXT_KEYS) {
    if (!isDeepStrictEqual(native.receipt.context[key], browser.receipt.context[key])) {
      fail(`context.${key}`, `两端${key}不一致；端到端口径只比较同一机器、同一亲和集、同一工作负载与同一执行版本`);
    }
  }
  // hostVersion 记录两侧宿主运行时版本（Node 版本 vs Chromium 版本），天然不同，不参与相等判定。
  for (const [key, label] of SHARED_PROVENANCE_KEYS) {
    if (native.receipt[key] !== browser.receipt[key]) fail(key, `两端${label}不一致；不得用不同源码冒充同一实现的两端表现`);
  }
  if (native.receipt.artifactSha256 === browser.receipt.artifactSha256) {
    fail("artifactSha256", "两端制品摘要不得相同：必须分别记录 Native 可执行制品与浏览器 WASM 产物");
  }
  if (native.pairs.size !== browser.pairs.size) fail("samples", "两端配对数量不一致");
}

export function compareLibosEndToEndPerformance(nativeReceipt, browserReceipt, budget) {
  const limits = validateEndToEndBudget(budget);
  const measurementIds = new Set();
  const native = validateReceipt(nativeReceipt, "native", measurementIds);
  const browser = validateReceipt(browserReceipt, "browser", measurementIds);
  const nativeBatchId = validateLibosMeasurementBatch(native.pairs, "native");
  const browserBatchId = validateLibosMeasurementBatch(browser.pairs, "browser");
  if (nativeBatchId !== browserBatchId) fail("batchId", "Native 与 Browser 的批次标识不一致");
  validatePairingConditions(native, browser);
  const pairs = [...native.pairs].map(([pairId, a]) => {
    const b = browser.pairs.get(pairId);
    if (!b) fail(`pair.${pairId}`, "缺少同条件的浏览器配对");
    if (!isDeepStrictEqual(a.authority, b.authority)) {
      fail(`pair.${pairId}.authority`, "受理轨迹或提交事实不一致；不比较不同业务执行的性能");
    }
    const base = libosReceiptMetrics(a);
    const next = libosReceiptMetrics(b);
    const regressionPct = Object.fromEntries(Object.entries(GATES).filter(([, [, side]]) =>
      typeof side === "number").map(([gate, [metric, side]]) => {
      const change = 100 * side * (next[metric] - base[metric]) / base[metric];
      // 归一化 -0：等价实现必须报 0，不能把负零当成"有方向的变化"。
      return [gate, change === 0 ? 0 : change];
    }));
    const cpuPerTickNs = { native: base.cpuPerTickNs, browser: next.cpuPerTickNs };
    const cpuRiseDiagnostic = { asserted: false,
      pct: 100 * (next.cpuPerTickNs - base.cpuPerTickNs) / base.cpuPerTickNs };
    return { pairId, native: base, browser: next, authority: a.authority, regressionPct,
      cpuPerTickNs, cpuRiseDiagnostic };
  });
  const medianRegressionPct = Object.fromEntries(Object.entries(GATES).map(([gate, [metric, side]]) => [
    gate, nearestRank(pairs.map((pair) => typeof side === "number" ? pair.regressionPct[gate]
      : pair[side][metric]).sort((x, y) => x - y), 0.50),
  ]));
  const failures = Object.entries(medianRegressionPct)
    .filter(([gate, observed]) => observed > limits.gates[gate])
    .map(([gate, observed]) => ({ gate, observed, limit: limits.gates[gate] }));
  const cpuRiseDiagnostic = { asserted: false,
    medianPct: nearestRank(pairs.map((pair) => pair.cpuRiseDiagnostic.pct).sort((x, y) => x - y), 0.50) };
  return {
    schema: COMPARISON_SCHEMA,
    hosts: Object.fromEntries(HOSTS),
    memoryUnits: Object.fromEntries(MEMORY_UNITS),
    context: Object.fromEntries(SHARED_CONTEXT_KEYS.map((key) => [key, native.receipt.context[key]])),
    hostVersions: { native: native.receipt.context.hostVersion, browser: browser.receipt.context.hostVersion },
    native: { sourceSha: native.receipt.sourceSha, sourceTreeSha256: native.receipt.sourceTreeSha256,
      lockSha256: native.receipt.lockSha256, artifactSha256: native.receipt.artifactSha256 },
    browser: { sourceSha: browser.receipt.sourceSha, sourceTreeSha256: browser.receipt.sourceTreeSha256,
      lockSha256: browser.receipt.lockSha256, artifactSha256: browser.receipt.artifactSha256 },
    budget: limits, pairs, medianRegressionPct, cpuRiseDiagnostic, failures,
    pass: failures.length === 0,
  };
}

function readJson(filename, maxBytes) {
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > maxBytes) {
      fail(filename, `只读取非空普通文件，且不得超过 ${maxBytes} 字节`);
    }
    const bytes = Buffer.alloc(stat.size);
    let total = 0;
    while (total < bytes.length) {
      const count = readSync(fd, bytes, total, bytes.length - total, null);
      if (count === 0) fail(filename, "读取期间测量文件截断");
      total += count;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0) fail(filename, "读取期间测量文件增长");
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch (error) {
      throw new Error(`${filename}: 测量文件不是合法 UTF-8 JSON`, { cause: error });
    }
  } finally {
    closeSync(fd);
  }
}

function main(args) {
  if (args.length !== 3) {
    fail("usage", "libos-end-to-end-performance.mjs <native.json> <browser.json> <budget.json>；预算必须显式提供");
  }
  const report = compareLibosEndToEndPerformance(readJson(args[0], 32 * 1024 * 1024),
    readJson(args[1], 32 * 1024 * 1024), readJson(args[2], 4096));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.pass ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`LibOS 端到端性能不可判定：${error.message}`);
    process.exitCode = 2;
  }
}
