import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const repo = process.cwd();
const out = path.join(repo, "agents/libos-closure-20261204/ws1m");
const read = name => readFileSync(path.join(out, name), "utf8").trim();
const sha = file => createHash("sha256").update(readFileSync(path.join(repo, file))).digest("hex");
const exits = [0, 1, 2, 3].map(shard => Number(read(`pal-semantics-shard-${shard}.exit`)));
const scenarios = [];
const shardSummaries = exits.map((exit, shard) => {
  const lines = readFileSync(path.join(out, `pal-semantics-shard-${shard}.log`), "utf8").trim().split("\n");
  const records = lines.flatMap(line => {
    try { return [JSON.parse(line)]; }
    catch { return []; }
  }).filter(record => Number.isInteger(record.test));
  scenarios.push(...records.map(record => ({ ...record, shard })));
  return { shard, exitCode: exit, scenarioCount: records.length, caseArguments: records.map(record => record.test), sinks: records.map(record => record.sink) };
});
const supervisor = JSON.parse(read("shard-supervisor.json"));
const reference = JSON.parse(readFileSync(path.join(repo, "agents/libos-closure-20261204/ws1i/pal-semantics-summary-final.json"), "utf8"));
const caseIds = [...new Set(scenarios.map(record => record.test))].sort((a, b) => a - b);
const sameCaseIds = JSON.stringify(caseIds) === JSON.stringify(reference.caseIds);
const buildExit = Number(read("build.exit"));
const sysrootSha = sha(".tmp/ws1m-pal-current/sysroot/lib/rustlib/src/rust/library/std/src/panicking.rs");
const expectedSysrootSha = "6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482";
const summary = {
  generatedAt: new Date().toISOString(),
  build: {
    exitCode: buildExit,
    startedAt: read("build-start-time.txt"),
    endedAt: read("build-end-time.txt"),
    command: "WASM_BINDGEN=/home/baiyifan/.cache/.wasm-pack/wasm-bindgen-c97badb92cad7f7c/wasm-bindgen CARGO_BUILD_JOBS=16 node scripts/run-long-validation.mjs 300000 -- sh packages/libos/tests/pal-browser/build.sh .tmp/ws1m-pal-current",
    wasmBindgenVersion: read("wasm-bindgen-version.txt"),
    cargoBuildJobs: 16,
    sysrootSha256: sysrootSha,
    expectedSysrootSha256: expectedSysrootSha,
    sysrootMatches: sysrootSha === expectedSysrootSha,
    wasmSha256: sha(".tmp/ws1m-pal-current/pkg/pal_browser_contract_bg.wasm"),
    jsSha256: sha(".tmp/ws1m-pal-current/pkg/pal_browser_contract.js"),
    artifact: ".tmp/ws1m-pal-current/pkg/pal_browser_contract_bg.wasm",
    jsArtifact: ".tmp/ws1m-pal-current/pkg/pal_browser_contract.js",
    latestRustSource: read("latest-rust-source.txt"),
    artifactStat: readFileSync(path.join(out, "artifact-stat.txt"), "utf8").trim().split("\n"),
  },
  semantics: {
    supervisorExitCode: Number(read("semantics-supervisor.exit")),
    shardExitCodes: exits,
    allShardsPassed: exits.every(code => code === 0),
    shards: shardSummaries,
    scenarioCount: scenarios.length,
    uniqueCaseCount: caseIds.length,
    caseIds,
    caseIdsMatchWs1i: sameCaseIds,
    excludedPerformanceCases: [7, 52],
    exclusionBoundary: "性能 case 7/52 未执行；其余默认语义 case 全部执行，含 41/42/43 的全部 sink 变体。",
    startedAt: read("semantics-start-time.txt"),
    endedAt: read("semantics-end-time.txt"),
    browser: read("chromium-version.txt"),
    concurrency: { shards: 4, cpus: supervisor.cpus, sampleIntervalMs: supervisor.sampleIntervalMs, sampleCount: supervisor.sampleCount },
    cpu: supervisor.cpu,
  },
  evidence: {
    buildLog: "build.log",
    artifactSha: "artifact-sha256.txt",
    artifactStat: "artifact-stat.txt",
    latestRustSource: "latest-rust-source.txt",
    supervisor: "shard-supervisor.json",
    cpuSamples: "cpu-samples.json",
    plan: "pal-semantics-plan.txt",
    shardLogs: [0, 1, 2, 3].map(shard => `pal-semantics-shard-${shard}.log`),
    shardExits: [0, 1, 2, 3].map(shard => `pal-semantics-shard-${shard}.exit`),
  },
  unresolved: ["独立 subagent 复核不在本实施者范围内，仍需由未实施改动的 reviewer 完成。"],
};
const passed = buildExit === 0 && summary.build.sysrootMatches && exits.every(code => code === 0) && scenarios.length === 68 && caseIds.length === 55 && sameCaseIds && Number(read("semantics-supervisor.exit")) === 0;
summary.passed = passed;
writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify({ passed, buildExit, shardExitCodes: exits, scenarioCount: scenarios.length, uniqueCaseCount: caseIds.length, caseIdsMatchWs1i: sameCaseIds, sysrootMatches: summary.build.sysrootMatches }, null, 2));
if (!passed) process.exitCode = 1;
