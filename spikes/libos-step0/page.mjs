import { initSync } from "/libos_step0.js";
import { WorkerPoolHost } from "/pool-host.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function progress(mechanism, data = {}) {
  console.debug(JSON.stringify({ mechanism, pageMs: performance.now(), ...data }));
}

function summary(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const at = (fraction) => ordered[Math.ceil(ordered.length * fraction) - 1];
  return { min: ordered[0], p50: at(0.5), p95: at(0.95), max: ordered.at(-1) };
}

function translate(test, msg, busy, mode) {
  const { metrics: m, samples: rawSamples } = msg;
  switch (test) {
    case "P3":
      return { joined: m[0], samplesNs: rawSamples };
    case "A1":
      return { completed: m[0], released: m[1], canaryFaults: m[2], arrivedTogether: m[3],
        readyAfterSubmit: m[4], distinctTaskWorkers: m[5], latencyNs: summary(rawSamples), samplesNs: rawSamples };
    case "A2":
    case "A3":
      return { arrived: m[2], joined: m[3], spawn17Ms: m[0], allArrivedMs: m[1],
        growElapsedMs: m[1] - m[0], ...busy,
        firstGrowMs: msg.growEvents[0]?.atMs,
        allArrivedAfterBusyMs: busy && m[1] - busy.busyEnded };
    case "A4":
      return { sameWorker: m[0] === m[1], slotA: m[0], slotB: m[1],
        cell: { retained: m[2] === 73, value: m[2] },
        current: { retained: Boolean(m[3]) },
        panicCount: { unmeasurable: "panic=abort，无法捕获 panic 后在该 Worker 继续运行并观察 panic count 或 Mutex poison",
          panickingA: Boolean(m[7]), panickingB: Boolean(m[8]) },
        wasmBindgen: { retained: m[6] === m[5] && m[5] > m[4],
          heapBefore: m[4], heapAfter: m[5], heapB: m[6] }, mode };
    case "A5":
      return { completed: m[0], destructors: m[1], orderChecks: m[2], detached: m[3] };
    case "A7":
      return { arrived: m[2], aborted: m[3], trapMs: m[4], lastAbortMs: m[5],
        coordinatorAborted: Boolean(m[6]), poisoned: m[7], active: m[8], pending: m[9], released: m[10] };
    case "A8": {
      const keys = ["trials", "assignmentWins", "assignmentLosses", "retirementWins", "retirementLosses"];
      if (rawSamples.length % keys.length !== 0) throw new Error("A8 分片 CAS 数据长度无效");
      const raceShards = [];
      for (let i = 0; i < rawSamples.length; i += keys.length) {
        raceShards.push(Object.fromEntries(keys.map((key, index) => [key, rawSamples[i + index]])));
      }
      const totals = Object.fromEntries(keys.map((key) =>
        [key, raceShards.reduce((sum, shard) => sum + shard[key], 0)]));
      return { afterShrink: m[0], ttlMs: m[1], ttlPeakWorkers: m[2], ttlJoined: m[6], ttlExecuted: m[7],
        ...totals, races: totals.trials, joined: m[3], lost: m[4], duplicateExecutions: m[5],
        activeOrPending: m[8], finalWorkers: m[9], raceShards };
    }
    default:
      throw new Error(`没有登记结果映射 ${test}`);
  }
}

