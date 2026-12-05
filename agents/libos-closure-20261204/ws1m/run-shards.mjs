import { spawn } from "node:child_process";
import { openSync, closeSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const repo = process.cwd();
const out = path.join(repo, "agents/libos-closure-20261204/ws1m");
const artifact = path.join(repo, ".tmp/ws1m-pal-current/pkg/pal_browser_contract_bg.wasm");
const playwright = path.join(repo, "apps/web/node_modules/@playwright/test/index.mjs");
const cases = [5, 0, 1, 2, 3, 4, ...Array.from({ length: 32 }, (_, i) => i + 20), 6, 6, 6, 6, 6, 8, 9, ...Array.from({ length: 14 }, (_, i) => i + 53)];
const shards = cases.map((_, index) => index % 4);
const cpus = ["0,1", "2,3", "4,5", "6,7"];
const children = [];
const exits = [null, null, null, null];
const startedAt = new Date().toISOString();
const startMs = Date.now();
let sampleCount = 0;
let timer;
let watchdog;

function descendants(root) {
  const found = new Map();
  const queue = [root];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const pid = queue[cursor];
    if (found.has(pid)) continue;
    let stat;
    try { stat = readFileSync(`/proc/${pid}/stat`, "utf8"); }
    catch (error) { if (error.code === "ENOENT" || error.code === "ESRCH") continue; throw error; }
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    found.set(pid, { pid, ppid: Number(fields[1]), state: fields[0], utime: Number(fields[11]), stime: Number(fields[12]), threads: Number(fields[17]), starttime: Number(fields[19]) });
    try {
      for (const tid of readdirSync(`/proc/${pid}/task`)) {
        const raw = readFileSync(`/proc/${pid}/task/${tid}/children`, "utf8").trim();
        if (raw) queue.push(...raw.split(/\s+/).map(Number));
      }
    } catch (error) { if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error; }
  }
  return [...found.values()];
}

function systemJiffies() {
  const line = readFileSync("/proc/stat", "utf8").split("\n").find(value => value.startsWith("cpu "));
  // guest/guest_nice 已计入 user/nice，不能重复相加。
  return line.trim().split(/\s+/).slice(1, 9).reduce((sum, value) => sum + Number(value), 0);
}

function sample() {
  const wall = process.hrtime.bigint();
  const totalJiffies = systemJiffies();
  const rows = children.map((child, shard) => {
    const processes = child.pid === undefined ? [] : descendants(child.pid);
    return {
      shard,
      cpus: cpus[shard],
      rootPid: child.pid ?? null,
      processCount: processes.length,
      threadCount: processes.reduce((sum, entry) => sum + entry.threads, 0),
      cpuJiffies: processes.reduce((sum, entry) => sum + entry.utime + entry.stime, 0),
      processes: processes.map(({ pid, ppid, state, threads, utime, stime, starttime }) => ({ pid, ppid, state, threads, cpuJiffies: utime + stime, starttime })),
    };
  });
  const record = {
    at: new Date().toISOString(),
    monotonicNs: wall.toString(),
    systemJiffies: totalJiffies,
    shards: rows,
    processCount: rows.reduce((sum, row) => sum + row.processCount, 0),
    threadCount: rows.reduce((sum, row) => sum + row.threadCount, 0),
    cpuJiffies: rows.reduce((sum, row) => sum + row.cpuJiffies, 0),
  };
  samples.push(record);
  sampleCount += 1;
}

