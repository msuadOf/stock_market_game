import assert from "node:assert/strict";
import { test } from "node:test";
import { startPool } from "../../browser/pal-pool.mjs";

test("Control Worker messageerror rejects startup or terminates a live pool once", async t => {
  let worker, terminations = 0, reports = 0;
  class Control {
    constructor() { worker = this; }
    postMessage({ port }) { port?.close(); }
    terminate() { terminations++; }
  }
  const original = globalThis.Worker;
  globalThis.Worker = Control;
  t.after(() => { if (original) globalThis.Worker = original; else delete globalThis.Worker; });
  const owner = { libos_pal_teardown() {}, libos_pal_pool_failed() { reports++; } };
  const warming = startPool({ width: 1 }, owner);
  worker.onmessageerror();
  await assert.rejects(warming, /Control Worker/);
  const ready = startPool({ width: 1 }, owner);
  worker.onmessage({ data: { ready: true } });
  const pool = await ready;
  const closing = pool.close();
  worker.onmessageerror();
  worker.onmessageerror();
  await assert.rejects(pool.terminated, /Control Worker/);
  await assert.rejects(closing, /Control Worker/);
  assert.equal(reports, 1);
  assert.equal(terminations, 2);
});

test("an unreadable submit message reports one domain failure during startup", async t => {
  const messages = [];
  let closes = 0;
  globalThis.self = { postMessage: msg => messages.push(msg), close() { closes++; } };
  t.after(() => { delete globalThis.self; });
  await import("../../browser/pal-control.mjs");
  const { port1, port2 } = new MessageChannel();
  t.after(() => port2.close());
  const starting = self.onmessage({ data: { settings: {
    adapter: "data:text/javascript,export function instantiate(){return {}}",
  }, port: port1 } });
  port1.dispatchEvent(new MessageEvent("messageerror"));
  port1.dispatchEvent(new MessageEvent("messageerror"));
  await starting;
  assert.deepEqual(messages, [{ fatal: "无法解码提交端口消息" }]);
  assert.equal(closes, 1);
});

test("an unreadable bootstrap transfer reports failure before a port exists", async t => {
  const messages = [];
  let closes = 0;
  globalThis.self = { postMessage: msg => messages.push(msg), close() { closes++; } };
  t.after(() => { delete globalThis.self; });
  await import("../../browser/pal-control.mjs?bootstrap");
  self.onmessageerror();
  assert.deepEqual(messages, [{ fatal: "无法解码池初始化消息" }]);
  assert.equal(closes, 1);
});
