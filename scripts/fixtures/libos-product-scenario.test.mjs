import assert from "node:assert/strict";
import test from "node:test";
import { executeScenario, makeSetup, observedNpcGroups, SCENARIO, verifyAuthoritySpan } from "./libos-product-scenario.mjs";
import { instrumentWindow, measuredAuthority, resolvePerformanceWindow } from "../performance/libos-performance-window.mjs";

const B_FULL = Object.freeze({
  ticksPerDay: 60, warmupTicks: 8, bridgeTicks: 52, measurementStartTick: 60,
  measuredTicks: 240, measuredTradingDays: 4, measurementEndTick: 300,
});
const slot = {
  snapshot: { accounts: { "0": {}, "1": {}, "12": {}, "3": {}, "7": {}, "5": {} } },
  npc_attention: { "1": {}, "12": {}, "3": {}, "5": {} },
};
const defaults = {
  stocks: [
    { code: "600101", exchange: "Shanghai" },
    { code: "002156", exchange: "Shenzhen" },
  ],
  npcs: {}, strategy_params: { retail: {} },
};
const dates = ["2030-01-04", "2030-01-05", "2030-01-06", "2030-01-07", "2030-01-08", "2030-01-09", "2030-01-10", "2030-01-11"];

test("真实成交见证按整数 AccountId 名册切片；排除玩家和没有 NPC 策略的账户", { timeout: 10000 }, () => {
  assert.deepEqual(observedNpcGroups(slot, new Set(["0", "1", "3", "12", "7"]), 2), [2, 1]);
  assert.deepEqual(observedNpcGroups(slot, new Set(["0", "1", "3", "7"]), 2), [2, 0]);
  assert.deepEqual(observedNpcGroups(slot, new Set(["12", "3"]), 1), [2]);
});

test("无效拓扑或无日终账户事实的成交 NPC 不能伪造组活动", { timeout: 10000 }, () => {
  assert.throws(() => observedNpcGroups(slot, new Set(), 3), /已验证的宿主拓扑/);
  assert.throws(
    () => observedNpcGroups({ ...slot, npc_attention: { "100": {} } }, new Set(["100"]), 2),
    /成交 NPC 100 缺少日终账户事实/,
  );
});

