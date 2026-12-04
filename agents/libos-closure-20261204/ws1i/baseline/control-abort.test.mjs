import assert from "node:assert/strict";
import { test } from "node:test";

let fixtureId = 0;

async function failureFor(t, panicked, delivery = "error") {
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
  t.after(() => {
    delete globalThis.self;
    delete globalThis.Worker;
    delete globalThis.controlAbortCalls;
    delete globalThis.controlAbortPanicked;
  });
  await import(`../../browser/pal-control.mjs?abort-${++fixtureId}`);
  const { port1 } = new MessageChannel();
  await self.onmessage({ data: { settings: { width: 1, adapter }, port: port1 } });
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
  assert.deepEqual(messages.at(-1), { fatal: "RuntimeError: unreachable", signalDeath: true });
});

test("executor hard trap 不登记 panic，也不请求 DEAD", async t => {
  const { messages, calls } = await failureFor(t, false);
  assert.deepEqual(calls, [["panicked", 17], [17, 4]]);
  assert.deepEqual(messages.at(-1), { fatal: "RuntimeError: unreachable" });
});

test("Worker.onerror 的 abort panic 同样补发 DEAD", async t => {
  const { messages, calls } = await failureFor(t, true, "onerror");
  assert.deepEqual(calls, [["panicked", 17], [17, 1]]);
  assert.deepEqual(messages.at(-1), { fatal: "RuntimeError: unreachable", signalDeath: true });
});

test("Worker.onerror 的 hard trap 不补发 DEAD", async t => {
  const { messages, calls } = await failureFor(t, false, "onerror");
  assert.deepEqual(calls, [["panicked", 17], [17, 2]]);
  assert.deepEqual(messages.at(-1), { fatal: "RuntimeError: unreachable" });
});
