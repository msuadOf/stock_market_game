#!/usr/bin/env node
// 同源码树端到端采集器：对同一份源码树依次运行 Native Server 与 Browser WASM 产品实验，
// 产出两份 libos-performance-receipt-v1 收据，交给 libos-end-to-end-performance.mjs 判定。
// 本文件只采集，不判定：不读取预算、不写 comparison，判定由判定器完成。
// 必须在进程外长验收监督器与 taskset 下运行（见 scripts/performance/README.md）。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { arch, release } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";

import { runLibosProductExperiment } from "../libos-product-parity.mjs";
import { readWasmPackageMetadata } from "../wasm-package-capability.mjs";
import {
  nativeSource, TARGET_FEATURES, TOOLCHAIN, validateBrowserBuildReceipt,
  validateBuildArguments, validateNativeBuildReceipt,
} from "./libos-build-end-to-end.mjs";
import { exactJson, identity, parseCpuSet, sha } from "./libos-collect-performance.mjs";
import { measuredAuthority, resolvePerformanceWindow } from "./libos-performance-window.mjs";

// 周五 8 tick 预热、52 tick bridge，周一至周四四个完整交易日测量 240 tick。
const TICKS_PER_DAY = 60;
const WARMUP_TICKS = 8;
const BRIDGE_TICKS = 52;
const MEASURED_TICKS = 240;
const MEASURED_TRADING_DAYS = 4;
const MEASUREMENT_START_TICK = 60;
const MEASUREMENT_END_TICK = 300;
const PERFORMANCE_WINDOW = Object.freeze(resolvePerformanceWindow({
  ticksPerDay: TICKS_PER_DAY, warmupTicks: WARMUP_TICKS, bridgeTicks: BRIDGE_TICKS,
  measurementStartTick: MEASUREMENT_START_TICK, measuredTicks: MEASURED_TICKS,
  measuredTradingDays: MEASURED_TRADING_DAYS, measurementEndTick: MEASUREMENT_END_TICK,
}));
// 配对数固定为 3 对奇数，便于取中位数（ws5 §5）；每对内两侧顺序交错，降低时序偏置。
const PAIRS = Object.freeze([
  Object.freeze({ pairId: "pair-1", order: Object.freeze(["native", "browser"]) }),
  Object.freeze({ pairId: "pair-2", order: Object.freeze(["browser", "native"]) }),
  Object.freeze({ pairId: "pair-3", order: Object.freeze(["native", "browser"]) }),
]);
const REQUIRED_CPU_COUNT = 4; // GitHub-hosted ubuntu-24.04 runner 的 4 vCPU 合同
const CONTRACT = "free-restart";
// 两端显式 Cargo features 按真实构建记录；判定器分别核对目标锁定集合。
const SIDE_FEATURES = TARGET_FEATURES;
const SIDE_HOST = Object.freeze({ native: "native-server-api-ws", browser: "browser-worker-shared-wasm" });
const SHARED_PROVENANCE_KEYS = Object.freeze(["sourceSha", "sourceTreeSha256", "lockSha256"]);
const ARG_FLAGS = new Map([
  ["--source-root", "sourceRoot"],
  ["--native-server", "nativeServer"],
  ["--browser-executable", "browserExecutable"],
  ["--output", "output"],
]);
const COLLECTOR_SOURCES = Object.freeze([
  "../libos-product-parity.mjs",
  "./libos-performance-window.mjs",
  "./libos-collect-end-to-end.mjs",
  "./libos-collect-performance.mjs",
  "./libos-build-end-to-end.mjs",
]);

/** 返回三对采集计划；顺序为 native/browser 交错，pairId 唯一。 */
export function planPairs() {
  return PAIRS.map(({ pairId, order }) => ({ pairId, order: [...order] }));
}

/** 解析命令行：只接受四个已知参数各一次，且全部为绝对路径；未知、重复、缺失或相对路径均显式报错。 */
export function parseArgs(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const key = ARG_FLAGS.get(flag);
    assert.ok(key !== undefined, `未知参数：${flag}`);
    assert.ok(!Object.hasOwn(values, key), `参数重复：${flag}`);
    const value = argv[i + 1];
    assert.ok(value !== undefined && !value.startsWith("--"), `缺少参数值：${flag}`);
    assert.ok(path.isAbsolute(value), `参数必须是绝对路径：${flag}`);
    values[key] = value;
  }
  for (const [flag, key] of ARG_FLAGS) {
    assert.ok(Object.hasOwn(values, key), `缺少必需参数：${flag}`);
  }
  return values;
}