function scenarioHost({ emptyMarkets = [], playerTrades = true, npcOrders = true, warmupPlayerTrades = false } = {}) {
  const emptyMarketCodes = new Set(emptyMarkets);
  let tick = 0, seq = 0, acceptedId = 0, acceptedCode = 0, civilCalls = 0, restoreCount = 0;
  const inputs = [], pending = [], saved = new Map(), cancelsByDay = new Map();
  const acceptedOrders = new Map(), stepCalls = [], saveCandidates = [];
  const fact = (event) => ({ key: { phase_rank: 4, entity: { Account: 0 }, source: "Sealed", local_event_index: 0 }, event });
  const dayTick = () => tick === 0 ? 0 : ((tick - 1) % SCENARIO.ticksPerDay) + 1;
  const host = {
    metrics: { restoreCount: () => restoreCount, cancelsByDay, stepCalls, saveCandidates },
    async state() {
      const currentDayTick = dayTick();
      const atBoundary = tick > 0 && tick % SCENARIO.ticksPerDay === 0 && civilCalls >= 3;
      const phase = atBoundary || tick === 0 || currentDayTick < 2 ? "CallAuction"
        : currentDayTick < SCENARIO.auctionTicks ? "PreOpen"
          : currentDayTick < SCENARIO.ticksPerDay - SCENARIO.closingAuctionTicks ? "Continuous" : "ClosingAuction";
      return { tick, seq, civilDate: dates[civilCalls], phase, volatileRestoreCount: restoreCount,
        markets: Object.fromEntries([...SCENARIO.codes].sort().map((code, id) => [code, {
          last_price: "1232", last_close: "1232",
          ...(emptyMarketCodes.has(code) ? { best_ask: null, asks: [] } : { best_ask: "1000", asks: [[1000, 100]] }), id,
        }])) };
    },
    async submit(intent) {
      inputs.push({ at: tick, intent });
      if (Object.hasOwn(intent, "PlaceLimit")) {
        const order = intent.PlaceLimit;
        const id = ++acceptedId;
        acceptedCode = [...SCENARIO.codes].sort().indexOf(order.code);
        const price = order.price === "Lowest" ? "1109" : order.price === "Highest" ? "2000" : order.price.Fixed;
        const remainingQty = order.price === "Lowest" ? 800 : order.qty;
        acceptedOrders.set(id, { code: acceptedCode, price, remainingQty });
        pending.push(fact({ OrderAccepted: { id, account: "0", code: acceptedCode,
          side: order.side, price, remaining_qty: remainingQty } }));
      } else {
        const { code, id } = intent.Cancel;
        const order = acceptedOrders.get(id);
        assert.ok(order, `测试宿主收到未知 OrderId 的撤单：${id}`);
        assert.equal(order.code, [...SCENARIO.codes].sort().indexOf(code));
        pending.push(fact({ OrderCanceled: { id, account: "0", code: order.code, remaining_qty: order.remainingQty } }));
      }
    },
    async step() {
      stepCalls.push(tick + 1);
      tick++;
      const currentDayTick = dayTick();
      const from = seq;
      const facts = pending.splice(0);
      for (const { event } of [...facts]) {
        const accepted = event.OrderAccepted;
        if (!accepted || accepted.price === "1008" || accepted.price === "1109") continue;
        const code = accepted.code;
        if (npcOrders) facts.push(fact({ OrderAccepted: { id: 1000 + accepted.id, account: "1", code, side: "Sell", price: "1000", remaining_qty: 100 } }));
        if (playerTrades) {
          facts.push(fact({ Trade: { code, maker: "1", taker: "0", qty: 100 } }));
          facts.push(fact({ Trade: { code: 1 - code, maker: "2", taker: "3", qty: 100 } }));
        }
      }
      if (currentDayTick === 4) {
        facts.push(fact({ Trade: { code: 0, maker: "1", taker: "2", qty: 100 } }));
        if (warmupPlayerTrades) {
          facts.push(fact({ Trade: { code: 1, maker: "1", taker: "0", qty: 100 } }));
          facts.push(fact({ Trade: { code: 0, maker: "2", taker: "0", qty: 100 } }));
        }
      }
      if (currentDayTick === 1) {
        facts.push(fact({ AuctionTick: { tick, code: 0, phase: "CallAuction", indicative_price: "1000", matched_volume: 0, imbalance: 0 } }),
          fact({ AuctionTick: { tick, code: 1, phase: "CallAuction", indicative_price: "1000", matched_volume: 0, imbalance: 0 } }));
      }
      facts.forEach((item, index) => {
        item.seq = from + index + 1;
        item.key.local_event_index = item.seq;
        Object.values(item.event)[0].seq = item.seq;
        if (item.event.OrderCanceled?.code === 1) {
          const key = Math.floor((tick - 1) / SCENARIO.ticksPerDay);
          cancelsByDay.set(key, (cancelsByDay.get(key) ?? 0) + 1);
        }
      });
      seq = from + facts.length;
      return { TickBatch: { frames: [{ tick, seq_from: from, seq_to: seq, facts }] } };
    },
    async civil() {
      const call = civilCalls++;
      const settledDate = dates[call], nextDate = dates[call + 1];
      const nextStatus = call < 2 ? { Closed: "Weekend" } : "Trading";
      const facts = [fact({ CivilDateAdvanced: { settled_date: settledDate, next_date: nextDate, next_status: nextStatus } })];
      const from = seq++;
      facts[0].seq = seq;
      facts[0].key.local_event_index = seq;
      facts[0].event.CivilDateAdvanced.seq = seq;
      return { CivilUpdate: { tick, seq_from: from, seq_to: seq, facts, civil_date: nextDate,
        boundary: { settled_phase: "ClosedDay", settled_date: settledDate, next_date: nextDate, next_status: nextStatus } } };
    },
    async save(candidate) {
      saveCandidates.push({ ...candidate });
      const value = { snapshot: { tick, seq, accounts: { "0": {}, "1": {}, "2": {}, "3": {} } }, npc_attention: { "1": {}, "2": {}, "3": {} },
        civil_clock: { settled_through: candidate.settledDate }, resting_orders: {}, filled_orders: {},
        market_minute_bars: {}, personal_trade_confirmations: {}, retained_market_days: {},
        runtime_state: { live_envelopes: [] }, npc_order_lifecycles: [], pending_player: [],
        ingress_receipt_cursors: { next_account_ordinal: { [candidate.settledDate]: seq }, next_stock_ordinal: {} },
        book_next_sequences: {}, receipt_watermark: {}, next_order_id: {}, rng_state: {} };
      saved.set(candidate.settledDate, value);
      return value;
    },
    async restore(value) {
      const settledDate = value.civil_clock.settled_through;
      const restored = saved.get(settledDate);
      assert.ok(restored, "测试宿主没有对应检查点：" + settledDate);
      restoreCount++;
      civilCalls = dates.indexOf(settledDate) + 1;
      tick = restored.snapshot.tick;
      seq = restored.snapshot.seq;
    },
  };
  return { host, inputs };
}

