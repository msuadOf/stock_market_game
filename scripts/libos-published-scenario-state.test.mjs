import assert from "node:assert/strict";
import test from "node:test";
import * as parity from "./libos-product-parity.mjs";
import { createProtocolState } from "../apps/web/src/host/protocol/types.ts";
import { reduceEngineUpdate } from "../apps/web/src/host/protocol/reduce.ts";
import { parseBaselineWorkingOrders } from "../apps/web/src/host/protocol/runtime-delta.ts";
import { baseState, frame, snapshot as fixtureSnapshot, tickBatch } from "../apps/web/src/host/protocol-test-fixtures.ts";

const snapshot = (tick, seq) => ({ tick, seq, markets: { "000001": {} }, accounts: {}, positions: {} });
const baseline = (generation = "1", tick = 0, seq = 0) => ({
  type: "baseline", generation, snapshot: snapshot(tick, seq), civilDate: "2026-12-08",
  catalogResolver: { generation }, securities: [{ code: "000001" }], publicPublicationIds: ["publication-1"],
  workingOrders: [],
});

function fixture({ failReduce = false, failParse = false, failRefresh = false } = {}) {
  const calls = { reduce: 0, parse: 0, create: 0, refresh: 0 };
  const createPublishedScenarioState = parity.createPublishedScenarioState;
  assert.equal(typeof createPublishedScenarioState, "function", "缺少可序列化注入的 published scenario 投影");
  const projection = createPublishedScenarioState({
    createProtocolState(value, generation, catalogResolver) {
      calls.create += 1;
      return { cursor: { generation, tick: value.tick, seq: value.seq }, snapshot: value, catalogResolver,
        securities: [], publicPublicationIds: [], playerWorkingOrders: {}, playerOrdersReady: false };
    },
    parseBaselineWorkingOrders(value, markets) {
      calls.parse += 1;
      if (failParse && value === "bad") throw new Error("workingOrders 解析失败");
      assert.deepEqual(markets, { "000001": {} });
      return value;
    },
    reduceEngineUpdate(state, generation, update) {
      calls.reduce += 1;
      if (failReduce) throw new Error("reducer 失败");
      assert.equal(state.cursor.generation, generation, "generation 不匹配必须显式失败");
      if (Object.hasOwn(update, "TickBatch")) {
        const tick = update.TickBatch.tick;
        return { kind: "applied", state: { ...state, cursor: { generation, tick, seq: state.cursor.seq + 1 },
          snapshot: snapshot(tick, state.cursor.seq + 1) } };
      }
      if (Object.hasOwn(update, "CivilUpdate")) {
        return { kind: "applied", state: { ...state, cursor: { generation, tick: state.cursor.tick, seq: state.cursor.seq + 1 },
          snapshot: snapshot(state.cursor.tick, state.cursor.seq + 1) } };
      }
      throw new Error("未知更新");
    },
  });
  return { projection, calls, refresh: async () => {
    calls.refresh += 1;
    if (failRefresh) throw new Error("refresh 失败");
    projection.installBaseline(baseline());
  } };
}

test("baseline 安装恢复完整快照并 hydration workingOrders", () => {
  const { projection } = fixture();
  projection.installBaseline(baseline());
  assert.deepEqual(projection.currentState(), {
    cursor: { generation: "1", tick: 0, seq: 0 }, snapshot: snapshot(0, 0),
    catalogResolver: { generation: "1" }, securities: [{ code: "000001" }],
    publicPublicationIds: ["publication-1"], playerWorkingOrders: [], playerOrdersReady: true,
  });
});

test("连续 TickBatch 直接返回投影且不 refresh", async () => {
  const { projection, calls, refresh } = fixture();
  let refreshes = 0;
  projection.installBaseline(baseline());
  projection.applyUpdate("1", { TickBatch: { tick: 1 } });
  projection.applyUpdate("1", { TickBatch: { tick: 2 } });
  const state = await projection.state(async () => { refreshes += 1; await refresh(); });
  assert.deepEqual([state.tick, state.seq, state.civilDate], [2, 2, "2026-12-08"]);
  assert.equal(refreshes, 0);
  assert.equal(calls.reduce, 2);
});

test("CivilUpdate 后必须 refresh 并采用新基线自然日", async () => {
  const { projection, refresh } = fixture();
  projection.installBaseline(baseline());
  projection.applyUpdate("1", { CivilUpdate: {} });
  await projection.state(async () => {
    await refresh();
    projection.installBaseline({ ...baseline("1", 0, 1), civilDate: "2026-12-09" });
  });
  assert.equal(projection.refreshNeeded(), false);
  assert.equal((await projection.state(async () => assert.fail("不得重复 refresh"))).civilDate, "2026-12-09");
});

