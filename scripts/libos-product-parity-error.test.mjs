import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  browserFailureFromError, browserOutcomeValue, runBrowserScenario,
} from "./libos-product-parity.mjs";

function hostFailure() {
  return Object.assign(new Error("Worker 拒绝 step", { cause: new Error("协议底层原因") }), {
    name: "HostFailure", stack: "HostFailure: Worker 拒绝 step\n    at worker-host.ts:42:7",
    code: "STEP_REJECTED", where: "web.host.worker.stepOnceForE2E",
    context: { tick: 17, operation: "step" }, recoverable: false,
    recoveryActions: ["重新启动会话"],
  });
}

function wire(value) {
  return JSON.parse(JSON.stringify(value));
}

test("Browser scenario 与 cleanup 同时失败时跨 JSON 保留完整嵌套错误", { timeout: 10_000 }, async () => {
  const failure = await runBrowserScenario({
    serializeError: browserFailureFromError,
    async run() { throw hostFailure(); },
    async cleanup() { throw new TypeError("Worker 回收失败", { cause: new Error("释放句柄超时") }); },
  });
  assert.equal(failure.ok, false);
  const received = wire(failure);
  assert.equal(received.error.name, "AggregateError");
  assert.equal(received.error.message, "Browser 对照和 Worker 回收均失败");
  assert.deepEqual(received.error.errors.map(({ name }) => name), ["HostFailure", "TypeError"]);
  assert.throws(() => browserOutcomeValue(received), (error) => {
    assert.equal(error.name, "AggregateError");
    assert.equal(error.message, received.error.message);
    assert.match(error.stack, /AggregateError/);
    assert.equal(error.errors.length, 2);
    const [scenario, cleanup] = error.errors;
    for (const key of ["name", "message", "stack", "cause"]) assert.ok(scenario[key] !== undefined, key);
    assert.equal(scenario.cause.message, "协议底层原因");
    assert.equal(scenario.code, "STEP_REJECTED");
    assert.equal(scenario.where, "web.host.worker.stepOnceForE2E");
    assert.deepEqual(scenario.context, { tick: 17, operation: "step" });
    assert.equal(scenario.recoverable, false);
    assert.deepEqual(scenario.recoveryActions, ["重新启动会话"]);
    assert.equal(cleanup.name, "TypeError");
    assert.equal(cleanup.message, "Worker 回收失败");
    assert.match(cleanup.stack, /TypeError: Worker 回收失败/);
    assert.equal(cleanup.cause.message, "释放句柄超时");
    assert.deepEqual(error.details, received.error);
    return true;
  });
});

test("Browser 单一 HostFailure 不依赖 Error.cause 传输", async () => {
  const failure = wire(await runBrowserScenario({
    serializeError: browserFailureFromError,
    async run() { throw hostFailure(); }, async cleanup() {},
  }));
  assert.equal(failure.ok, false);
  assert.throws(() => browserOutcomeValue(failure), (error) => {
    assert.equal(error.name, "HostFailure");
    assert.equal(error.code, "STEP_REJECTED");
    assert.equal(error.where, "web.host.worker.stepOnceForE2E");
    assert.deepEqual(error.context, { tick: 17, operation: "step" });
    assert.equal(error.recoverable, false);
    assert.deepEqual(error.recoveryActions, ["重新启动会话"]);
    assert.equal(error.cause.message, "协议底层原因");
    return true;
  });
});

test("Browser 正常 witness 与单独 cleanup 失败保持明确结果", async () => {
  const witness = { path: "browser-worker-shared-wasm", checkpoint: { tick: 17 } };
  assert.deepEqual(await runBrowserScenario({ serializeError: browserFailureFromError, async run() { return witness; }, async cleanup() {} }),
    { ok: true, value: witness });
  assert.equal(browserOutcomeValue(witness), witness);
  const failure = await runBrowserScenario({ serializeError: browserFailureFromError, async run() { return witness; }, async cleanup() { throw new Error("释放失败"); } });
  assert.equal(failure.ok, false);
  assert.throws(() => browserOutcomeValue(wire(failure)), /释放失败/);
});

test("Browser 序列化保留 AggregateError 并显式报告循环 cause", () => {
  const cyclic = new Error("循环");
  cyclic.cause = cyclic;
  const serialized = browserFailureFromError(cyclic);
  assert.equal(serialized.ok, false);
  assert.equal(serialized.error.cause.circular, true);
  assert.throws(() => browserOutcomeValue(wire(serialized)), /循环/);
});

test("Browser 非 Error 抛出与 throw undefined 不丢失", async () => {
  const undefinedFailure = wire(await runBrowserScenario({
    serializeError: browserFailureFromError,
    async run() { throw undefined; }, async cleanup() {},
  }));
  assert.equal(undefinedFailure.ok, false);
  assert.throws(() => browserOutcomeValue(undefinedFailure), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /undefined/);
    return true;
  });
  const hostFailure = {
    code: "WORKER_FATAL", where: "worker-host.step", message: "Worker 已终态",
    cause: { code: 3018, message: "存档日期未就绪" }, context: { tick: 17 },
    recoverable: false, recoveryActions: ["创建新会话"],
  };
  const failure = wire(await runBrowserScenario({
    serializeError: browserFailureFromError,
    async run() { throw hostFailure; }, async cleanup() {},
  }));
  assert.throws(() => browserOutcomeValue(failure), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.code, hostFailure.code);
    assert.equal(error.where, hostFailure.where);
    assert.deepEqual(error.context, hostFailure.context);
    assert.equal(error.recoverable, false);
    assert.deepEqual(error.recoveryActions, hostFailure.recoveryActions);
    assert.deepEqual(error.cause, hostFailure.cause);
    return true;
  });
});

test("Browser 注入函数不依赖 Node 闭包", async () => {
  const context = {};
  const runner = runInNewContext(`(${runBrowserScenario.toString()})`, context);
  const serializeError = runInNewContext(`(${browserFailureFromError.toString()})`, context);
  const failure = await runner({
    run: runInNewContext("(async () => { throw new Error('scenario'); })", context),
    cleanup: runInNewContext("(async () => { throw new Error('cleanup'); })", context),
    serializeError,
  });
  assert.equal(failure.ok, false);
  assert.throws(() => browserOutcomeValue(wire(failure)), /Browser 对照和 Worker 回收均失败/);
});
