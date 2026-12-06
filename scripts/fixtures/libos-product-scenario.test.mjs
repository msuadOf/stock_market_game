import assert from "node:assert/strict";
import test from "node:test";
import { executeScenario, observedNpcGroups, SCENARIO, verifyAuthoritySpan } from "./libos-product-scenario.mjs";
import { measuredAuthority } from "../performance/libos-performance-window.mjs";

const slot = {
  snapshot: { accounts: { "0": {}, "1": {}, "12": {}, "3": {}, "7": {}, "5": {} } },
  npc_attention: { "1": {}, "12": {}, "3": {}, "5": {} },
};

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

test("玩家买单在预热后仍按节奏覆盖双 Desk，而非首次成交后停摆", { timeout: 10000 }, async () => {
  let tick = 0, seq = 0, acceptedId = 0, civilCalls = 0, savedSeq = 0;
  const inputs = [];
  const pending = [];
  const fact = (event) => ({ key: { phase_rank: 4, entity: { Account: 0 }, source: "Sealed", local_event_index: 0 }, event });
  const host = {
    async state() {
      const phase = civilCalls >= 3 || tick === 0 ? "CallAuction" : tick === 3 ? "PreOpen" : tick <= 56 ? "Continuous" : "ClosingAuction";
      return { tick, seq, civilDate: civilCalls >= 3 ? "2030-01-07" : tick === 0 ? SCENARIO.startDate : "2030-01-05", phase,
        markets: Object.fromEntries([...SCENARIO.codes].sort().map((code, id) => [code, {
          best_ask: "1000", asks: [[1000, 100]], id,
        }])) };
    },
    async submit(intent) {
      inputs.push({ at: tick, intent });
      if (Object.hasOwn(intent, "PlaceLimit")) {
        const order = intent.PlaceLimit;
        pending.push(fact({ OrderAccepted: { id: ++acceptedId, account: "0", code: [...SCENARIO.codes].sort().indexOf(order.code),
          side: order.side, price: typeof order.price === "string" ? order.price : order.price.Fixed, remaining_qty: order.qty } }));
      } else {
        pending.push(fact({ OrderCanceled: { id: acceptedId, account: "0", code: [...SCENARIO.codes].sort().indexOf(SCENARIO.codes[0]) } }));
      }
    },
    async step() {
      tick++;
      const from = seq;
      const facts = pending.splice(0);
      for (const { event } of facts) {
        if (!event.OrderAccepted || event.OrderAccepted.price === "1008") continue;
        const code = event.OrderAccepted.code;
        facts.push(fact({ Trade: { code, maker: "1", taker: "0", qty: 100 } }));
        facts.push(fact({ Trade: { code: 1 - code, maker: "2", taker: "3", qty: 100 } }));
      }
      if (tick === 4) facts.push(fact({ Trade: { code: 0, maker: "1", taker: "2", qty: 100 } }));
      if (tick === 10) facts.push(fact({ OrderAccepted: { account: "1", code: 0, side: "Buy" } }));
      if (tick === 61) facts.push(fact({ AuctionTick: { tick, code: 0, phase: "CallAuction", indicative_price: "1000", matched_volume: 0, imbalance: 0 } }),
        fact({ AuctionTick: { tick, code: 1, phase: "CallAuction", indicative_price: "1000", matched_volume: 0, imbalance: 0 } }));
      facts.forEach((item, index) => {
        item.seq = from + index + 1;
        item.key.local_event_index = item.seq;
        Object.values(item.event)[0].seq = item.seq;
      });
      seq = from + facts.length;
      return { TickBatch: { frames: [{ tick, seq_from: from, seq_to: seq, facts }] } };
    },
    async civil() {
      const call = civilCalls++;
      const friday = call === 0;
      const settledDate = friday ? SCENARIO.startDate : call === 1 ? "2030-01-05" : "2030-01-06";
      const nextDate = call < 2 ? call === 0 ? "2030-01-05" : "2030-01-06" : "2030-01-07";
      const nextStatus = call < 2 ? { Closed: "Weekend" } : "Trading";
      const facts = [fact({ CivilDateAdvanced: { settled_date: settledDate, next_date: nextDate, next_status: nextStatus } })];
      const from = seq++;
      facts[0].seq = seq;
      facts[0].key.local_event_index = seq;
      facts[0].event.CivilDateAdvanced.seq = seq;
      return { CivilUpdate: { tick, seq_from: from, seq_to: seq, facts, civil_date: nextDate,
        boundary: { settled_phase: "ClosedDay", settled_date: settledDate, next_date: nextDate, next_status: nextStatus } } };
    },
    async save() {
      savedSeq = seq;
      return { snapshot: { tick, seq, accounts: { "0": {}, "1": {}, "2": {}, "3": {} } }, npc_attention: { "1": {}, "2": {}, "3": {} },
        civil_clock: { settled_through: SCENARIO.startDate }, resting_orders: {}, filled_orders: {},
        market_minute_bars: {}, personal_trade_confirmations: {}, retained_market_days: {},
        runtime_state: { live_envelopes: [] }, npc_order_lifecycles: [], pending_player: [],
        ingress_receipt_cursors: { next_account_ordinal: {}, next_stock_ordinal: {} }, book_next_sequences: {}, receipt_watermark: {}, next_order_id: {}, rng_state: {} };
    },
    async restore() { civilCalls = 1; tick = 60; seq = savedSeq; },
  };
  const result = await executeScenario(host);
  const tradeOrders = result.inputs.filter(({ intent }) => Object.hasOwn(intent, "PlaceLimit") && intent.PlaceLimit.price === "Highest");
  for (const boundary of [9, 21, 37, 49]) {
    assert.ok(tradeOrders.some(({ at }) => at >= boundary && at < boundary + 8), `预热后的交易活动在 tick ${boundary} 中断`);
  }
  assert.equal(new Set(tradeOrders.map(({ intent }) => intent.PlaceLimit.code)).size, 2);
  const measured = measuredAuthority({ ...result, groups: 1, desks: 2 }, {
    warmupTicks: 8, measuredTicks: SCENARIO.ticksPerDay - 8, activeGroups: 1,
  });
  assert.equal(measured.summary.firstCommittedTick, 9);
  assert.ok(measured.summary.playerAccepts > 0 && measured.summary.npcOrders > 0);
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
  assert.throws(() => verifyAuthoritySpan({ ...valid, facts: [fact(11, 0), fact(11, 1)] }, 10), /seq 缺失或重复/);
  assert.throws(() => verifyAuthoritySpan({ ...valid, facts: [fact(11, 0), fact(12, 0)] }, 10), /重复 EventStableKey/);
});
