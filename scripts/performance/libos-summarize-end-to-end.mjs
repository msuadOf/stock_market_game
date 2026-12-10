#!/usr/bin/env node
import assert from "node:assert/strict";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { TARGET_FEATURES } from "./libos-end-to-end-contract.mjs";
import { libosReceiptMetrics, validateLibosReceipt } from "./libos-paired-performance.mjs";

const BANNER = "烟测汇总：跨端性能仅供观察";
const UUID_V4 = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const MEASUREMENT_ID = new RegExp(`^(${UUID_V4})/${UUID_V4}$`, "u");
const SHARED_PROVENANCE = ["sourceSha", "sourceTreeSha256", "lockSha256"];
const SHARED_CONTEXT = ["platform", "machineId", "executionVersion", "profile", "toolchain", "cpuSet", "workerCount",
  "workloadSha256", "warmupTicks", "measuredTicks"];
const METRICS = {
  p50Ns: ["tickNs p50", "ns"],
  p95Ns: ["tickNs p95", "ns"],
  throughput: ["吞吐", "tick/s"],
  elapsedNs: ["elapsedNs", "ns"],
  startupNs: ["startupNs", "ns"],
  cpuNs: ["cpuNs", "ns"],
  cpuPerTickNs: ["CPU/tick", "ns"],
};

function readPairs(receipt, side, measurementIds) {
  assert.equal(receipt?.context?.target, side, `${side}.context.target 必须为 ${side}`);
  const pairs = validateLibosReceipt(receipt, side, measurementIds);
  assert.equal(pairs.size, 3, `${side}.samples 必须恰好包含 3 对烟测样本`);
  return pairs;
}

class ReceiptInputError extends Error {
  constructor(code, field, message) {
    super(message);
    this.code = code;
    this.field = field;
  }
}

function readBatchId(pairs, side) {
  let batchId;
  for (const [pairId, { measurementId }] of pairs) {
    const field = `${side}.samples.${pairId}.measurementId`;
    if (!measurementId.includes("/")) {
      throw new ReceiptInputError("BATCH_ID_MISSING", field, `${field} 缺少批次标识`);
    }
    const match = MEASUREMENT_ID.exec(measurementId);
    if (match === null) {
      throw new ReceiptInputError("BATCH_ID_INVALID", field, `${field} 的批次标识或测量标识格式不合法`);
    }
    if (batchId !== undefined && batchId !== match[1]) {
      throw new ReceiptInputError("BATCH_ID_MISMATCH", "batchId", `${field} 与同侧其他样本的批次标识不一致`);
    }
    batchId = match[1];
  }
  return batchId;
}

function validateSharedFields(native, browser, keys, prefix) {
  for (const key of keys) {
    if (!isDeepStrictEqual(native[key], browser[key])) {
      const field = prefix + key;
      throw new ReceiptInputError("BATCH_FIELD_MISMATCH", field, `Native 与 Browser 的 ${field} 不一致`);
    }
  }
}

function summarizeSide(pairs) {
  const runs = [...pairs].map(([pairId, sample]) => {
    const { p50Ns, p95Ns, throughput, elapsedNs, startupNs, cpuNs, cpuByProcess, cpuPerTickNs } =
      libosReceiptMetrics(sample);
    return { pairId, p50Ns, p95Ns, throughput, elapsedNs, startupNs, cpuNs, cpuByProcess, cpuPerTickNs };
  });
  const median = Object.fromEntries(Object.keys(METRICS).map((key) => [
    key, runs.map((run) => run[key]).sort((a, b) => a - b)[1],
  ]));
  const mean = runs.reduce((sum, { throughput }) => sum + throughput, 0) / runs.length;
  const squaredDeviation = runs.reduce((sum, { throughput }) => sum + (throughput - mean) ** 2, 0);
  const throughputCvPct = 100 * Math.sqrt(squaredDeviation / (runs.length - 1)) / mean;
  return { runs, median, throughputCvPct };
}

