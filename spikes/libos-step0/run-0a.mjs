import assert from "node:assert/strict";
import { createServer } from "node:http";
import { constants } from "node:fs";
import { cp, mkdir, mkdtemp, open, readFile, readlink, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { runBoundedCommand } from "../../scripts/run-with-deadline.mjs";
import { cases, verify, wakeCases } from "./assertions.mjs";

const source = dirname(fileURLToPath(import.meta.url));
const root = resolve(source, "../..");
const history = join(root, ".tmp/libos-step0-20261123");
const cacheTarget = join(history, "target");
const pw = resolve(root, "../../node_modules/.pnpm/@playwright+test@1.63.0/node_modules/@playwright/test");
const chrome = join(homedir(), ".cache/ms-playwright/chromium-1243/chrome-linux64/chrome");
const bindgen = process.env.LIBOS_STEP0_BINDGEN
  || join(homedir(), ".cache/.wasm-pack/wasm-bindgen-cargo-install-0.2.93/wasm-bindgen");
const batchMs = 300_000;
const caseMs = 10_000;
const read = (path) => readFile(path, "utf8");
const json = (path, value) => writeFile(join(logDir, path), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const fault = (error) => ({ name: error.name, message: error.message, stack: error.stack,
  ...(error instanceof AggregateError && { errors: error.errors.map(fault) }) });
let artifacts, logDir, scratch, target, wasm, env;

function configure(path) {
  artifacts = path;
  logDir = join(path, "logs");
  scratch = join(path, "scratch");
  target = join(path, "target");
  wasm = join(path, "wasm");
  env = { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, CARGO_TARGET_DIR: target };
}

async function saveEvidence(save, primary) {
  try {
    await save();
  } catch (error) {
    if (primary) {
      throw new AggregateError([primary, error], `${primary.message}。凭据写入失败：${error.message}`);
    }
    throw error;
  }
}

async function command(log, command, args, timeoutMs, options = {}) {
  const chunks = [];
  let failure;
  const { onStdout, onStderr, ...bounded } = options;
  const keep = (observe) => (chunk) => {
    chunks.push(String(chunk));
    observe?.(chunk);
  };
  try {
    await runBoundedCommand({
      command, args, timeoutMs, cwd: source, env, captureOutput: true,
      onStdout: keep(onStdout), onStderr: keep(onStderr), ...bounded,
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await saveEvidence(() => writeFile(join(logDir, log), chunks.join(""), { flag: "wx" }), failure);
  }
  return chunks.join("").trim();
}

async function ioPressure() {
  const startedAt = Date.now();
  const raw = await read("/proc/pressure/io");
  const pressure = Object.fromEntries(raw.trim().split("\n").map((line) => {
    const [kind, ...entries] = line.split(/\s+/);
    return [kind, Object.fromEntries(entries.map((entry) => {
      const [key, value] = entry.split("=");
      return [key, Number(value)];
    }))];
  }));
  return { startedAt, at: Date.now(), ...pressure };
}

function parseCpus(list) {
  return list.trim().split(",").flatMap((segment) => {
    const [first, last = first] = segment.split("-").map(Number);
    return Array.from({ length: last - first + 1 }, (_, index) => first + index);
  });
}

async function selectCpus() {
  const get = async () => ({ at: performance.now(), raw: await read("/proc/stat") });
  const current = (await read("/proc/self/status")).match(/^Cpus_allowed_list:\s+(.*)$/m)[1];
  const allowed = parseCpus(current);
  assert.ok(allowed.length >= 16);
  const before = await get();
  await wait(10_200);
  const after = await get();
  assert.ok(after.at - before.at >= 10_000);
  const map = ({ raw }) => new Map(raw.split("\n").filter((line) => /^cpu\d+\s/u.test(line)).map((line) => {
    const [cpu, ...values] = line.trim().split(/\s+/u);
    return [Number(cpu.slice(3)), values.slice(0, 8).map(Number)];
  }));
  const initial = map(before);
  const final = map(after);
  const ranking = allowed.map((cpu) => {
    const deltas = final.get(cpu).map((value, index) => value - initial.get(cpu)[index]);
    const total = deltas.reduce((sum, value) => sum + value, 0);
    assert.ok(total > 0);
    return { cpu, idleFraction: (deltas[3] + deltas[4]) / total, deltas };
  }).sort((a, b) => b.idleFraction - a.idleFraction || a.cpu - b.cpu);
  const cpus = ranking.slice(0, 16).map(({ cpu }) => cpu).sort((a, b) => a - b);
  const topology = await Promise.all(cpus.map(async (cpu) => {
    const location = `/sys/devices/system/cpu/cpu${cpu}/topology`;
    const [socket, core, siblings] = await Promise.all(
      ["physical_package_id", "core_id", "thread_siblings_list"].map((name) => read(join(location, name))),
    );
    return { cpu, socket: Number(socket), core: Number(core), siblings: siblings.trim() };
  }));
  const result = { cpuSet: cpus.join(","), cpus, parentAffinity: current, before, after, ranking, topology };
  await json("cpu-selection.json", result);
  return result.cpuSet;
}

async function server() {
  const content = new Map([["/", ["text/html", "<!doctype html><title>LibOS Step 0a</title>"]]]);
  for (const name of ["page.mjs", "pool-host.mjs", "worker.mjs", "libos_step0.js", "libos_step0_bg.wasm"]) {
    const folder = name.startsWith("libos_") ? wasm : source;
    content.set("/" + name, [name.endsWith(".wasm") ? "application/wasm" : "text/javascript",
      await readFile(join(folder, name))]);
  }
  const server = createServer((req, res) => {
    const asset = content.get(req.url);
    if (!asset) {
      res.writeHead(404);
      res.end("未登记的测试资源");
      return;
    }
    res.writeHead(200, { "Content-Type": asset[0], "Cache-Control": "no-store",
      "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" });
    res.end(asset[1]);
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

async function browserCase(name, cpuSet) {
  const settings = [...cases, ...wakeCases].find((entry) => entry.name === name);
  assert.ok(settings, name);
  const { chromium } = await import(join(pw, "index.mjs"));
  const profile = process.env.TMPDIR;
  assert.ok(profile?.startsWith(join(artifacts, "profiles", name + "-")));
  const temporary = join(profile, "temp");
  await mkdir(temporary, { recursive: true, mode: 0o700 });
  const tempHandle = await open(temporary);
  const alias = `/proc/${process.pid}/fd/${tempHandle.fd}`;
  assert.equal(await realpath(alias), temporary);
  const pidFile = join(profile, "chromium.pid");
  const argvFile = join(profile, "chromium.argv");
  const { server: service, url } = await server();
  const record = { settings, loadBefore: (await read("/proc/loadavg")).trim(), cpuSet, temporary, alias, errors: [], processSamples: [] };
  let browser;
  let browserIdentity;
  let interval;
  let sampleInFlight;
  const started = performance.now();
  let lastStage;
  let primary;
  const event = (detail) => console.error(JSON.stringify({ at: Date.now(), elapsedMs: performance.now() - started, ...detail }));
  const mark = (stage) => {
    lastStage = stage;
    event({ stage });
  };
  try {
    mark("browser-launch");
    browser = await chromium.launch({
      executablePath: join(source, "chromium-taskset.sh"),
      headless: true, args: ["--disable-dev-shm-usage"], timeout: 5000,
      env: { ...process.env, TMPDIR: alias, TMP: alias, TEMP: alias, XDG_CONFIG_HOME: temporary,
        XDG_RUNTIME_DIR: temporary, XDG_CACHE_HOME: temporary,
        LIBOS_STEP0_CHROMIUM: chrome, LIBOS_STEP0_CPU_SET: cpuSet,
        LIBOS_STEP0_CHROMIUM_PID: pidFile, LIBOS_STEP0_CHROMIUM_ARGV: argvFile },
    });
    mark("browser-launched");
    const pid = Number((await read(pidFile)).trim());
    const actual = await readlink(`/proc/${pid}/exe`);
    const identity = (await read(`/proc/${pid}/stat`)).split(") ").at(-1).split(" ");
    assert.equal(Number(identity[1]), process.pid);
    assert.equal(Number(identity[2]), pid);
    browserIdentity = { pid, birth: identity[19] };
    event({ chromiumIdentity: browserIdentity });
    const affinity = (await read(`/proc/${pid}/status`)).match(/^Cpus_allowed_list:\s+(.*)$/m)[1];
    record.chromium = { pid, actual, version: browser.version(), affinity, argv: (await read(argvFile)).split("\0").filter(Boolean) };
    assert.equal(actual, chrome);
    assert.deepEqual(parseCpus(affinity), parseCpus(cpuSet));
    assert.ok(record.chromium.argv.includes("--disable-dev-shm-usage"));

    mark("new-context");
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on("console", (message) => {
      if (message.type() === "debug") {
        event({ detail: message.text() });
      }
    });
    page.on("pageerror", (error) => record.errors.push(fault(error)));
    page.on("crash", () => record.errors.push({ message: "Chromium 页面崩溃" }));
    page.on("requestfailed", (request) => record.errors.push({ url: request.url(), failure: request.failure() }));
    mark("navigate");
    const response = await page.goto(url, { timeout: 3000 });
    assert.ok(response?.ok());
    assert.equal(response.headers()["cross-origin-opener-policy"], "same-origin");
    assert.equal(response.headers()["cross-origin-embedder-policy"], "require-corp");
    record.isolation = await page.evaluate(() => ({ crossOriginIsolated, hardwareConcurrency: navigator.hardwareConcurrency }));
    assert.equal(record.isolation.crossOriginIsolated, true);

    mark("page-ready");
    const cdp = await browser.newBrowserCDPSession();
    const sample = () => cdp.send("SystemInfo.getProcessInfo").then(async ({ processInfo }) => {
      const processes = await Promise.all(processInfo.map(async (entry) => {
        try {
          const status = await read(`/proc/${entry.id}/status`);
          const affinity = status.match(/^Cpus_allowed_list:\s+(.*)$/m)[1];
          const threads = Number(status.match(/^Threads:\s+(\d+)$/m)[1]);
          assert.ok(parseCpus(affinity).every((cpu) => parseCpus(cpuSet).includes(cpu)));
          return { ...entry, affinity, threads };
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          return { ...entry, vanished: true };
        }
      }));
      record.processSamples.push({ elapsedMs: performance.now() - started, processes });
      if (record.processSamples.length % 5 === 1) {
        event({ processSample: processes.map(({ id, type, cpuTime, threads }) => ({ id, type, cpuTime, threads })) });
      }
    }).catch((error) => record.errors.push(fault(error)));
    await sample();
    interval = setInterval(() => {
      if (!sampleInFlight) {
        sampleInFlight = sample().finally(() => { sampleInFlight = undefined; });
      }
    }, 100);
    mark("scenario");
    record.data = await page.evaluate(async (parameters) => {
      let timer;
      try {
        return await Promise.race([
          import("/page.mjs").then((page) => page.run(parameters)),
          new Promise((_, reject) => {
            const deadline = parameters.test === "P3" ? 45_000 : 7500;
            timer = setTimeout(() => reject(new Error(`页面场景未在 ${deadline}ms 内返回`)), deadline);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }, settings);
    mark("scenario-returned");
    clearInterval(interval);
    interval = undefined;
    await sampleInFlight;
    await sample();
    assert.deepEqual(record.errors, []);
    verify(settings, record.data);
    record.passed = true;
  } catch (error) {
    primary = error;
    record.passed = false;
    record.failure = fault(error);
    event({ failedAt: lastStage, message: error.message });
    throw error;
  } finally {
    if (interval) clearInterval(interval);
    mark("cleanup");
    record.elapsedMs = performance.now() - started;
    let cleanupFailure;
    try {
      if (browserIdentity) {
        const { pid, birth } = browserIdentity;
        try {
          const fields = (await read(`/proc/${pid}/stat`)).split(") ").at(-1).split(" ");
          assert.equal(fields[19], birth, "Chromium 的 PID 身份已变化");
          assert.equal(Number(fields[2]), pid);
          process.kill(-pid, "SIGKILL");
          record.chromiumClose = "group-signalled";
        } catch (error) {
          if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
          record.chromiumClose = "group-already-exited";
        }
      }
      // Playwright 退出钩子清工作目录。父 supervisor 用独立 token 确认包括脱离进程组在内的后代均已退出。
    } catch (error) {
      cleanupFailure = error;
    }
    const cleanup = await Promise.allSettled([
      tempHandle.close(),
      new Promise((done, reject) => {
        service.closeAllConnections();
        service.close((error) => error ? reject(error) : done());
      }),
    ]);
    const cleanupErrors = cleanup.flatMap((entry) => entry.status === "rejected" ? [entry.reason] : []);
    if (cleanupFailure) cleanupErrors.unshift(cleanupFailure);
    if (cleanupErrors.length) {
      record.passed = false;
      record.cleanupErrors = cleanupErrors.map(fault);
      event({ failedAt: "cleanup", message: cleanupErrors.map((error) => error.message).join("。") });
    }
    record.loadAfter = (await read("/proc/loadavg")).trim();
    record.totalElapsedMs = performance.now() - started;
    const errors = primary ? [primary, ...cleanupErrors] : cleanupErrors;
    const combined = cleanupErrors.length
      ? new AggregateError(errors, errors.map((error) => error.message).join("。")) : primary;
    await saveEvidence(() => new Promise((done, reject) => process.stdout.write(JSON.stringify(record) + "\n",
      (error) => error ? reject(error) : done())), combined);
    mark("evidence-reported");
    if (cleanupErrors.length) throw combined;
  }
}

function readTrace(stderr) {
  const events = [];
  const mechanisms = [];
  let chromiumIdentity;
  for (const line of stderr.split("\n")) {
    if (!line.startsWith("{")) continue;
    const event = JSON.parse(line);
    if (event.stage || event.failedAt) events.push(event);
    if (event.detail?.startsWith("{")) {
      const detail = JSON.parse(event.detail);
      if (detail.mechanism) mechanisms.push({ at: event.at, elapsedMs: event.elapsedMs, ...detail });
    }
    if (event.chromiumIdentity) chromiumIdentity = event.chromiumIdentity;
  }
  return { events, mechanisms, chromiumIdentity };
}

function failurePhase(events, mechanisms, failure) {
  if (!failure) return "passed";
  const stage = events.find(({ failedAt }) => failedAt)?.failedAt
    ?? events.filter(({ stage }) => stage).at(-1)?.stage;
  if (["browser-launch", "browser-launched", "new-context"].includes(stage)) return "chromium-startup";
  if (["cleanup", "evidence-reported"].includes(stage)) return "cleanup";
  if (stage === "scenario") {
    if (mechanisms.at(-1)?.mechanism === "page-cleanup"
      && !mechanisms.some(({ mechanism }) => mechanism === "page-run-failed")) return "cleanup";
    return "scenario-pending";
  }
  if (stage === "scenario-returned") return "verification";
  return stage || "setup";
}

async function runCase(path, name, cpuSet, profiles) {
  const profile = await mkdtemp(join(profiles, name + "-"));
  const evidence = [];
  const stderr = [];
  const io = [await ioPressure()];
  let ioInFlight;
  let sampleError;
  const interval = setInterval(() => {
    if (ioInFlight || sampleError) return;
    ioInFlight = ioPressure().then((sample) => io.push(sample), (error) => { sampleError = error; })
      .finally(() => { ioInFlight = undefined; });
  }, 250);
  let failure;
  try {
    await command(`${path}.log`, process.execPath, [fileURLToPath(import.meta.url), "--case", name, cpuSet], caseMs, {
      env: { ...env, TMPDIR: profile, TMP: profile, TEMP: profile, DEBUG: "pw:browser" }, cleanupReserveMs: 700,
      onStdout: (chunk) => evidence.push(String(chunk)),
      onStderr: (chunk) => stderr.push(String(chunk)),
    });
  } catch (error) {
    failure = error;
  } finally {
    clearInterval(interval);
  }
  const processTree = !failure ? "confirmed-terminated"
    : /termination remains unconfirmed|final cleanup cutoff/u.test(failure.message) ? "unconfirmed"
    : /cannot start/u.test(failure.message) ? "not-started"
    : /direct child close confirmed|bounded command exited/u.test(failure.message) ? "confirmed-terminated" : "unconfirmed";

  const result = { name, profile, processTree, passed: false };
  try {
    await ioInFlight;
    if (sampleError) throw sampleError;
    io.push(await ioPressure());
    const receipt = evidence.length ? JSON.parse(evidence.join("")) : undefined;
    if (!failure) assert.equal(receipt?.passed, true, "缺少通过凭据");
    const { events, mechanisms, chromiumIdentity } = readTrace(stderr.join(""));
    result.phase = failurePhase(events, mechanisms, failure);
    if (failure) result.failure = fault(failure);
    result.lastStage = events.filter(({ stage }) => stage).at(-1);
    result.failureStage = events.find(({ failedAt }) => failedAt);
    result.lastMechanism = mechanisms.at(-1);
    result.timedOut = Boolean(failure && /Timeout|timeout|未在 7500ms|execution budget|final cleanup cutoff/u.test(failure.message));
    result.passed = failure === undefined;
    await saveEvidence(async () => {
      await json(`${path}.diagnostics.json`, { ...result, io, events, mechanisms, chromiumIdentity, cpuSet });
      if (receipt) await writeFile(join(logDir, `${path}.json`), evidence.join(""), { flag: "wx" });
    }, failure);
  } catch (error) {
    if (!failure || error.errors?.includes(failure)) throw error;
    throw new AggregateError([failure, error], `${failure.message}。诊断采集失败：${error.message}`);
  }
  return result;
}

async function batch(filters, rounds) {
  const jobs = 16;
  const selected = filters.length ? cases.filter(({ name }) => filters.includes(name)) : cases;
  assert.equal(selected.length, filters.length || cases.length, "含未登记或重复用例");
  let warmCache = false;
  try {
    warmCache = (await stat(cacheTarget)).isDirectory();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (warmCache) await cp(cacheTarget, target, { recursive: true, mode: constants.COPYFILE_FICLONE });
  const versions = {
    stable: await command("rustc-stable.txt", "rustc", ["+1.96.1", "-V"], 30_000),
    nightly: await command("rustc-nightly.txt", "rustc", ["+nightly-2026-09-05", "-V"], 30_000),
    bindgen: await command("wasm-bindgen.txt", bindgen, ["-V"], 30_000),
    playwright: JSON.parse(await read(join(pw, "package.json"))).version,
    node: process.version, jobs, nativeTestThreads: jobs, browserCasesAtOnce: 1, logicalCpusPerBrowser: 16, warmCache,
  };
  assert.match(versions.stable, /^rustc 1\.96\.1 /);
  assert.match(versions.bindgen, /^wasm-bindgen 0\.2\.93(?:$| )/);
  assert.equal(versions.playwright, "1.63.0");
  await json("versions.json", versions);
  await command("wasm-build.log", "cargo", ["build", "--locked", "--offline", "--release",
    "--target", "wasm32-unknown-unknown", "-Zbuild-std=core,std", "-j", String(jobs)],
  180_000, { env: { ...env, RUSTUP_TOOLCHAIN: "nightly-2026-09-05" } });
  await command("wasm-glue.log", bindgen, ["--target", "web", "--out-dir", wasm,
    join(target, "wasm32-unknown-unknown/release/libos_step0.wasm")], 30_000);
  let native;
  try {
    await command("native.log", "cargo", ["+1.96.1", "test", "--locked", "--offline", "-j", String(jobs),
      "--", "--test-threads=16", "--nocapture"], caseMs);
    native = { passed: true };
  } catch (error) {
    native = { passed: false, failure: fault(error) };
  }
  const cpuSet = await selectCpus();
  const results = [];
  const profiles = join(artifacts, "profiles");
  await mkdir(profiles, { recursive: true, mode: 0o700 });
  const previousFailures = new Map();
  let stopped;
  for (let round = 1; round <= rounds; round++) {
    const subdir = `round-${String(round).padStart(2, "0")}`;
    await mkdir(join(logDir, subdir));
    for (const { name } of selected) {
      const result = await runCase(join(subdir, name), name, cpuSet, profiles);
      results.push({ round, ...result });
      const { failure, ...progress } = result;
      console.log(JSON.stringify({ round, ...progress, message: failure && (result.failureStage?.message || failure.message.split("\n")[0]) }));
      if (!failure) {
        previousFailures.delete(name);
        continue;
      }
      const location = [result.phase, result.failureStage?.failedAt || result.lastStage?.stage,
        result.lastMechanism?.mechanism, result.timedOut ? "timeout" : result.failureStage?.message].join("/");
      if (previousFailures.get(name) === location) {
        stopped = { name, round, location, reason: "同一场景在同一阶段连续失败两轮" };
        break;
      }
      previousFailures.set(name, location);
    }
    if (stopped) break;
  }
  await json("batch.json", { native, results, stopped, cases: selected.length, rounds, caseMs, batchMs, cleanupReserveMs: 1000 });
  if (!native.passed || results.some(({ passed }) => !passed)) process.exitCode = 1;
}

const args = process.argv.slice(2);
const [action, ...rest] = args;
try {
  if (action === "--case") {
    configure(process.env.LIBOS_STEP0_ARTIFACTS);
    await browserCase(...rest);
  } else if (action === "--batch") {
    configure(process.env.LIBOS_STEP0_ARTIFACTS);
    const [rounds, ...filters] = rest;
    await batch(filters, Number(rounds));
  } else {
    const { values, positionals } = parseArgs({ args, allowPositionals: true,
      options: { "out-dir": { type: "string" }, rounds: { type: "string", default: "1" } } });
    assert.match(values.rounds, /^[1-3]$/u, "rounds 必须在 1 到 3 之间");
    await mkdir(join(root, ".tmp"), { recursive: true });
    const tmpRoot = await realpath(join(root, ".tmp"));
    const withinTmp = (path) => {
      const location = relative(tmpRoot, path);
      assert.ok(location && location !== ".." && !location.startsWith(".." + sep), "输出目录必须位于 worktree 的 .tmp 下");
    };
    if (values["out-dir"]) {
      const requested = resolve(values["out-dir"]);
      withinTmp(requested);
      const parent = await realpath(dirname(requested));
      assert.ok(parent === tmpRoot || parent.startsWith(tmpRoot + sep), "输出目录的真实父目录越过 .tmp");
      configure(join(parent, basename(requested)));
      await mkdir(artifacts);
    } else {
      const runs = join(history, "runs");
      await mkdir(runs, { recursive: true });
      withinTmp(await realpath(runs));
      configure(await mkdtemp(join(runs, "batch-")));
    }
    await Promise.all([logDir, scratch, wasm].map((folder) => mkdir(folder, { recursive: true })));
    console.log(JSON.stringify({ artifacts, rounds: Number(values.rounds), caseMs, batchMs }));
    await runBoundedCommand({ command: process.execPath, args: [fileURLToPath(import.meta.url), "--batch",
      values.rounds, ...positionals], cwd: root, env: { ...env, LIBOS_STEP0_ARTIFACTS: artifacts },
    timeoutMs: batchMs, cleanupReserveMs: 1000 });
  }
} catch (error) {
  console.error(JSON.stringify(fault(error)));
  process.exitCode = 1;
}

if (action === "--case") process.exit(process.exitCode ?? 0);
