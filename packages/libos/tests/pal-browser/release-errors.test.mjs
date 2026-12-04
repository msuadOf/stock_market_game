import assert from "node:assert/strict";
import { test } from "node:test";
import { startPool } from "../../browser/pal-pool.mjs";

function owner(dispose = () => {}) {
  return { libos_pal_teardown() {}, libos_pal_pool_failed() {}, libos_pal_signal_death() {}, dispose };
}

async function poolWith(Control, host = owner(), options = {}) {
  let worker;
  globalThis.Worker = class extends Control { constructor() { super(); worker = this; } };
  const ready = startPool({ width: 1 }, host, { releaseOwner: host.dispose, ...options });
  worker.onmessage({ data: { ready: true } });
  return { pool: await ready, worker };
}

test("abort ack 超时仍终止 executor，并把超时作为清理错误交付", async t => {
  const events = [];
  class Control {
    postMessage(message) { if (message.abort) events.push("abort"); }
    terminate() { events.push("terminate"); }
    addEventListener() {}
    removeEventListener() {}
  }
  t.after(() => { delete globalThis.Worker; });
  const controller = new AbortController();
  const { pool: abortedPool } = await poolWith(Control, owner(), { signal: controller.signal });
  const closing = abortedPool.close();
  const closingRejected = assert.rejects(closing, /cancel probe/);
  controller.abort(new Error("cancel probe"));
  await assert.rejects(abortedPool.terminated, error => {
    assert.ok(error instanceof AggregateError);
    assert.match(String(error.errors[0]), /cancel probe/);
    assert.match(String(error.errors[1]), /未确认 executor 终止/);
    return true;
  });
  await closingRejected;
  assert.deepEqual(events, ["abort", "terminate"]);
});

test("fatal 先完成清理，terminated 与 close 聚合 executor 清理失败", async t => {
  const events = [];
  class Control {
    postMessage(message) { if (message.abort) events.push("abort"); }
    addEventListener() {}
    removeEventListener() {}
    terminate() { events.push("terminate"); throw new Error("executor terminate failed"); }
  }
  t.after(() => { delete globalThis.Worker; });
  const { pool, worker } = await poolWith(Control, owner(() => { throw new Error("owner dispose failed"); }));
  const closing = pool.close();
  worker.onmessage({ data: { fatal: "pool fatal" } });
  const closingRejected = assert.rejects(closing, /pool fatal/);
  await assert.rejects(pool.terminated, error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message, "pool fatal");
    assert.ok(error.errors[1] instanceof AggregateError);
    assert.match(error.errors[1].errors[0].message, /executor terminate failed/);
    assert.match(error.errors[1].errors[1].message, /owner dispose failed/);
    assert.deepEqual(events, ["terminate"]);
    return true;
  });
  await closingRejected;
});

test("fatal 先完成清理，后到 close 必须 reject 聚合后的 closeError", async t => {
  class Control {
    postMessage(message) { if (message.close) throw new Error("fatal 后不得发送 close"); }
    terminate() { throw new Error("executor terminate failed"); }
  }
  t.after(() => { delete globalThis.Worker; });
  const { pool, worker } = await poolWith(Control, owner(() => { throw new Error("owner dispose failed"); }));
  worker.onmessage({ data: { fatal: "pool fatal" } });
  const failure = await pool.terminated.then(() => { throw new Error("terminated 不应 resolve"); }, error => error);
  await assert.rejects(pool.close(), error => {
    assert.equal(error, failure, "close 必须交付同一个聚合错误");
    assert.match(error.errors[1].errors[0].message, /executor terminate failed/);
    assert.match(error.errors[1].errors[1].message, /owner dispose failed/);
    return true;
  });
});

test("abort 先完成清理，后到 close 必须 reject 同一个聚合错误", async t => {
  class Control {
    postMessage(message) { if (message.close) throw new Error("abort 后不得发送 close"); }
    terminate() {}
    addEventListener() {}
    removeEventListener() {}
  }
  t.after(() => { delete globalThis.Worker; });
  const controller = new AbortController();
  const { pool } = await poolWith(Control, owner(), { signal: controller.signal });
  controller.abort(new Error("abort probe"));
  const failure = await pool.terminated.then(() => { throw new Error("terminated 不应 resolve"); }, error => error);
  assert.ok(failure instanceof AggregateError);
  assert.match(String(failure.errors[0]), /abort probe/);
  await assert.rejects(pool.close(), error => error === failure);
});

test("startup 清理失败被 await 并与原始启动错误聚合", async t => {
  class Control {
    postMessage() { throw new Error("startup post failed"); }
    terminate() { throw new Error("startup terminate failed"); }
  }
  t.after(() => { delete globalThis.Worker; });
  globalThis.Worker = Control;
  await assert.rejects(startPool({ width: 1 }, owner()), error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message, "池启动失败且清理失败");
    assert.match(error.errors[0].message, /startup post failed/);
    assert.match(error.errors[1].message, /startup terminate failed/);
    return true;
  });
});

test("messageerror 不等 Control ack，直接终止并交付原始错误", async t => {
  let terminations = 0;
  class Control {
    postMessage(message) { if (message.abort) throw new Error("messageerror 不应再发 abort"); }
    terminate() { terminations++; }
  }
  t.after(() => { delete globalThis.Worker; });
  const { pool, worker } = await poolWith(Control);
  const closing = pool.close();
  worker.onmessageerror();
  await assert.rejects(pool.terminated, /Control Worker/);
  await assert.rejects(closing, /Control Worker/);
  assert.equal(terminations, 1);
});
