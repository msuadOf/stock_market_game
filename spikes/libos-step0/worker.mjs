import { initSync } from "/libos_step0.js";

const errorData = (error) => ({
  kind: error?.constructor?.name, message: String(error), stack: error?.stack,
});
const emergencySize = 4096;
let port;
let localMetrics = {};
let localSamples = [];

self.onmessage = ({ data: settings }) => {
  const { id, origin, module, memory, shared, test, root, overflow, stackSize, stackGate } = settings;
  port = settings.port;
  const counters = new Int32Array(shared);
  const report = (data) => port.postMessage({ id, ...data });
  const clock = () => (performance.timeOrigin - origin) + performance.now();
  const scenarioProgress = (mechanism, completed, expected) => {
    console.debug(JSON.stringify({ mechanism, completed, expected, worker: id, pageMs: clock() }));
  };
  let priorTrap;
  Object.assign(globalThis, {
    canBlock: () => true,
    localTimeNs: () => Math.round((performance.timeOrigin - origin) * 1e6 + performance.now() * 1e6),
    growTo: (target) => report({ type: "grow", target, requestedMs: clock() }),
    workerReady: () => report({ type: "ready" }),
    liveWorkerCount: () => Atomics.load(counters, 1),
    resultMetric: (key, value) => { localMetrics[key] = value; },
    scenarioProgress,
    resultSamples: (values) => { localSamples = Array.from(values); },
    requestBusy: () => {
      report({ type: "busy" });
      while (Atomics.load(counters, 0) === 0) Atomics.wait(counters, 0, 0);
    },
    stackGate: () => {
      const gate = new Int32Array(stackGate);
      if (Atomics.add(gate, 0, 1) === 15) Atomics.notify(gate, 0);
      while (Atomics.load(gate, 0) !== 16) {
        const count = Atomics.load(gate, 0);
        if (count < 16) Atomics.wait(gate, 0, count);
      }
    },
  });

  try {
    const wasm = initSync({ module, memory, thread_stack_size: stackSize });
    const stackPointer = wasm.__stack_pointer.value;
    const tlsBase = wasm.__tls_base.value;
    const stackAllocation = wasm.__stack_alloc.value;
    if (stackPointer - stackAllocation !== stackSize || stackAllocation <= 0 || tlsBase <= 0) {
      throw new Error(`无效的实例栈/TLS: ${stackPointer}, ${stackAllocation}, ${tlsBase}`);
    }
    wasm.init_slot(id, stackAllocation);
    if (test === "A6") {
      const patternAddress = wasm.stack_pattern(id);
      const canaryIntact = Boolean(wasm.canary_intact());
      wasm.__wbindgen_thread_destroy();
      report({ type: "stack", stackPointer, tlsBase, stackAllocation, patternAddress,
        verifiedBytes: 1024 * 1024, canaryIntact });
      self.close();
      return;
    }
    if (root) {
      port.onmessage = ({ data }) => {
        try {
          if (data.type !== "run") throw new Error(`Root 收到未知动作 ${data.type}`);
          wasm.run_case(data.caseId);
          report({ type: "result", metrics: localMetrics, samples: localSamples });
        } catch (error) {
          report({ type: "failure", stage: "root", error: errorData(error), metrics: localMetrics });
        }
      };
      report({ type: "ready" });
      return;
    }

    const emergency = wasm.alloc_emergency(emergencySize);
    let recovery;
    try {
      wasm.worker_loop(id, overflow);
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      priorTrap = errorData(error);
      scenarioProgress("worker-trap", 0, 1);
      wasm.__stack_pointer.value = emergency + emergencySize;
      const recoveryFrame = wasm.report_trap(id);
      wasm.__stack_pointer.value = stackPointer;
      recovery = { error: priorTrap, recoveryFrame,
        stackLow: emergency, stackHigh: emergency + emergencySize,
        normalStackLow: stackAllocation, normalStackHigh: stackPointer,
        slotState: wasm.slot_state(id) };
      scenarioProgress("worker-trap-recovered", 1, 1);
    }
    wasm.free_emergency(emergency, emergencySize);
    wasm.__wbindgen_thread_destroy();
    report({ type: "exit", recovery });
    self.close();
  } catch (error) {
    report({ type: "failure", stage: "worker", error: errorData(error), priorTrap });
    self.close();
  }
};
