import assert from "node:assert/strict";
import { test } from "node:test";

let fixtureId = 0;

async function failureFor(t, panicked, delivery = "error", diagnostic = {}) {
  const messages = [];
  const calls = [];
  let executor;
  class Executor {
    postMessage(message) {
      if (message.settings) queueMicrotask(() => this.onmessage({ data: { ready: true } }));
    }
    terminate() {}
  }
  globalThis.self = { postMessage: message => messages.push(message), close() {} };
  globalThis.Worker = class extends Executor { constructor() { super(); executor = this; } };
  const adapter = new URL("./control-abort-adapter.mjs", import.meta.url).href;
  globalThis.controlAbortCalls = calls;
  globalThis.controlAbortPanicked = panicked;
  const bytes = diagnostic.bytes ? Uint8Array.from(diagnostic.bytes) : new TextEncoder().encode(diagnostic.text ?? "真实 Worker panic 消息");
  const memory = { buffer: new ArrayBuffer(Math.max(16, bytes.length + 1)) };
  new Uint8Array(memory.buffer).set(bytes, 1);
  globalThis.controlAbortDiagnostic = {
    pointer: diagnostic.pointer ?? 1,
    length: diagnostic.length ?? bytes.length,
    truncated: diagnostic.truncated ?? false,
    memory,
  };
  t.after(() => {
    delete globalThis.self;
    delete globalThis.Worker;
    delete globalThis.controlAbortCalls;
    delete globalThis.controlAbortPanicked;
    delete globalThis.controlAbortDiagnostic;
  });
  await import(`../../browser/pal-control.mjs?abort-${++fixtureId}`);
  const { port1 } = new MessageChannel();
  await self.onmessage({ data: { settings: { width: 1, adapter, memory }, port: port1 } });
  for (let attempt = 0; !messages.some(message => message.ready) && attempt < 20; attempt++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(messages.some(message => message.ready), "Control 必须完成预热");
  port1.dispatchEvent(new MessageEvent("message", { data: { type: "spawn", token: 17, name: "probe" } }));
  if (delivery === "error") {
    executor.onmessage({ data: { error: "RuntimeError: unreachable", stage: "entry", token: 17, sequence: 1 } });
  } else {
    executor.onerror({ message: "RuntimeError: unreachable" });
  }
  return { messages, calls };
}

test("executor abort panic 先登记 pool fault，再请求 DEAD", async t => {
  const { messages, calls } = await failureFor(t, true);
  assert.deepEqual(calls, [["panicked", 17], [17, 1]]);
  assert.equal(messages.at(-1).signalDeath, true);
  assert.match(messages.at(-1).fatal, /panic=panic 诊断缺失$/);
});

test("executor hard trap 不登记 panic，也不请求 DEAD", async t => {
  const { messages, calls } = await failureFor(t, false);
  assert.deepEqual(calls, [["panicked", 17], [17, 4]]);
  assert.equal(messages.at(-1).signalDeath, undefined);
  assert.match(messages.at(-1).fatal, /^WASM_POOL_FATAL: 无人接收的任务 hard trap；executor worker=1 slot=0 gen=1 token=17；hard trap=RuntimeError: unreachable$/);
});

test("Worker.onerror 的 abort panic 读取真实 payload 并补发 DEAD", async t => {
  const { messages, calls } = await failureFor(t, true, "onerror");
  assert.deepEqual(calls, [["panicked", 17], [17, 1]]);
  assert.equal(messages.at(-1).signalDeath, true);
  assert.match(messages.at(-1).fatal, /^WASM_POOL_FATAL: 无人接收的任务 panic；executor worker=1 slot=0 gen=1 token=17；panic=真实 Worker panic 消息$/);
});

test("Worker.onerror 保留诊断截断标志", async t => {
  const { messages, calls } = await failureFor(t, true, "onerror", { text: "截断 payload", truncated: true });
  assert.deepEqual(calls, [["panicked", 17], [17, 1]]);
  assert.match(messages.at(-1).fatal, /panic=截断 payload（诊断已截断）$/);
});

for (const [name, diagnostic, expected] of [
  ["负地址", { pointer: -1 }, /panic 诊断地址非法/],
  ["非整数地址", { pointer: 1.5 }, /panic 诊断地址非法/],
  ["长度越界", { length: 100 }, /panic 诊断长度或地址越界/],
  ["非法 UTF-8", { bytes: [0xff] }, /encoded data was not valid|UTF-8/],
]) {
  test(`Worker.onerror 损坏诊断显式失败：${name}`, async t => {
    const { messages, calls } = await failureFor(t, true, "onerror", diagnostic);
    assert.deepEqual(calls, [["panicked", 17]]);
    assert.equal(messages.at(-1).signalDeath, undefined);
    assert.match(messages.at(-1).fatal, expected);
  });
}

test("Worker.onerror 的 hard trap 不补发 DEAD", async t => {
  const { messages, calls } = await failureFor(t, false, "onerror");
  assert.deepEqual(calls, [["panicked", 17], [17, 2]]);
  assert.equal(messages.at(-1).signalDeath, undefined);
  assert.match(messages.at(-1).fatal, /^WASM_POOL_FATAL: 无人接收的任务 hard trap；executor worker=1 slot=0 gen=1 token=17；hard trap=RuntimeError: unreachable$/);
});