test("refresh 失败不覆盖旧投影且保持待刷新标记", async () => {
  const { projection } = fixture();
  projection.installBaseline(baseline());
  projection.applyUpdate("1", { CivilUpdate: {} });
  const before = projection.currentState();
  await assert.rejects(projection.state(async () => { throw new Error("refresh 失败"); }), /refresh 失败/);
  assert.equal(projection.currentState(), before);
  assert.equal(projection.refreshNeeded(), true);
});

test("启动和 restore 后 invalidate 各触发一次 refresh", async () => {
  const { projection, refresh } = fixture();
  let refreshes = 0;
  const state = () => projection.state(async () => { refreshes += 1; await refresh(); });
  assert.deepEqual(await state(), { ...snapshot(0, 0), civilDate: "2026-12-08" });
  assert.equal(refreshes, 1);
  projection.invalidate();
  await state();
  assert.equal(refreshes, 2);
});

test("reducer 抛错保持 current/civilDate/refreshNeeded 原子不变", () => {
  const failing = fixture({ failReduce: true });
  failing.projection.installBaseline(baseline());
  const before = failing.projection.currentState();
  assert.throws(() => failing.projection.applyUpdate("1", { TickBatch: { tick: 1 } }), /reducer 失败/);
  assert.equal(failing.projection.currentState(), before);
  assert.equal(failing.projection.refreshNeeded(), false);
});

test("workingOrders 解析失败不安装或替换基线", () => {
  const failing = fixture({ failParse: true });
  failing.projection.installBaseline(baseline("2", 3, 4));
  const before = failing.projection.currentState();
  assert.throws(() => failing.projection.installBaseline({ ...baseline("3"), workingOrders: "bad" }), /workingOrders 解析失败/);
  assert.equal(failing.projection.currentState(), before);
});

test("无基线和 generation 不匹配显式失败", async () => {
  const { projection } = fixture();
  assert.throws(() => projection.applyUpdate("1", { TickBatch: { tick: 1 } }), /没有已安装的 baseline/);
  await assert.rejects(projection.state(async () => {}), /refresh 后仍没有已安装的 baseline/);
  projection.installBaseline(baseline());
  assert.throws(() => projection.applyUpdate("2", { TickBatch: { tick: 1 } }), /generation 不匹配/);
  const failing = fixture({ failRefresh: true });
  await assert.rejects(failing.projection.state(failing.refresh), /refresh 失败/);
});

test("exact-retry 不改变投影对象或 civilDate", () => {
  const createPublishedScenarioState = parity.createPublishedScenarioState;
  const projection = createPublishedScenarioState({
    createProtocolState: (value, generation) => ({ cursor: { generation }, snapshot: value }),
    parseBaselineWorkingOrders: () => [],
    reduceEngineUpdate: (state) => ({ kind: "exact-retry", state }),
  });
  projection.installBaseline(baseline());
  const before = projection.currentState();
  projection.applyUpdate("1", { TickBatch: { tick: 1 } });
  assert.equal(projection.currentState(), before);
});

test("生产 reducer 在真实 baseline 上保持 TickBatch 投影一致", () => {
  const fixture = baseState();
  const initial = createProtocolState(fixture.snapshot, "1", fixture.catalogResolver);
  const projection = parity.createPublishedScenarioState({ createProtocolState, parseBaselineWorkingOrders, reduceEngineUpdate });
  projection.installBaseline({ type: "baseline", generation: "1", snapshot: initial.snapshot,
    catalogResolver: initial.catalogResolver, securities: [], publicPublicationIds: [], workingOrders: [] });
  const update = tickBatch([frame(1, 0, [0])], fixtureSnapshot(1, 1));
  const expected = reduceEngineUpdate(initial, "1", update);
  assert.equal(expected.kind, "applied");
  projection.applyUpdate("1", update);
  assert.deepEqual(projection.currentState().snapshot, expected.state.snapshot);
  assert.deepEqual(projection.currentState().cursor, expected.state.cursor);
  assert.equal(projection.refreshNeeded(), false);
});

test("辅助函数可序列化注入且自包含", () => {
  const source = parity.createPublishedScenarioState.toString();
  const injected = (0, eval)("(" + source + ")");
  const projection = injected({
    createProtocolState: (value, generation) => ({ snapshot: value, cursor: { generation } }),
    parseBaselineWorkingOrders: () => ({}),
    reduceEngineUpdate: (state) => ({ kind: "applied", state }),
  });
  projection.installBaseline(baseline());
  assert.equal(projection.currentState().snapshot.tick, 0);
});
