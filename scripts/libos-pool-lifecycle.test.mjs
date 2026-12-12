import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { createPrimarySupervisor } from "../packages/libos/browser/primary-supervisor.ts";
import { startProductPool } from "../packages/libos/browser/pal-pool.mjs";
import { CLOSED, palImports, pending } from "../packages/libos/browser/pal-imports.mjs";

// 保留真实的提交、控制和 supervisor，替换浏览器 Worker 与 WASM 的执行入口。
function fixture(t, fail = false, hold = false) {
  const events = [];
  const adapter = "data:text/javascript," + encodeURIComponent(`export function instantiate() {
    return {
      libos_pal_pool_failed() {},
      libos_pal_teardown() { globalThis.lifecycleEvents.push("TLS"); if (${fail}) throw Error("TLS"); },
      __wbindgen_thread_destroy() { globalThis.lifecycleEvents.push("destroy"); if (${fail}) throw Error("destroy"); }
    };
  }`);
  globalThis.lifecycleEvents = events;
  let control;
  globalThis.Worker = class extends EventTarget {
    constructor() { super(); control = this; }
    terminate() { events.push("terminate"); }
    postMessage(m) {
      m.port?.close();
      if (m.abort) { events.push("abort"); return; }
      if (hold) { events.push("starting"); return; }
      queueMicrotask(() => this.onmessage({ data: m.close ? { closed: true } : { ready: true } }));
    }
  };
  t.after(() => { delete globalThis.Worker; delete globalThis.lifecycleEvents; });
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true });
  return { events, settings: { memory, adapter, width: 1, origin: performance.timeOrigin },
    acknowledge() { control.dispatchEvent(new MessageEvent("message", { data: { aborted: true } })); } };
}

test("最后一次提交回滚后，Control 必须完成已请求的关闭", async t => {
  const { settings, events } = fixture(t);
  settings.lifecycle = new Int32Array(new SharedArrayBuffer(4));
  globalThis.self = { postMessage: m => events.push(m), close() {} };
  const { port1, port2 } = new MessageChannel();
  t.after(() => { port1.close(); port2.close(); delete globalThis.self; });
  await import("../packages/libos/browser/pal-control.mjs");
  self.onmessage({ data: { settings, port: port1 } });
  await turn();
  assert.ok(events.some(m => m.ready));
  const api = palImports(settings, true, () => {
    Atomics.or(settings.lifecycle, 0, CLOSED);
    self.onmessage({ data: { close: true } });
    assert.ok(!events.some(m => m.closed));
    throw Error("提交异常");
  });
  assert.ok(api.pal_submit(1, 1024, 0, 0, 64, 512) < 0);
  assert.equal(pending(settings), 0);
  for (let i = 0; i < 10 && !events.some(m => m.closed); ++i) await turn();
  assert.equal(events.filter(m => m.closed).length, 1);
});

test("owner 的两项清理都失败时，按发生顺序交付", async t => {
  const { settings } = fixture(t, true);
  const pool = await startProductPool(settings, { signal: new AbortController().signal });
  await assert.rejects(pool.close(), e => {
    assert.deepEqual(e.errors?.map(error => error.message), ["TLS", "destroy"]);
    return true;
  });
});

async function configuredSupervisor(t, fail = false) {
  const { settings, events, acknowledge } = fixture(t, fail);
  let port;
  const primary = new class extends EventTarget {
    postMessage(m) { port = m.controlPort; }
    terminate() { events.push("primary"); }
  }();
  const terminal = Promise.withResolvers();
  const supervisor = createPrimarySupervisor({
    primary, parseHostFailure: value => value, createChildWorker: () => assert.fail("旧路径"),
    poolWidth: () => settings.width, poolAdapter: () => settings.adapter, onSpawnFailure: assert.fail,
    onFinalRelease: () => events.push("final"),
    onFatalFailure: detail => { events.push("fatal"); terminal.resolve(detail); },
  });
  supervisor.bootstrapPrimary({});
  t.after(() => port.close());
  const { memory } = settings;
  const view = new Int32Array(memory.buffer);
  view[9] = 4; view[10] = 29;
  // 仅导入 env.pal_submit 的最小 WASM 模块。
  const module = new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0,1,4,1,96,0,0,2,18,1,3,101,110,118,10,112,97,108,95,115,117,98,109,105,116,0,0));
  const configured = Promise.withResolvers();
  port.onmessage = e => { e.data.pool.port.close(); configured.resolve(); };
  port.postMessage({ type: "facadePrimarySubstrate", module, memory, diagnostics: false,
    layout: { baseAddr: 0, headerWords: 16, slotStride: 7, joinStride: 4, capacity: 4, genBits: 29 } });
  await configured.promise;
  return { supervisor, primary, events, terminal, acknowledge, port };
}