export function summarizeEndToEnd(nativeReceipt, browserReceipt) {
  const measurementIds = new Set();
  const nativePairs = readPairs(nativeReceipt, "native", measurementIds);
  const browserPairs = readPairs(browserReceipt, "browser", measurementIds);
  if (readBatchId(nativePairs, "native") !== readBatchId(browserPairs, "browser")) {
    throw new ReceiptInputError("BATCH_ID_MISMATCH", "batchId", "Native 与 Browser 的批次标识不一致");
  }
  validateSharedFields(nativeReceipt, browserReceipt, SHARED_PROVENANCE, "");
  validateSharedFields(nativeReceipt.context, browserReceipt.context, SHARED_CONTEXT, "context.");
  for (const [side, receipt] of [["native", nativeReceipt], ["browser", browserReceipt]]) {
    if (!isDeepStrictEqual(receipt.context.features, TARGET_FEATURES[side])) {
      throw new ReceiptInputError("TARGET_FEATURES_MISMATCH", `${side}.context.features`,
        `${side}.context.features 不匹配目标锁定构建`);
    }
  }
  if (nativeReceipt.artifactSha256 === browserReceipt.artifactSha256) {
    throw new ReceiptInputError("ARTIFACT_IDENTITY_INVALID", "artifactSha256",
      "Native 与 Browser 的 artifactSha256 不得相同");
  }
  for (const [pairId, nativeSample] of nativePairs) {
    const browserSample = browserPairs.get(pairId);
    assert.ok(browserSample, `browser.samples 缺少配对 ${pairId}`);
    if (!isDeepStrictEqual(nativeSample.authority, browserSample.authority)) {
      const field = Object.keys(nativeSample.authority).find((key) =>
        !isDeepStrictEqual(nativeSample.authority[key], browserSample.authority[key]));
      const label = `samples.${pairId}.authority.${field}`;
      throw new ReceiptInputError("BATCH_FIELD_MISMATCH", label,
        `${label} 不一致；不比较不同业务执行的性能`);
    }
  }
  const native = summarizeSide(nativePairs);
  const browser = summarizeSide(browserPairs);
  const browserRelativePct = Object.fromEntries(Object.keys(METRICS).map((key) => {
    const pct = (browser.median[key] / native.median[key] - 1) * 100;
    // CPU/tick 跨宿主 rise 只作诊断，不参与通过或失败判定。
    return [key, key === "cpuPerTickNs" ? { pct, asserted: false } : pct];
  }));
  return { banner: BANNER, native, browser, browserRelativePct };
}

function formatText(summary) {
  const formatMetrics = (values) => Object.entries(METRICS).map(([key, [label, unit]]) =>
    `${label} ${key === "throughput" ? values[key].toFixed(2) : values[key]} ${unit}`).join("，");
  const lines = [summary.banner];
  for (const [label, side] of [["Native", summary.native], ["Browser", summary.browser]]) {
    for (const run of side.runs) lines.push(`${label} ${run.pairId}  ${formatMetrics(run)}`);
    lines.push(`${label} 三对中位数  ${formatMetrics(side.median)}，吞吐 CV ${side.throughputCvPct.toFixed(2)}%`);
  }
  const relative = Object.entries(METRICS).map(([key, [label]]) => {
    const value = summary.browserRelativePct[key];
    return key === "cpuPerTickNs"
      ? `${label} ${value.pct.toFixed(2)}%（诊断，asserted=false）`
      : `${label} ${value.toFixed(2)}%`;
  }).join("，");
  lines.push(`Browser 相对 Native  ${relative}`);
  return lines.join("\n") + "\n";
}

export function resolvePublishedReceiptPath(filename, field) {
  const resolved = realpathSync.native(filename);
  const directory = path.dirname(resolved);
  if (directory.split(path.sep).some((part) => /^(?:\.receipts-[A-Za-z0-9]{6}|\.rolledback-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/u.test(part))) {
    throw new ReceiptInputError("UNPUBLISHED_RECEIPT_PATH", field,
      `${filename} 位于收据暂存或回滚目录，请使用已发布的收据文件`);
  }
  return resolved;
}

function readReceipt(filename) {
  const maxBytes = 32 * 1024 * 1024;
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    assert.ok(stat.isFile() && stat.size > 0 && stat.size <= maxBytes,
      `${filename} 须为非空普通文件，且大小不得超过 ${maxBytes} 字节`);
    const bytes = Buffer.alloc(stat.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const count = readSync(fd, bytes, total, bytes.length - total, null);
      if (count === 0) break;
      total += count;
    }
    assert.equal(total, stat.size, `${filename} 在读取期间大小改变`);
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, total)));
    } catch (error) {
      throw new Error(`${filename} 不是合法的 UTF-8 JSON：${error.message}`, { cause: error });
    }
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const args = process.argv.slice(2);
    assert.equal(args.length, 2, "用法：libos-summarize-end-to-end.mjs <native.json> <browser.json>");
    const native = resolvePublishedReceiptPath(args[0], "nativePath");
    const browser = resolvePublishedReceiptPath(args[1], "browserPath");
    const summary = summarizeEndToEnd(readReceipt(native), readReceipt(browser));
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    process.stderr.write(formatText(summary));
  } catch (error) {
    if (error instanceof ReceiptInputError) {
      const { code, field, message } = error;
      process.stderr.write(JSON.stringify({ code, field, message }) + "\n");
    } else {
      process.stderr.write(`LibOS 烟测汇总失败：${error.message}\n`);
    }
    process.exitCode = 2;
  }
}