export async function run(settings) {
  const { test, mode, owner, caseId, busyMs } = settings;
  progress("wasm-compile");
  const module = await WebAssembly.compileStreaming(fetch("/libos_step0_bg.wasm"));
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 32768, shared: true });
  let atomicsWaitCalls = 0;
  Atomics.wait = () => {
    ++atomicsWaitCalls;
    throw new Error("主线程禁止 Atomics.wait");
  };
  globalThis.canBlock = () => false;
  const wasm = initSync({ module, memory });
  const singleUse = mode === "S";
  wasm.configure(singleUse);
  if (test === "A9") {
    const result = (code) => ({ kind: code === 1 ? "BlockingForbiddenOnHostMainThread" : "UnexpectedResult" });
    progress("a9-join-probe");
    const join = result(wasm.main_join_probe());
    progress("a9-futex-probe");
    const futex = result(wasm.main_wait_probe());
    progress("a9-probes-returned");
    return { join, futex, atomicsWaitCalls };
  }

  const shared = new SharedArrayBuffer(8);
  const counters = new Int32Array(shared);
  const poolSettings = { test, singleUse, origin: performance.timeOrigin, module, memory, shared,
    stackSize: test === "A6" ? 2 * 1024 * 1024 : 256 * 1024, demandAddress: wasm.demand_address() };
  let busy;
  const workers = [];
  let control;
  let host;
  let statsResult;
  let controlClosed = false;
  const done = new Promise((resolve, reject) => {
    function reply(message) {
      switch (message.type) {
        case "prewarmed":
          progress("host-prewarmed", { readyWorkers: message.readyWorkers, liveWorkers: message.liveWorkers });
          if (owner === "C") control.postMessage({ type: "run", caseId });
          else host.run(caseId);
          break;
        case "busy": {
          const busyStarted = performance.now();
          Atomics.store(counters, 0, 1);
          Atomics.notify(counters, 0);
          while (performance.now() - busyStarted < busyMs) {
            // 同步占用 Window 的事件循环，让 GrowTo 与 UI 事件实际竞争。
          }
          busy = { busyMs, busyStarted, busyEnded: performance.now() };
          progress("window-busy-ended", busy);
          break;
        }
        case "stack": {
          workers.push(message);
          if (workers.length === 16) resolve({ workers });
          break;
        }
        case "result": resolve(message); break;
        case "progress":
          progress(message.mechanism, { readyWorkers: message.readyWorkers, liveWorkers: message.liveWorkers });
          break;
        case "stats": statsResult = message; break;
        case "closed": controlClosed = true; break;
        case "failure": reject(new Error(JSON.stringify(message))); break;
        default: reject(new Error(`未知页面消息 ${message.type}`));
      }
    }
    progress("host-prewarm", { owner });
    if (owner === "C") {
      control = new Worker("/pool-host.mjs", { type: "module", name: "libos-step0-control" });
      control.onmessage = ({ data }) => reply(data);
      control.onerror = (event) => reject(new Error(`Control Worker: ${event.message}`));
      control.postMessage({ type: "start", settings: poolSettings });
    } else {
      host = new WorkerPoolHost(poolSettings, reply);
      host.start();
    }
  });
  let failure;
  try {
    const message = await done;
    if (test === "A6") return message;
    if (test === "A7" || (test === "A1" && singleUse)) {
      const expected = singleUse ? 17 : 16;
      let lastReport = -Infinity;
      while (true) {
        const { liveWorkers, readyWorkers, retiredWorkers, recoveries } = host.stats();
        if (performance.now() - lastReport >= 250) {
          progress("host-drain", { expected, liveWorkers, readyWorkers, retiredWorkers, recoveries: recoveries.length });
          lastReport = performance.now();
        }
        if (Atomics.load(counters, 1) === expected && readyWorkers === expected
          && (test !== "A7" || recoveries.length)) break;
        await wait(4);
      }
    }
    if (owner === "C") {
      progress("control-stats-wait");
      control.postMessage({ type: "stats" });
      while (!statsResult) await wait(1);
    }
    const stats = host ? host.stats() : statsResult;
    const results = translate(test, message, busy, mode);
    const recovery = stats.recoveries[0];
    return { ...stats, ...results, ...(recovery && {
      recoveryFrame: recovery.recoveryFrame, stackLow: recovery.stackLow, stackHigh: recovery.stackHigh,
    }), controlWorkers: Number(owner === "C"), memoryHighWaterBytes: memory.buffer.byteLength };
  } catch (error) {
    failure = error;
    progress("page-run-failed", { message: error.message });
    throw error;
  } finally {
    progress("page-cleanup");
    if (host) host.close();
    if (control) {
      control.postMessage({ type: "close" });
      const deadline = performance.now() + 100;
      while (!controlClosed && performance.now() < deadline) await wait(1);
      control.terminate();
      if (!controlClosed) {
        const cleanup = new Error("Control Worker 未确认关闭");
        if (failure) throw new AggregateError([failure, cleanup], `${failure.message}。 ${cleanup.message}`);
        throw cleanup;
      }
    }
  }
}