test("关闭时 owner 清理失败仍须交付终态，且只清理一次", { timeout: 500 }, async t => {
  const { supervisor, primary, events, terminal } = await configuredSupervisor(t, true);
  supervisor.markQuiescent(primary);
  const detail = await terminal.promise;
  assert.equal(detail.code, "WASM_POOL_CLOSE");
  assert.deepEqual(detail.cause.errors, ["TLS", "destroy"]);
  assert.deepEqual(events.filter(e => e !== "primary"), ["terminate", "TLS", "destroy", "final", "fatal"]);
});

test("故障终态等待 Control 回执与 owner 清理，保留宿主上下文", async t => {
  const { supervisor, events, terminal, acknowledge } = await configuredSupervisor(t);
  const context = { last_committed_tick: 123 };
  supervisor.discard({ code: "TEST", message: "故障", where: "test", context });
  const before = [...events];
  acknowledge();
  const detail = await terminal.promise;
  assert.ok(before.includes("abort"));
  assert.ok(!before.includes("final") && !before.includes("fatal"));
  assert.deepEqual(events.filter(e => e !== "primary"), ["abort", "terminate", "TLS", "destroy", "final", "fatal"]);
  assert.deepEqual(detail.context, context);
});

test("池在预热期间中止，等待 Control 确认后才释放 owner", async t => {
  const { settings, events, acknowledge } = fixture(t, false, true);
  const controller = new AbortController();
  const started = startProductPool(settings, { signal: controller.signal });
  while (!events.includes("starting")) await turn();
  controller.abort();
  await turn();
  assert.deepEqual(events, ["starting", "abort"]);
  acknowledge();
  await assert.rejects(started, error => error === controller.signal.reason);
  assert.deepEqual(events, ["starting", "abort", "terminate", "TLS", "destroy"]);
});

test("R+C 不启动旧槽巡检，拒绝旧的 terminate 指令", { timeout: 1500 }, async t => {
  const { supervisor, events, terminal, acknowledge, port } = await configuredSupervisor(t);
  const snapshot = supervisor.snapshot();
  port.postMessage({ type: "facadeTerminateChild", workerId: 1 });
  while (!events.includes("abort")) await turn();
  acknowledge();
  const detail = await terminal.promise;
  assert.equal(snapshot.timers, 0);
  assert.match(detail.message, /R\+C.*facadeTerminateChild/);
});

test("adapter 还没加载时取消，不等待模块顶层 await，也不构造 owner", { timeout: 500 }, async t => {
  const { settings, events } = fixture(t);
  const gate = Promise.withResolvers();
  const loading = Promise.withResolvers();
  globalThis.adapterLoading = () => { loading.resolve(); return gate.promise; };
  t.after(() => { gate.resolve(); delete globalThis.adapterLoading; });
  settings.adapter = "data:text/javascript," + encodeURIComponent(
    'await globalThis.adapterLoading(); export function instantiate() { throw Error("迟到的 owner"); }'
  );
  const controller = new AbortController();
  const started = startProductPool(settings, { signal: controller.signal });
  await loading.promise;
  controller.abort();
  await assert.rejects(started, error => error === controller.signal.reason);
  assert.deepEqual(events, []);
});

test("并发及完成后的重复 close 共用同一回执，只清理一次", async t => {
  const { settings, events } = fixture(t);
  const pool = await startProductPool(settings, { signal: new AbortController().signal });
  const closing = pool.close();
  assert.equal(pool.close(), closing);
  await closing;
  assert.equal(pool.close(), closing);
  assert.deepEqual(events, ["terminate", "TLS", "destroy"]);
});
