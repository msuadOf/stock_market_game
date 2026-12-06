import assert from "node:assert/strict";
import test from "node:test";
import { createPublicationQueue } from "./libos-product-parity.mjs";

function fakeClock(timeoutMs = 10_000) {
  let time = 0, nextId = 1, polls = 0;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  return {
    get polls() { return polls; },
    get pendingTimers() { return timers.size; },
    options: {
      timeoutMs,
      now: () => time,
      schedule(callback, ms) {
        const id = nextId++;
        timers.set(id, { at: time + ms, callback });
        return id;
      },
      cancel(id) { timers.delete(id); },
    },
    async advance(ms) {
      const end = time + ms;
      while (true) {
        const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        const [id, timer] = due;
        timers.delete(id);
        time = timer.at;
        polls++;
        timer.callback();
        await flush();
      }
      time = end;
      await flush();
    },
    flush,
  };
}

async function settled(promise) {
  const state = promise.then((value) => ({ value }), (error) => ({ error }));
  for (let i = 0; i < 6; i++) await Promise.resolve();
  return Promise.race([state, new Promise((resolve) => setImmediate(() => resolve(undefined)))]);
}

test("已入队发布立即可取且不启动轮询", async () => {
  const clock = fakeClock();
  const queue = createPublicationQueue(clock.options);
  queue.publish({ generation: 2, lease: "current", value: 1 });
  assert.deepEqual(await queue.take(), { generation: 2, lease: "current", value: 1 });
  assert.equal(clock.pendingTimers, 0);
  assert.equal(clock.polls, 0);
});

test("waiter 注册后发布到达立即唤醒，不等固定轮询间隔", async () => {
  const clock = fakeClock();
  const queue = createPublicationQueue(clock.options);
  const pending = queue.take();
  assert.equal(await settled(pending), undefined);
  const update = { generation: 2, lease: "current", value: 2 };
  queue.publish(update);
  assert.deepEqual(await settled(pending), { value: update });
  assert.equal(clock.polls, 0);
  assert.equal(clock.pendingTimers, 0);
});

test("发布先于 waiter 注册不丢失，并按 FIFO 返回", async () => {
  const clock = fakeClock();
  const queue = createPublicationQueue(clock.options);
  queue.publish({ value: 1 });
  queue.publish({ value: 2 });
  queue.publish({ value: 3 });
  assert.deepEqual(await queue.take(), { value: 1 });
  assert.deepEqual(await queue.take(), { value: 2 });
  assert.deepEqual(await queue.take(), { value: 3 });
  assert.equal(clock.polls, 0);
});

test("多个 waiter 按注册顺序接收连续发布", async () => {
  const clock = fakeClock();
  const queue = createPublicationQueue(clock.options);
  const first = settled(queue.take()), second = settled(queue.take());
  queue.publish({ value: 1 });
  queue.publish({ value: 2 });
  assert.deepEqual(await first, { value: { value: 1 } });
  assert.deepEqual(await second, { value: { value: 2 } });
  assert.equal(clock.pendingTimers, 0);
});

test("过期 generation 或 lease 的排队发布与等待中发布都被过滤", async () => {
  const clock = fakeClock();
  const queue = createPublicationQueue({
    ...clock.options,
    isCurrent: (update) => update.generation === 2 && update.lease === "current",
  });
  queue.publish({ generation: 1, lease: "current", value: "旧世代" });
  queue.publish({ generation: 2, lease: "released", value: "旧租约" });
  queue.publish({ generation: 2, lease: "current", value: "排队当前发布" });
  assert.deepEqual(await queue.take(), { generation: 2, lease: "current", value: "排队当前发布" });
  const pending = queue.take();
  queue.publish({ generation: 1, lease: "current", value: "等待期旧世代" });
  assert.equal(await settled(pending), undefined);
  queue.publish({ generation: 2, lease: "current", value: "当前" });
  assert.deepEqual(await settled(pending), { value: { generation: 2, lease: "current", value: "当前" } });
});

test("已有 failure 立即拒绝，等待中 failure 显式唤醒", async () => {
  const clock = fakeClock();
  let failure;
  const queue = createPublicationQueue({ ...clock.options, getFailure: () => failure });
  failure = new Error("Worker 故障");
  await assert.rejects(queue.take(), /Worker 故障/);
  failure = undefined;
  const waiting = settled(queue.take());
  const fatal = new Error("等待期 Worker 故障");
  queue.fail(fatal);
  assert.deepEqual(await waiting, { error: fatal });
  assert.equal(clock.pendingTimers, 0);
});

test("无发布时保持 10 秒独立硬超时并清理定时器", async () => {
  const clock = fakeClock();
  const queue = createPublicationQueue(clock.options);
  const pending = queue.take();
  await clock.advance(9_999);
  assert.equal(await settled(pending), undefined);
  await clock.advance(1);
  assert.match((await settled(pending)).error?.message, /未发布已单步提交的协议更新/);
  assert.equal(clock.pendingTimers, 0);
});