test("默认 60 产品路径保持单日语义与旧 free-restart 帧", { timeout: 10000 }, async () => {
  const { host, inputs } = scenarioHost();
  const result = await executeScenario(host, 1, SCENARIO.ticksPerDay);
  assert.deepEqual(inputs, result.inputs);
  assert.equal(result.checkpoint.snapshot.tick, 60);
  assert.equal(result.measuredCheckpoint, undefined);
  assert.equal(result.lastTick, 61);
  assert.equal(result.freeRestart.uninterrupted.monday.tick, 61);
  assert.deepEqual(result.continued, result.replayed);
  assert.equal(host.metrics.restoreCount(), 1);
  const measured = measuredAuthority({ ...result, groups: 1, desks: 2 }, { warmupTicks: 8, measuredTicks: 52, activeGroups: 1 });
  assert.equal(measured.summary.firstCommittedTick, 9);
  assert.equal(measured.summary.lastCommittedTick, 60);
  const unwinds = result.inputs.filter(({ intent }) => intent.PlaceLimit?.code === "600101"
    && intent.PlaceLimit.side === "Buy" && intent.PlaceLimit.qty === 1000);
  assert.ok(unwinds.length > 0);
  assert.ok(unwinds.every(({ intent }) => intent.PlaceLimit.price?.Fixed === "1008"));
});

test("B-full 执行 300 tick、四个完整测量日、每日撤单和三份计时窗外恢复", { timeout: 10000 }, async () => {
  assert.deepEqual(resolvePerformanceWindow(B_FULL), B_FULL);
  const { host } = scenarioHost();
  const result = await executeScenario(host, 1, B_FULL);
  assert.equal(result.lastTick, 300);
  assert.deepEqual(result.continued, result.replayed);
  assert.equal(result.checkpoint.snapshot.tick, 60);
  assert.equal(result.checkpoint.civil_clock.settled_through, "2030-01-04");
  assert.equal(result.measuredCheckpoint.snapshot.tick, 300);
  assert.equal(result.measuredCheckpoint.civil_clock.settled_through, "2030-01-10");
  assert.deepEqual(result.measuredCheckpoint, result.measuredRestoredCheckpoint);
  assert.equal(host.metrics.restoreCount(), 3);
  for (const day of [0, 1, 2, 3, 4]) assert.ok(host.metrics.cancelsByDay.get(day) > 0,
    `第 ${day + 1} 个交易日缺少真实撤单：${JSON.stringify([...host.metrics.cancelsByDay])}`);
  const measured = measuredAuthority({ ...result, groups: 1, desks: 2 }, { ...B_FULL, activeGroups: 1 });
  assert.equal(measured.summary.firstCommittedTick, 61);
  assert.equal(measured.summary.lastCommittedTick, 300);
  assert.deepEqual(measured.facts.filter(({ kind }) => kind === "civil").map(({ tick }) => tick), [120, 180, 240, 300]);
  for (const code of [0, 1]) assert.ok(measured.facts.some(({ facts }) => facts.some(({ event }) =>
    event.Trade?.code === code && (event.Trade.maker === "0" || event.Trade.taker === "0"))));
});

test("B-full 两条路径独立执行 tick61，实际首拍帧深等且测量只保留一次", { timeout: 10000 }, async () => {
  const { host } = scenarioHost();
  const calls = [];
  let now = 0;
  const measurement = instrumentWindow(host, {
    ...B_FULL, now: () => ++now,
    async start() { calls.push("start"); },
    async end() { calls.push("end"); return { memoryPeak: 42 }; },
  });
  const result = await executeScenario(measurement.host, 1, B_FULL);
  const uninterrupted = result.freeRestart.uninterrupted.frames.filter(({ kind, tick }) => kind === "tick" && tick === 61);
  const restarted = result.freeRestart.restarted.frames.filter(({ kind, tick }) => kind === "tick" && tick === 61);
  assert.equal(uninterrupted.length, 1);
  assert.equal(restarted.length, 1);
  assert.notEqual(uninterrupted[0], restarted[0]);
  assert.deepEqual(uninterrupted[0], restarted[0]);
  assert.equal(host.metrics.stepCalls.filter((tick) => tick === 61).length, 2);
  assert.equal(result.trace.filter(({ kind, tick }) => kind === "tick" && tick === 61).length, 1);
  assert.ok(host.metrics.saveCandidates.some(({ settledDate, seq }) => settledDate === "2030-01-06" && seq > 0));
  assert.equal(host.metrics.restoreCount(), 3);
  assert.deepEqual(calls, ["start", "end"]);
  assert.equal(measurement.results().tickNs.length, 240);
  const measured = measuredAuthority({ ...result, groups: 1, desks: 2 }, { ...B_FULL, activeGroups: 1 });
  assert.equal(measured.summary.firstCommittedTick, 61);
  assert.equal(measured.summary.lastCommittedTick, 300);
});

