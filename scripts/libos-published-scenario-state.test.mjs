import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as parity from "./libos-product-parity.mjs";
import { createProtocolState } from "../apps/web/src/host/protocol/types.ts";
import { reduceEngineUpdate } from "../apps/web/src/host/protocol/reduce.ts";
import { parseBaselineWorkingOrders } from "../apps/web/src/host/protocol/runtime-delta.ts";
import { parseProtocolSnapshot } from "../apps/web/src/host/protocol/parse.ts";
import { defaultCatalogFixture } from "../apps/web/src/host/catalog-test-fixture.ts";
import {
  FIXTURE_STOCK_CODE,
  FIXTURE_STOCK_ID,
  baseState,
  civilUpdate,
  dailyCandle,
  frame,
  market,
  mirrorOrigin,
  securities,
  snapshot as fixtureSnapshot,
  tickBatch,
  timeseries,
} from "../apps/web/src/host/protocol-test-fixtures.ts";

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
          snapshot: snapshot(tick, state.cursor.seq + 1) },
        update: { kind: "tick-batch", frames: [], runtimeSnapshot: null, runtimeDelta: null } };
      }
      if (Object.hasOwn(update, "CivilUpdate")) {
        const nextSnapshot = snapshot(state.cursor.tick, state.cursor.seq + 1);
        const refresh = { snapshot: nextSnapshot, securities: [{ code: "000001" }], public_publication_ids: ["publication-2"] };
        return { kind: "applied", state: { ...state, cursor: { generation, tick: state.cursor.tick, seq: state.cursor.seq + 1 },
          snapshot: nextSnapshot, playerWorkingOrders: {}, playerOrdersReady: false },
        update: { kind: "civil-update", update: { civil_date: "2026-12-09", refresh }, refresh, intraday: [] } };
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

test("Browser callback 不在夹具层重复 normalizeSerdeValue", async () => {
  const source = await readFile(new URL("./libos-product-parity.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /normalizeSerdeValue\(update\.update/u,
    "Browser callback 必须先归一化再交给 reducer，导致每个 update 归一化两次");
});

test("原始 Map/BigInt update 只归一化一次且 queue 收到 normalized update", () => {
  const initial = createProtocolState(parseProtocolSnapshot(fixtureSnapshot(0, 0), "test.raw", defaultCatalogFixture), "1", defaultCatalogFixture);
  const projection = parity.createPublishedScenarioState({ createProtocolState, parseBaselineWorkingOrders, reduceEngineUpdate });
  projection.installBaseline({ type: "baseline", generation: "1", snapshot: initial.snapshot,
    catalogResolver: initial.catalogResolver, securities: [], publicPublicationIds: [], workingOrders: [] });
  class CountingMap extends Map {
    iterations = 0;
    *[Symbol.iterator]() {
      this.iterations += 1;
      yield* super[Symbol.iterator]();
    }
  }
  const markets = new CountingMap([["0", market()]]);
  const raw = tickBatch([{ ...frame(1, 0, [0]), tick: 1n }], null);
  raw.TickBatch.frames[0].timeseries_payload = { ...raw.TickBatch.frames[0].timeseries_payload, markets };
  const published = [];
  parity.applyPublishedScenarioUpdate(projection, { publish: (update) => published.push(update) }, { generation: "1", update: raw });
  assert.equal(markets.iterations, 1, "原始 Map 只能被 reducer 的 parseEngineUpdate 遍历一次");
  assert.equal(published.length, 1);
  assert.equal(published[0].kind, "tick-batch");
  assert.equal(published[0].frames[0].markets[FIXTURE_STOCK_CODE].last_price, "1000");
  assert.equal(typeof published[0].frames[0].markets[FIXTURE_STOCK_CODE].last_price, "string");
});

test("publication queue 接收 normalized update 但向权威夹具返回原始 wire update", async () => {
  const raw = { TickBatch: { frames: [] } };
  const normalized = { kind: "tick-batch", frames: [] };
  const projection = { applyUpdate(generation, update) {
    assert.equal(generation, "1");
    assert.equal(update, raw);
    return normalized;
  } };
  const queue = parity.createPublicationQueue();
  parity.applyPublishedScenarioUpdate(projection, queue, { generation: "1", update: raw });
  assert.equal(await queue.take(), raw, "权威事实比较必须保留原始 wire 形态与事实顺序");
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

test("CivilUpdate 后不 refresh，并从 envelope 重建同游标 baseline", async () => {
  const { projection, calls } = fixture();
  projection.installBaseline({ ...baseline(), workingOrders: [{ id: 7 }] });
  projection.applyUpdate("1", { CivilUpdate: {} });
  assert.equal(projection.refreshNeeded(), false);
  const state = await projection.state(async () => assert.fail("CivilUpdate 不得调用 host.refreshBaseline"));
  assert.deepEqual([state.tick, state.seq, state.civilDate], [0, 1, "2026-12-09"]);
  assert.deepEqual(projection.currentState().securities, [{ code: "000001" }]);
  assert.deepEqual(projection.currentState().publicPublicationIds, ["publication-2"]);
  assert.equal(Object.keys(projection.currentState().playerWorkingOrders).length, 0);
  assert.equal(projection.currentState().playerOrdersReady, true);
  assert.equal(calls.refresh, 0);
});

test("显式 refresh 失败不覆盖旧投影且保持待刷新标记", async () => {
  const { projection } = fixture();
  projection.installBaseline(baseline());
  projection.invalidate();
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

test("reducer 抛错保持 current/civilDate/refreshNeeded 原子不变", async () => {
  const failing = fixture({ failReduce: true });
  failing.projection.installBaseline(baseline());
  const before = failing.projection.currentState();
  const beforeState = await failing.projection.state(async () => assert.fail("基线已安装，不得 refresh"));
  assert.throws(() => failing.projection.applyUpdate("1", { TickBatch: { tick: 1 } }), /reducer 失败/);
  assert.equal(failing.projection.currentState(), before);
  assert.deepEqual(await failing.projection.state(async () => assert.fail("失败后不得 refresh")), beforeState);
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

test("exact-retry 发布 normalized update 且 queue 保留原始 wire update，不改变投影对象或 civilDate", async () => {
  const createPublishedScenarioState = parity.createPublishedScenarioState;
  const normalized = { kind: "tick-batch", frames: [] };
  const raw = { TickBatch: { tick: 1, frames: [] } };
  const projection = createPublishedScenarioState({
    createProtocolState: (value, generation) => ({ cursor: { generation }, snapshot: value }),
    parseBaselineWorkingOrders: () => [],
    reduceEngineUpdate: (state, generation, update) => {
      assert.equal(generation, "1");
      assert.equal(update, raw);
      return { kind: "exact-retry", state, update: normalized };
    },
  });
  projection.installBaseline(baseline());
  const before = projection.currentState();
  const beforeState = await projection.state(async () => assert.fail("基线已安装，不得 refresh"));
  const queue = parity.createPublicationQueue();
  const publishCalls = [];
  const publications = { publish(...args) {
    publishCalls.push(args);
    queue.publish(...args);
  } };
  assert.equal(parity.applyPublishedScenarioUpdate(projection, publications, { generation: "1", update: raw }), normalized);
  assert.equal(publishCalls.length, 1, "exact-retry 仍须发布一次 normalized update");
  assert.equal(publishCalls[0][0], normalized);
  assert.equal(publishCalls[0][1], raw);
  assert.equal(await queue.take(), raw, "权威事实比较必须保留原始 wire 形态与事实顺序");
  assert.equal(projection.currentState(), before);
  assert.deepEqual(await projection.state(async () => assert.fail("exact-retry 后不得 refresh")), beforeState);
  assert.equal(beforeState.civilDate, "2026-12-08");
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

test("真实 reducer 多拍 TickBatch（OrderAccepted/Trade/OrderCanceled）+ CivilUpdate + load/restore 跨世代一致性", async () => {
  const projection = parity.createPublishedScenarioState({
    createProtocolState,
    parseBaselineWorkingOrders,
    reduceEngineUpdate,
  });

  const wireAccount = (cash, reservedCash, qty, t1Locked, reservedSellQty) => ({
    cash,
    reserved_cash: reservedCash,
    positions: {
      [String(FIXTURE_STOCK_ID)]: {
        qty,
        t1_locked: t1Locked,
        invested_cents: "200000",
        recovered_cents: "0",
      },
    },
    reserved_sell_qty: reservedSellQty === 0 ? {} : { [String(FIXTURE_STOCK_ID)]: reservedSellQty },
  });

  const wireSnapshotWithAccount = (tick, seq, day, account, lastPrice = "1000") => ({
    ...fixtureSnapshot(tick, seq),
    day,
    markets: { [String(FIXTURE_STOCK_ID)]: { ...market(), last_price: lastPrice } },
    accounts: { "0": account },
  });

  // 世代 1 初始权威基线：cash=500000, reserved_cash=0, qty=200, t1_locked=0, reserved_sell_qty=0
  const gen1Snap0 = parseProtocolSnapshot(
    wireSnapshotWithAccount(0, 0, 0, wireAccount("500000", "0", 200, 0, 0)),
    "test.gen1.baseline0",
    defaultCatalogFixture,
  );
  projection.installBaseline({
    type: "baseline",
    generation: "1",
    snapshot: gen1Snap0,
    civilDate: "2030-01-02",
    catalogResolver: defaultCatalogFixture,
    securities: securities(),
    publicPublicationIds: ["pub-1"],
    workingOrders: [],
  });

  // 第 1 拍：OrderAccepted（买单冻结 100000 分），runtime_delta 更新现金冻结与工作委托
  const tick1Account = wireAccount("500000", "100000", 200, 0, 0);
  const tick1Batch = tickBatch(
    [{
      tick: 1,
      seq_from: 0,
      seq_to: 1,
      facts: [{
        key: { phase_rank: 4, entity: { Account: "0" }, source: "Sealed", local_event_index: 0 },
        event: {
          OrderAccepted: {
            seq: 1,
            account: "0",
            code: FIXTURE_STOCK_ID,
            id: 101,
            side: "Buy",
            price: "1000",
            remaining_qty: 100,
          },
        },
      }],
      timeseries_payload: timeseries(1),
    }],
    null,
    {
      seq_from: 0,
      seq_to: 1,
      tick: 1,
      day: 0,
      phase: "Continuous",
      mirror_origin: mirrorOrigin(1),
      accounts: { "0": tick1Account },
      working_orders: {
        reset: true,
        upserts: [{
          id: 101,
          code: FIXTURE_STOCK_ID,
          side: "Buy",
          price: "1000",
          remainingQty: 100,
          venue: "Continuous",
          frozen: "Cash",
        }],
        removed: [],
      },
    },
  );
  projection.applyUpdate("1", tick1Batch);

  // 第 2 拍：Trade + OrderAccepted（卖单挂单冻结 100 股，买单部分成交增加 T+1 锁定持仓，最新价 1050）
  const tick2Account = wireAccount("450000", "50000", 250, 50, 100);
  const tick2Timeseries = timeseries(2);
  tick2Timeseries.markets = { [String(FIXTURE_STOCK_ID)]: { ...market(), last_price: "1050" } };
  tick2Timeseries.active_daily_candles = { [String(FIXTURE_STOCK_ID)]: { ...dailyCandle(), close: "1050", high: "1050" } };
  const tick2Batch = tickBatch(
    [{
      tick: 2,
      seq_from: 1,
      seq_to: 3,
      facts: [
        {
          key: { phase_rank: 4, entity: { Stock: FIXTURE_STOCK_ID }, source: "Sealed", local_event_index: 0 },
          event: { Trade: { seq: 2, code: FIXTURE_STOCK_ID, price: "1000", qty: 50, maker: "1", taker: "0" } },
        },
        {
          key: { phase_rank: 4, entity: { Account: "0" }, source: "Sealed", local_event_index: 1 },
          event: {
            OrderAccepted: {
              seq: 3,
              account: "0",
              code: FIXTURE_STOCK_ID,
              id: 102,
              side: "Sell",
              price: "1050",
              remaining_qty: 100,
            },
          },
        },
      ],
      timeseries_payload: tick2Timeseries,
    }],
    null,
    {
      seq_from: 1,
      seq_to: 3,
      tick: 2,
      day: 0,
      phase: "Continuous",
      mirror_origin: mirrorOrigin(2),
      accounts: { "0": tick2Account },
      working_orders: {
        reset: false,
        upserts: [
          {
            id: 101,
            code: FIXTURE_STOCK_ID,
            side: "Buy",
            price: "1000",
            remainingQty: 50,
            venue: "Continuous",
            frozen: "Cash",
          },
          {
            id: 102,
            code: FIXTURE_STOCK_ID,
            side: "Sell",
            price: "1050",
            remainingQty: 100,
            venue: "Continuous",
            frozen: "Shares",
          },
        ],
        removed: [],
      },
    },
  );
  projection.applyUpdate("1", tick2Batch);

  // 第 3 拍：OrderCanceled（撤掉买单 101，释放剩余冻结现金 50000）
  const tick3Account = wireAccount("450000", "0", 250, 50, 100);
  const tick3Timeseries = timeseries(3);
  tick3Timeseries.markets = { [String(FIXTURE_STOCK_ID)]: { ...market(), last_price: "1050" } };
  const tick3Batch = tickBatch(
    [{
      tick: 3,
      seq_from: 3,
      seq_to: 4,
      facts: [{
        key: { phase_rank: 4, entity: { Account: "0" }, source: "Sealed", local_event_index: 0 },
        event: { OrderCanceled: { seq: 4, account: "0", code: FIXTURE_STOCK_ID, id: 101, remaining_qty: 50 } },
      }],
      timeseries_payload: tick3Timeseries,
    }],
    null,
    {
      seq_from: 3,
      seq_to: 4,
      tick: 3,
      day: 0,
      phase: "Continuous",
      mirror_origin: mirrorOrigin(3),
      accounts: { "0": tick3Account },
      working_orders: {
        reset: false,
        upserts: [],
        removed: [101],
      },
    },
  );
  projection.applyUpdate("1", tick3Batch);

  // 与权威基线逐字段比对
  const authoritativeSnap3 = parseProtocolSnapshot(
    wireSnapshotWithAccount(3, 4, 0, tick3Account, "1050"),
    "test.gen1.baseline3",
    defaultCatalogFixture,
  );
  let refreshCount = 0;
  const projected3 = await projection.state(async () => { refreshCount += 1; });
  assert.equal(refreshCount, 0);
  assert.equal(projected3.tick, authoritativeSnap3.tick);
  assert.equal(projected3.seq, authoritativeSnap3.seq);
  assert.equal(projected3.civilDate, "2030-01-02");
  assert.deepEqual(projected3.markets[FIXTURE_STOCK_CODE], authoritativeSnap3.markets[FIXTURE_STOCK_CODE]);
  assert.equal(projected3.accounts[0].cash, authoritativeSnap3.accounts[0].cash);
  assert.equal(projected3.accounts[0].reserved_cash, authoritativeSnap3.accounts[0].reserved_cash);
  assert.deepEqual(
    projected3.accounts[0].positions[FIXTURE_STOCK_CODE],
    authoritativeSnap3.accounts[0].positions[FIXTURE_STOCK_CODE],
  );
  assert.deepEqual(projected3.accounts[0].reserved_sell_qty, authoritativeSnap3.accounts[0].reserved_sell_qty);
  assert.deepEqual(Object.keys(projection.currentState().playerWorkingOrders), ["102"]);

  // 日结 CivilUpdate：需把 cursor 对齐到 tick=3, seq=4
  const baseCivil = civilUpdate().CivilUpdate;
  const civilAccountAfterClose = wireAccount("450000", "0", 250, 0, 0);
  const civilSnap = wireSnapshotWithAccount(3, 5, 1, civilAccountAfterClose, "1050");
  const civilMsg = {
    CivilUpdate: {
      ...baseCivil,
      tick: 3,
      seq_from: 4,
      seq_to: 5,
      facts: [{
        key: { phase_rank: 6, entity: "Session", source: "Session", local_event_index: 0 },
        event: {
          CivilDateAdvanced: {
            seq: 5,
            settled_date: "2030-01-02",
            next_date: "2030-01-03",
            next_status: "Trading",
          },
        },
      }],
      refresh: {
        ...baseCivil.refresh,
        ticks_per_day: 3,
        snapshot: civilSnap,
        intraday: [
          tick1Batch.TickBatch.frames[0],
          tick2Batch.TickBatch.frames[0],
          tick3Batch.TickBatch.frames[0],
        ],
      },
    },
  };
  const referenceProjection = parity.createPublishedScenarioState({ createProtocolState, parseBaselineWorkingOrders, reduceEngineUpdate });
  referenceProjection.installBaseline({ type: "baseline", generation: "1", snapshot: gen1Snap0,
    catalogResolver: defaultCatalogFixture, securities: securities(), publicPublicationIds: ["pub-1"], workingOrders: [] });
  referenceProjection.applyUpdate("1", tick1Batch);
  referenceProjection.applyUpdate("1", tick2Batch);
  referenceProjection.applyUpdate("1", tick3Batch);
  projection.applyUpdate("1", civilMsg);
  referenceProjection.applyUpdate("1", civilMsg);
  assert.equal(projection.refreshNeeded(), false);

  const civilBaselineSnap = parseProtocolSnapshot(civilSnap, "test.gen1.civil", defaultCatalogFixture);
  refreshCount = 0;
  const afterCivil = await projection.state(async () => { refreshCount += 1; });
  assert.equal(refreshCount, 0);
  const referenceAfterCivil = await referenceProjection.state(async () => {
    referenceProjection.installBaseline({
      type: "baseline",
      generation: "1",
      snapshot: civilBaselineSnap,
      civilDate: "2030-01-03",
      catalogResolver: defaultCatalogFixture,
      securities: securities(),
      publicPublicationIds: ["pub-2"],
      workingOrders: [],
    });
  });
  assert.deepEqual(projection.currentState(), referenceProjection.currentState());
  assert.deepEqual(afterCivil, referenceAfterCivil);
  assert.equal(afterCivil.tick, 3);
  assert.equal(afterCivil.seq, 5);
  assert.equal(afterCivil.civilDate, "2030-01-03");
  assert.equal(afterCivil.accounts[0].positions[FIXTURE_STOCK_CODE].t1_locked, 0);
  assert.deepEqual(afterCivil.accounts[0].reserved_sell_qty, civilBaselineSnap.accounts[0].reserved_sell_qty);

  // load/restore 跨世代切换（generation "1" -> "2"，恢复到旧 tick/seq 与不同账户状态）
  const gen2Account = wireAccount("900000", "20000", 100, 20, 10);
  const gen2Snap = parseProtocolSnapshot(
    wireSnapshotWithAccount(1, 1, 0, gen2Account, "980"),
    "test.gen2.restored",
    defaultCatalogFixture,
  );
  projection.invalidate();
  assert.equal(projection.refreshNeeded(), true);
  const restored = await projection.state(async () => {
    refreshCount += 1;
    projection.installBaseline({
      type: "baseline",
      generation: "2",
      snapshot: gen2Snap,
      civilDate: "2030-01-01",
      catalogResolver: defaultCatalogFixture,
      securities: securities(),
      publicPublicationIds: ["pub-restore"],
      workingOrders: [],
    });
  });
  assert.equal(refreshCount, 1);
  assert.equal(projection.refreshNeeded(), false);
  // 确认不读到世代 1 的陈旧状态（tick=3, seq=5, cash=450000, last_price=1050, civilDate=2030-01-03）
  assert.equal(restored.tick, 1);
  assert.equal(restored.seq, 1);
  assert.equal(restored.civilDate, "2030-01-01");
  assert.equal(restored.accounts[0].cash, "900000");
  assert.equal(restored.accounts[0].reserved_cash, "20000");
  assert.deepEqual(restored.accounts[0].positions[FIXTURE_STOCK_CODE], gen2Snap.accounts[0].positions[FIXTURE_STOCK_CODE]);
  assert.deepEqual(restored.accounts[0].reserved_sell_qty, gen2Snap.accounts[0].reserved_sell_qty);
  assert.deepEqual(restored.markets[FIXTURE_STOCK_CODE], gen2Snap.markets[FIXTURE_STOCK_CODE]);
  // 旧世代更新必须被拒绝
  assert.throws(() => projection.applyUpdate("1", tickBatch([frame(2, 1, [FIXTURE_STOCK_ID])], null)), /generation 不匹配/);
});

test("reduceEngineUpdate 返回 needs-resync 时显式拒绝且保持投影状态原子不变", () => {
  const projection = parity.createPublishedScenarioState({
    createProtocolState: (value, generation) => ({ cursor: { generation, tick: value.tick, seq: value.seq }, snapshot: value }),
    parseBaselineWorkingOrders: () => [],
    reduceEngineUpdate: (state) => ({ kind: "needs-resync", state }),
  });
  projection.installBaseline(baseline("1", 5, 10));
  const before = projection.currentState();
  assert.equal(projection.refreshNeeded(), false);
  assert.throws(
    () => projection.applyUpdate("1", { TickBatch: { tick: 6 } }),
    /needs-resync/,
  );
  assert.equal(projection.currentState(), before);
  assert.equal(projection.refreshNeeded(), false);
});