/** 校验 CPU 亲和集恰好 4 个逻辑 CPU（GitHub-hosted ubuntu-24.04），返回 CPU 列表与原始 Cpus_allowed_list 行。 */
export function validateCpuSet(text) {
  const cpuSet = parseCpuSet(text);
  assert.equal(cpuSet.length, REQUIRED_CPU_COUNT, `必须恰好绑定 ${REQUIRED_CPU_COUNT} 个逻辑 CPU，实际为 ${cpuSet.length}`);
  return { cpuSet, line: text.match(/^Cpus_allowed_list:.*$/mu)[0] };
}

/** 把 rustc --version --verbose 的原文压成单行：只保留 rustc / commit-hash / host 三行，并按 ';' 连接。 */
export function normalizeToolchain(raw) {
  const lines = raw.split("\n").filter((line) => /^(rustc |commit-hash: |host: )/u.test(line));
  assert.equal(lines.length, 3, "rustc --version --verbose 输出缺少 rustc、commit-hash 或 host 行");
  return lines.join(";");
}

/** 源码根必须是 git 仓库根目录（否则 identity 会把上级仓库误当作源码树）；随后计算源码身份。 */
export async function checkSourceRoot(root) {
  const real = await realpath(root);
  const top = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  assert.equal(await realpath(top), real, "--source-root 必须是 git 仓库根目录");
  return identity(root);
}

async function readToolchainDefault(root) {
  return execFileSync("rustc", [`+${TOOLCHAIN}`, "--version", "--verbose"],
    { cwd: root, encoding: "utf8" });
}

async function readBuildsDefault({ sourceRoot, nativeServer }, serverSha256) {
  const native = JSON.parse(await readFile(`${nativeServer}.libos-build.json`, "utf8"));
  const browserDirectory = path.join(sourceRoot, "apps/web/wasm-pkg");
  const browser = JSON.parse(await readFile(path.join(browserDirectory, ".libos-build.json"), "utf8"));
  const metadata = await readWasmPackageMetadata(browserDirectory);
  const currentNativeSource = await nativeSource(sourceRoot);
  validateNativeBuildReceipt(sourceRoot, native, currentNativeSource, serverSha256);
  validateBrowserBuildReceipt(sourceRoot, browser, metadata, metadata.provenance.sourceSha256);
  validateBuildArguments(sourceRoot, native, browser);
  assert.equal(normalizeToolchain(native.rustc), normalizeToolchain(browser.rustc), "两端构建工具链不一致");
  return { native, browser, toolchain: { native: native.rustc, browser: browser.rustc } };
}