test("B-full 保持普通限价、qty 100 和跨日不重置的 8 tick 最早重试节奏", { timeout: 10000 }, async () => {
  const { host } = scenarioHost();
  const result = await executeScenario(host, 1, B_FULL);
  for (const code of SCENARIO.codes) {
    const orders = result.inputs.filter(({ intent }) => intent.PlaceLimit?.code === code && intent.PlaceLimit.price === "Highest");
    assert.ok(orders.length > 4);
    assert.ok(orders.every(({ intent }) => intent.PlaceLimit.qty === 100));
    for (let index = 1; index < orders.length; index++) assert.ok(orders[index].at - orders[index - 1].at >= 8);
  }
  const unwinds = result.inputs.filter(({ intent }) => intent.PlaceLimit?.code === "600101"
    && intent.PlaceLimit.side === "Buy" && intent.PlaceLimit.qty === 1000
    && (intent.PlaceLimit.price === "Lowest" || intent.PlaceLimit.price?.Fixed === "1008"));
  const warmupUnwinds = unwinds.filter(({ at }) => at < B_FULL.measurementStartTick);
  assert.ok(warmupUnwinds.length > 0);
  assert.ok(warmupUnwinds.every(({ intent }) => intent.PlaceLimit.price?.Fixed === "1008"));
  for (const [day, start] of [61, 121, 181, 241].entries()) {
    const end = start + B_FULL.ticksPerDay - 1;
    const dayUnwinds = unwinds.filter(({ at }) => at >= start && at <= end);
    assert.ok(dayUnwinds.length > 0, `测量日 ${day + 1} 缺少 Lowest 余量委托`);
    assert.ok(dayUnwinds.every(({ intent }) => intent.PlaceLimit.price === "Lowest"));
    const dayFacts = result.trace.filter(({ tick }) => tick >= start && tick <= end)
      .flatMap(({ facts }) => facts.map(({ event }) => event));
    const accepted = dayFacts.filter((event) => event.OrderAccepted?.account === "0"
      && event.OrderAccepted.code === 1 && event.OrderAccepted.side === "Buy"
      && event.OrderAccepted.remaining_qty > 0 && /^[1-9][0-9]*$/u.test(event.OrderAccepted.price));
    assert.ok(accepted.length > 0, `测量日 ${day + 1} 缺少解析为十进制价格的真实受理`);
    const acceptedIds = new Set(accepted.map(({ OrderAccepted }) => OrderAccepted.id));
    assert.ok(dayFacts.some((event) => event.OrderCanceled?.account === "0"
      && event.OrderCanceled.code === 1 && acceptedIds.has(event.OrderCanceled.id)),
    `测量日 ${day + 1} 缺少同一真实 OrderId 的撤单`);
  }
});

test("B-full 使用原 60 盘口门控，不恢复 248 专用无条件 Highest 分支", { timeout: 10000 }, async () => {
  const { host } = scenarioHost({ emptyMarkets: ["600101"], warmupPlayerTrades: true });
  const result = await executeScenario(host, 1, B_FULL);
  assert.deepEqual(result.inputs.filter(({ intent }) => intent.PlaceLimit?.code === "600101" && intent.PlaceLimit.price === "Highest"), []);
});

test("makeSetup 始终使用产品 60，非法排程在读取宿主前拒绝", { timeout: 10000 }, async () => {
  assert.equal(makeSetup(defaults).ticks_per_day, 60);
  assert.equal(makeSetup(defaults, B_FULL).ticks_per_day, 60);
  let stateCalls = 0;
  await assert.rejects(() => executeScenario({ async state() { stateCalls++; throw new Error("不应读取宿主"); } }, 1,
    { ...B_FULL, measurementEndTick: 301 }), /测量窗|日界/);
  assert.equal(stateCalls, 0);
});

test("自由运行可以跨 Desk 乱序交付，但不可跳 seq、丢事实或重用稳定身份", { timeout: 10000 }, () => {
  const fact = (seq, code) => ({
    key: { phase_rank: 4, entity: { Stock: code }, source: "PriceTick", local_event_index: 0 },
    event: { AuctionTick: { seq, code } },
  });
  const valid = { from: 10, to: 12, facts: [fact(12, 1), fact(11, 0)] };
  assert.doesNotThrow(() => verifyAuthoritySpan(valid, 10));
  assert.throws(() => verifyAuthoritySpan(valid, 9), /seq 覆盖不连续/);
  assert.throws(() => verifyAuthoritySpan({ ...valid, facts: [fact(11, 0)] }, 10), /seq 覆盖不连续/);
  assert.throws(() => verifyAuthoritySpan({ ...valid, facts: [fact(11, 0), fact(11, 0)] }, 10), /seq 缺失或重复/);
  assert.throws(() => verifyAuthoritySpan({ ...valid, facts: [fact(11, 0), fact(12, 0)] }, 10), /重复 EventStableKey/);
});