const samples = [];
let previous;
function sampledTimer() {
  try { sample(); }
  catch (error) { console.error(error); process.exitCode = 1; }
}
function stopSampling() {
  clearInterval(timer);
  clearTimeout(watchdog);
  if (previous === undefined) return;
  const final = samples.at(-1);
  const elapsedSeconds = Number(BigInt(final.monotonicNs) - BigInt(previous.monotonicNs)) / 1e9;
  const hz = 100;
  const cpuByShard = cpus.map((_, shard) => {
    // 取每个 PID 观测到的最大累计 jiffies，避免进程在两次采样之间退出时丢失用量。
    const maxByPid = new Map();
    for (const row of samples) {
      for (const entry of row.shards[shard].processes) {
        const key = `${entry.pid}:${entry.starttime}`;
        maxByPid.set(key, Math.max(maxByPid.get(key) ?? 0, entry.cpuJiffies));
      }
    }
    const delta = [...maxByPid.values()].reduce((sum, value) => sum + value, 0);
    return {
      shard,
      cpus: cpus[shard],
      observedProcesses: maxByPid.size,
      cpuJiffies: delta,
      averageCpuPercent: elapsedSeconds > 0 ? delta / hz / elapsedSeconds * 100 : 0,
      maxProcessCount: Math.max(...samples.map(row => row.shards[shard].processCount)),
      maxThreadCount: Math.max(...samples.map(row => row.shards[shard].threadCount)),
      averageThreadCount: samples.reduce((sum, row) => sum + row.shards[shard].threadCount, 0) / samples.length,
    };
  });
  const cpuDelta = cpuByShard.reduce((sum, row) => sum + row.cpuJiffies, 0);
  summaryCpu = {
    elapsedSeconds,
    cpuJiffies: cpuDelta,
    assumedClockHz: hz,
    aggregateCpuPercent: elapsedSeconds > 0 ? cpuDelta / hz / elapsedSeconds * 100 : 0,
    hostSystemJiffyDelta: final.systemJiffies - previous.systemJiffies,
    maxProcessCount: Math.max(...samples.map(row => row.processCount)),
    maxThreadCount: Math.max(...samples.map(row => row.threadCount)),
    averageThreadCount: samples.reduce((sum, row) => sum + row.threadCount, 0) / samples.length,
    byShard: cpuByShard,
    note: "CPU 百分比按 Linux USER_HZ=100、进程树观测 jiffies 与采样墙钟计算；/proc/stat 为宿主口径，仅保留 hostSystemJiffyDelta，不用其推算本容器 8 CPU 利用率。",
  };
}
let summaryCpu;

function finish(code) {
  stopSampling();
  const endedAt = new Date().toISOString();
  writeFileSync(path.join(out, "cpu-samples.json"), JSON.stringify({ sampleIntervalMs: 500, samples }, null, 2) + "\n");
  writeFileSync(path.join(out, "shard-supervisor.json"), JSON.stringify({
    startedAt, endedAt, durationMs: Date.now() - startMs,
    command: "node scripts/run-long-validation.mjs 300000 -- node agents/libos-closure-20261204/ws1m/run-shards.mjs",
    artifact, browser: "/snap/bin/chromium", playwright,
    caseArguments: cases, scenarioCount: 68, uniqueCaseCount: new Set(cases).size,
    excludedPerformanceCases: [7, 52], shards: 4, cpus, sampleIntervalMs: 500, sampleCount,
    exitCodes: exits, exitCode: code, cpu: summaryCpu,
  }, null, 2) + "\n");
  writeFileSync(path.join(out, "shard-supervisor.exit"), `${code}\n`);
  process.exit(code);
}

for (let shard = 0; shard < 4; shard += 1) {
  const ids = cases.filter((_, index) => index % 4 === shard).map(String);
  const fd = openSync(path.join(out, `pal-semantics-shard-${shard}.log`), "w");
  const child = spawn("taskset", ["-c", cpus[shard], "node", "packages/libos/tests/pal-browser/run.mjs", artifact, "/snap/bin/chromium", playwright, ...ids], {
    cwd: repo, detached: true, stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  children.push(child);
  writeFileSync(path.join(out, "pal-semantics-plan.txt"), "", { flag: shard === 0 ? "w" : "a" });
  const line = `shard=${shard} cpus=${cpus[shard]} pids=${child.pid} cases=${ids.join(" ")}\n`;
  if (shard === 0) writeFileSync(path.join(out, "pal-semantics-plan.txt"), line);
  else requireAppend(line);
  child.on("error", error => {
    writeFileSync(path.join(out, `pal-semantics-shard-${shard}.error.txt`), `${error.stack}\n`);
    exits[shard] = 1;
  });
  child.on("close", (code, signal) => {
    exits[shard] = code ?? 1;
    writeFileSync(path.join(out, `pal-semantics-shard-${shard}.exit`), `${exits[shard]}\n`);
    writeFileSync(path.join(out, `pal-semantics-shard-${shard}.signal.txt`), `${signal ?? ""}\n`);
  });
}
function requireAppend(line) {
  // 保持计划追加顺序确定；fs.appendFileSync 由下方动态导入前无法直接使用。
  writeFileSync(path.join(out, "pal-semantics-plan.txt"), line, { flag: "a" });
}

sample();
previous = structuredClone(samples[0]);
timer = setInterval(sampledTimer, 500);
watchdog = setTimeout(() => {
  for (const child of children) {
    if (child.pid !== undefined) { try { process.kill(-child.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") console.error(error); } }
  }
  finish(124);
}, 285000);
const completion = setInterval(() => {
  if (exits.every(code => code !== null)) {
    clearInterval(completion);
    finish(exits.every(code => code === 0) ? 0 : 1);
  }
}, 50);