async function writeJson(output, name, value) {
  await writeFile(path.join(output, name + ".json"), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
}

async function assertAbsent(target) {
  try {
    await stat(target);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error("输出目录已存在，拒绝覆盖：" + target);
}

const defaultDeps = Object.freeze({
  readAffinity: () => readFile("/proc/self/status", "utf8"),
  readBootId: () => readFile("/proc/sys/kernel/random/boot_id", "utf8"),
  identity: checkSourceRoot,
  readToolchain: readToolchainDefault,
  readBuilds: readBuildsDefault,
  readLoad: async () => {
    const load = (await readFile("/proc/loadavg", "utf8")).trim();
    return { at: new Date().toISOString(), load };
  },
  runExperiment: runLibosProductExperiment,
  stdout: (text) => process.stdout.write(text + "\n"),
  stderr: (text) => process.stderr.write(text + "\n"),
});

async function main(argv, deps) {
  const args = parseArgs(argv);
  assert.equal(process.platform, "linux", "当前采集器仅支持 Linux");
  await assertAbsent(args.output);
  const { cpuSet, line: affinityLine } = validateCpuSet(await deps.readAffinity());
  const start = await deps.identity(args.sourceRoot);
  assert.match(start.sourceSha, /^[0-9a-f]{40}$/u, "源码提交必须是 40 位 HEAD");
  const nativeServerBytes = await readFile(args.nativeServer);
  const serverSha256 = sha(nativeServerBytes);
  assert.ok((await stat(args.browserExecutable)).isFile(), "--browser-executable 必须是普通文件");
  const builds = await deps.readBuilds({ sourceRoot: args.sourceRoot, nativeServer: args.nativeServer }, serverSha256);
  const rawToolchain = {
    native: await deps.readToolchain(args.sourceRoot, "native"),
    browser: await deps.readToolchain(args.sourceRoot, "browser"),
  };
  const toolchain = { native: normalizeToolchain(rawToolchain.native), browser: normalizeToolchain(rawToolchain.browser) };
  assert.equal(toolchain.native, toolchain.browser, "两侧构建工具链不一致");
  assert.equal(toolchain.native, normalizeToolchain(builds.toolchain.native), "Native 运行工具链与构建收据不一致");
  assert.equal(toolchain.browser, normalizeToolchain(builds.toolchain.browser), "Browser 运行工具链与构建收据不一致");
  const batchId = randomUUID();
  const machineId = sha(await deps.readBootId());
  const sources = await Promise.all(COLLECTOR_SOURCES.map((name) => readFile(new URL(name, import.meta.url))));
  const shared = {
    platform: "linux-" + arch() + " " + release(),
    machineId,
    executionVersion: sha(exactJson(sources.map(sha))),
    profile: "release",
    cpuSet,
    workerCount: 3, // 业务 runtime topology：1 Group + 2 Desk；不是进程/Worker 总数
    warmupTicks: WARMUP_TICKS,
    measuredTicks: MEASURED_TICKS,
  };
  await mkdir(args.output);
  const serialRuns = PAIRS.length * 2;
  const reports = {};
  const observations = [];
  const sideRunners = {
    native: () => ({ mode: "native", sourceRoot: args.sourceRoot, serverBin: args.nativeServer,
      window: PERFORMANCE_WINDOW, expectedGroups: 1, contract: CONTRACT }),
    browser: () => ({ mode: "browser", sourceRoot: args.sourceRoot, browserExecutable: args.browserExecutable,
      window: PERFORMANCE_WINDOW, expectedGroups: 1, contract: CONTRACT }),
  };
  for (const { pairId, order } of PAIRS) {
    for (const side of order) {
      try {
        const loadBefore = await deps.readLoad();
        const run = await deps.runExperiment(sideRunners[side]());
        const loadAfter = await deps.readLoad();
        if (side === "native") {
          assert.equal(run.artifact.nativeSha256, serverSha256, "Native 制品在测量中变化");
        } else {
          assert.equal(run.artifact.wasmSha256, builds.browser.wasmSha256, "Browser WASM 在测量中变化");
          assert.equal(run.artifact.glueSha256, builds.browser.glueSha256, "Browser glue 在测量中变化");
        }
        const measured = measuredAuthority(run.witness, { ...PERFORMANCE_WINDOW, activeGroups: 1 });
        const metrics = run.witness.metrics;
        for (const name of ["elapsedNs", "cpuNs", "memoryPeak", "startupNs", "shutdownNs"]) {
          assert.ok(Number.isSafeInteger(metrics[name]) && metrics[name] > 0, "性能窗口观测缺失或分辨率不足：" + name);
        }
        assert.equal(metrics.tickNs.length, MEASURED_TICKS, "实际 tick 计时样本数与测量窗不符");
        const sample = {
          pairId,
          measurementId: `${batchId}/${randomUUID()}`,
          elapsedNs: metrics.elapsedNs,
          cpuNs: metrics.cpuNs,
          cpuByProcess: metrics.cpuByProcess,
          memoryPeak: metrics.memoryPeak,
          startupNs: metrics.startupNs,
          shutdownNs: metrics.shutdownNs,
          tickNs: metrics.tickNs,
          authority: {
            ...measured.summary,
            factsSha256: sha(exactJson(measured.facts)),
            readyReceiptSha256: sha(exactJson(measured.receiptWitness)),
          },
        };
        const artifactSha256 = side === "native"
          ? run.artifact.nativeSha256
          : sha(exactJson({ wasm: run.artifact.wasmSha256, glue: run.artifact.glueSha256 }));
        const config = {
          schema: "libos-performance-receipt-v1",
          sourceSha: start.sourceSha,
          sourceTreeSha256: start.sourceTreeSha256,
          lockSha256: start.lockSha256,
          artifactSha256,
          context: {
            target: side,
            ...shared,
            host: SIDE_HOST[side],
            hostVersion: run.hostVersion,
            toolchain: toolchain[side],
            features: [...SIDE_FEATURES[side]],
            workloadSha256: run.fixtureSha256,
          },
        };
        if (reports[side] === undefined) {
          reports[side] = { config, samples: [] };
        } else {
          assert.deepEqual(reports[side].config, config, "制品或采集上下文在配对测量中变化");
        }
        reports[side].samples.push(sample);
        const observation = { side, pairId, loadBefore, loadAfter };
        if (metrics.publicationWaitNs !== undefined) {
          assert.ok(Number.isSafeInteger(metrics.publicationWaitNs) && metrics.publicationWaitNs >= 0 &&
            metrics.publicationWaitNs <= metrics.elapsedNs, "宿主发布等待观测无效");
          observation.publicationWaitNs = metrics.publicationWaitNs;
        }
        observations.push(observation);
        await writeJson(args.output, `${side}-${pairId}-evidence`, {
          artifact: run.artifact,
          sample,
          facts: measured.facts,
          receiptWitness: measured.receiptWitness,
          witness: run.witness,
          observation,
          parameters: {
            side, pairId, ...PERFORMANCE_WINDOW,
            expectedGroups: 1, contract: CONTRACT, serialRuns,
            toolchain: toolchain[side], features: [...SIDE_FEATURES[side]],
          },
        });
        deps.stdout(`已完成 ${side} ${pairId}`);
      } catch (error) {
        throw new Error(`${side} ${pairId} 失败，停止后续运行：${error.message}`, { cause: error });
      }
    }
  }
  const end = await deps.identity(args.sourceRoot);
  for (const key of SHARED_PROVENANCE_KEYS) {
    assert.equal(end[key], start[key], `测量中源码树变化，拒绝写入收据：${key}`);
  }
  assert.notEqual(reports.native.config.artifactSha256, reports.browser.config.artifactSha256,
    "两侧制品摘要相同，不得作为 Native / Browser 两端比较");
  assert.equal(reports.native.config.context.toolchain, reports.browser.config.context.toolchain,
    "两端工具链不一致，拒绝发布收据");
  assert.deepEqual(reports.native.config.context.features, [...TARGET_FEATURES.native], "Native features 不匹配锁定构建");
  assert.deepEqual(reports.browser.config.context.features, [...TARGET_FEATURES.browser], "Browser features 不匹配锁定构建");
  for (const side of ["native", "browser"]) {
    await writeJson(args.output, side, { ...reports[side].config, samples: reports[side].samples });
  }
  await writeJson(args.output, "parameters", {
    batchId,
    workloadSha256: reports.native.config.context.workloadSha256,
    affinityLine,
    cpuSet,
    observations,
    buildArgs: { native: builds.native.args, browser: builds.browser.args },
    toolchain: {
      native: { raw: rawToolchain.native, normalized: toolchain.native },
      browser: { raw: rawToolchain.browser, normalized: toolchain.browser },
    },
    hostVersion: { native: reports.native.config.context.hostVersion, browser: reports.browser.config.context.hostVersion },
    concurrency: {
      ...PERFORMANCE_WINDOW, expectedGroups: 1,
      serialRuns, workerCount: 3, workerCountNote: "业务 runtime topology：1 Group + 2 Desk；不是进程/Worker 总数",
    },
    source: { sourceRoot: args.sourceRoot, sourceSha: start.sourceSha, sourceTreeSha256: start.sourceTreeSha256,
      lockSha256: start.lockSha256, clean: start.clean },
    serverSha256,
    browserExecutable: args.browserExecutable,
  });
  deps.stdout(`收据已写出：${args.output}`);
}

/** 入口包装：成功返回 0；任何失败以中文说明写入 stderr 并返回 2。 */
export async function runCli(argv, deps = defaultDeps) {
  try {
    await main(argv, deps);
    return 0;
  } catch (error) {
    const details = error instanceof Error && (error.cause !== undefined || error.code !== undefined)
      ? inspect(error, { depth: null, colors: false })
      : (error instanceof Error ? error.message : String(error));
    deps.stderr("LibOS 端到端采集失败：" + details);
    return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await runCli(process.argv.slice(2));
}
