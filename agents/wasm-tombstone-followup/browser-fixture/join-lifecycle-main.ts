import { createPrimarySupervisor } from "../../../packages/libos/browser/primary-supervisor.ts";
import { parseHostFailure } from "../../../apps/web/src/host/protocol-failure.ts";
import type { HostFailure } from "../../../apps/web/src/host/host-update.ts";
import type { WasmLifecycleObservation } from "../../../apps/web/src/host/wasm-lifecycle-observation.ts";

const mode = new URLSearchParams(location.search).get("mode");
const trace: { stage: string; result?: unknown; error?: string; gateRequests?: number; gateAcks?: number; gateAddress?: number } = { stage: "startup", gateRequests: 0, gateAcks: 0 };
Object.assign(window, { joinLifecycle: trace });

function require(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function observeTermination(worker: Worker) {
  const terminate = worker.terminate.bind(worker);
  let count = 0;
  worker.terminate = () => { terminate(); count += 1; };
  return { worker, get terminations() { return count; } };
}

type EngineReply = { type: "gate-address"; gateAddress: number } | { type: "ready"; poolReady: boolean; gateAddress: number } | { type: "quiescent" }
  | { type: "spawned" }
  | { type: "joined"; value: number; duplicate: string }
  | { type: "fixture-error"; message: string };

async function observe() {
  require(mode === "normal" || mode === "cleanup-failure" || mode === "forced", "未知 join 生命周期验收模式");
  require(crossOriginIsolated, "必须启用真实共享内存浏览器隔离");
  const engineHandle = observeTermination(new Worker(new URL("./join-lifecycle-engine.ts", import.meta.url), { type: "module" }));
  const engine = engineHandle.worker;
  engine.addEventListener("error", (event) => { trace.error = `primary Worker 错误：${event.message}`; });
  const failures: HostFailure[] = [];
  const anomalies: unknown[] = [];
  const events: WasmLifecycleObservation[] = [];
  let failJoin!: (error: Error) => void;
  const joinFailure = new Promise<never>((_, reject) => { failJoin = reject; });
  const channel = new BroadcastChannel(`join-lifecycle-${mode}`);
  let acknowledgeGate!: () => void;
  const gateAcknowledged = new Promise<void>((resolve) => { acknowledgeGate = resolve; });
  channel.onmessage = ({ data }) => {
    if (data?.type === "gate-address-request") { trace.gateRequests = (trace.gateRequests ?? 0) + 1; channel.postMessage({ type: "gate-address-reply", address: readyGateAddress }); }
    else if (data?.type === "gate-address-ack" && data.address === readyGateAddress) { trace.gateAcks = (trace.gateAcks ?? 0) + 1; acknowledgeGate(); }
  };
  let readyGateAddress = 0;
  engine.addEventListener("message", (event: MessageEvent<EngineReply>) => {
    if (event.data.type === "gate-address") { readyGateAddress = event.data.gateAddress; trace.gateAddress = readyGateAddress; }
  });
  const supervisor = createPrimarySupervisor({
    parseHostFailure,
    workerNamePrefix: "join-lifecycle",
    poolWidth: () => Math.min(4, navigator.hardwareConcurrency),
    poolAdapter: () => new URL(`/assets/libos-pool.mjs?mode=join-lifecycle-${mode}`, self.location.origin).href,
    primary: engine,
    createChildWorker() { throw new Error("join lifecycle 禁止创建旧槽位 child Worker"); },
    onFatalFailure(failure) { failures.push(failure); failJoin(new Error(`${failure.code}: ${failure.message}`)); },
    onFailurePending() { supervisor.beginShutdown(performance.now() + 300); },
    onSpawnFailure(failure) { anomalies.push(failure); trace.error = String(failure); },
    onLifecycleObservation(event) { events.push(event); },
    reportError(error) { anomalies.push(String(error)); },
  });

  function exchange<T extends EngineReply["type"]>(reply: T, send: () => void) {
    return new Promise<Extract<EngineReply, { type: T }>>((resolve, reject) => {
      const receive = (event: MessageEvent<EngineReply>) => {
        const value = event.data;
        if (value.type === "gate-address") { readyGateAddress = value.gateAddress; return; }
        engine.removeEventListener("message", receive);
        if (value.type === "fixture-error") reject(new Error(value.message));
        else if (value.type !== reply) reject(new Error(`engine 回执类型不符，预期 ${reply}，实际 ${value.type}`));
        else resolve(value as Extract<EngineReply, { type: T }>);
      };
      engine.addEventListener("message", receive);
      try { send(); }
      catch (error) { engine.removeEventListener("message", receive); reject(error); }
    });
  }

  try {
    trace.stage = "bootstrapping";
    const ready = await exchange("ready", () => supervisor.bootstrapPrimary({ type: "start" }));
    trace.stage = "pool-ready";
    require(ready.poolReady, "primary 在 R+C 池 ready 前发送了 ready");
    require(Number.isSafeInteger(ready.gateAddress) && ready.gateAddress > 0, "primary 必须分配真实共享 cleanup 闸门");
    const { memory } = supervisor.getSubstrate();
    require(ready.gateAddress + 16 <= memory.buffer.byteLength, "cleanup 闸门不得越界");
    const words = new Int32Array(memory.buffer, ready.gateAddress, 4);
    readyGateAddress = ready.gateAddress;
    let gateTimeout: number | undefined;
    try {
      // 每个 adapter 在模块求值时主动请求并等待地址；池 ready 已保证全部请求完成。
      await Promise.race([gateAcknowledged, new Promise<never>((_, reject) => {
        gateTimeout = setTimeout(() => reject(new Error("R+C adapter 未确认 cleanup 闸门地址")), 2000) as unknown as number;
      })]);
    } finally { if (gateTimeout !== undefined) clearTimeout(gateTimeout); }
    trace.stage = "configured";
    const input = mode === "normal" ? 0xA701 : mode === "cleanup-failure" ? 0xA702 : 0xA703;
    await exchange("spawned", () => engine.postMessage({ type: "spawn", input }));
    const identityDeadline = performance.now() + 2000;
    while (events.find((event) => event.type === "childSpawn") === undefined && failures.length === 0 && performance.now() < identityDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const identity = events.find((event) => event.type === "childSpawn");
    require(identity?.type === "childSpawn" && identity.name === "libos-executor", "必须观察到 R+C 执行器 childSpawn");
    require(identity.runtimeName === "verification-owned-worker-handle", "childSpawn 必须来自真实 WorkerHandle 子闭包");
    trace.stage = "join-requested-before-cleanup";
    let joinSettled = false;
    let joinOutcome: { ok: true; value: { value: number; duplicate: string } } | { ok: false; error: string };
    const joining = Promise.race([exchange("joined", () => engine.postMessage({ type: "join" })), joinFailure]).then(
      (value) => { joinSettled = true; joinOutcome = { ok: true, value }; return joinOutcome; },
      (error) => { joinSettled = true; joinOutcome = { ok: false, error: String(error) }; return joinOutcome; },
    );
    {
      const deadline = performance.now() + 4000;
      while (Atomics.load(words, 1) === 0 && failures.length === 0 && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
      require(Atomics.load(words, 1) === 1, `必须停在真实 raw destroy 之前：${JSON.stringify({ gate: Array.from(words), joinOutcome, failures, anomalies, events })}`);
      require(!joinSettled, "cleanup 被闸门阻塞时 join 不得提前完成");
      const beforeCleanup = { gate: Array.from(words), counts: supervisor.snapshot(), joinSettled };
      trace.stage = "cleanup-gated";
      if (mode !== "forced") Atomics.store(words, 0, mode === "normal" ? 1 : 2);
      else supervisor.discard({ code: "WASM_POOL_FATAL", where: "join-lifecycle-check", message: "测试端要求强制停止仍被闸门阻塞的执行器" });
      Atomics.notify(words, 0);
      let joined: { value: number; duplicate: string } | undefined;
      let drainState = "not-requested";
      if (mode === "normal") {
        const outcome = await joining;
        require(outcome.ok, !outcome.ok ? outcome.error : "join 失败");
        joined = outcome.value;
        await exchange("quiescent", () => engine.postMessage({ type: "quiesce" }));
        supervisor.markQuiescent(engine);
        const drain = supervisor.waitForChildrenExit(performance.now() + 2000);
        void drain.then(() => { drainState = "drained"; }, () => { drainState = "rejected"; });
        await drain;
      } else {
        const deadline = performance.now() + 2000;
        while (failures.length === 0 && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
        require(failures.length === 1, "故障模式必须取得唯一终止故障");
        const settled = await Promise.race([joining.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000))]);
        require(settled && joinSettled && !joinOutcome.ok, "故障模式必须等待 join 明确失败，不得留下 pending 或成功 value");
      }
      const sampledBytes = memory.buffer.byteLength;
      const receipt = supervisor.dispose();
      return {
        mode, identity, beforeCleanup, joined, joinSettled, joinOutcome, gate: Array.from(words), drainState,
        sampledBytes, events, counts: supervisor.snapshot(),
        receipt: receipt instanceof Error ? { kind: "unknown", message: receipt.message } : receipt,
        engineTerminations: engineHandle.terminations, failures, anomalies,
      };
    }
  } finally {
    channel.close();
    supervisor.dispose();
  }
}

void observe().then((result) => { trace.result = result; }, (error) => { trace.error = String(error); });
