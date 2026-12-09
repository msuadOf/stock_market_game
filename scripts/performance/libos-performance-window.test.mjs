import assert from "node:assert/strict";
import test from "node:test";
import { instrumentWindow, measuredAuthority } from "./libos-performance-window.mjs";
import { createHash } from "node:crypto";

test("Chromium CPU 汇总保留总量并按进程返回分段", async () => {
  const { summarizeChromiumProcessCpu } = await import("./libos-performance-window.mjs");
  assert.equal(typeof summarizeChromiumProcessCpu, "function");
  const start = new Map([
    [2, { type: "renderer", cpuTime: 1 }],
    [1, { type: "browser", cpuTime: 2 }],
  ]);
  const end = new Map([
    [1, { type: "browser", cpuTime: 2.25 }],
    [2, { type: "renderer", cpuTime: 1.5 }],
  ]);
  assert.deepEqual(summarizeChromiumProcessCpu(start, end), {
    cpuNs: 750_000_000,
    cpuByProcess: [
      { id: 1, type: "browser", deltaNs: 250_000_000 },
      { id: 2, type: "renderer", deltaNs: 500_000_000 },
    ],
  });
});

test("Chromium CPU 汇总拒绝进程集合、type 或 CPU 计数异常", async () => {
  const { summarizeChromiumProcessCpu } = await import("./libos-performance-window.mjs");
  assert.equal(typeof summarizeChromiumProcessCpu, "function");
  const valid = new Map([[1, { type: "browser", cpuTime: 1 }], [2, { type: "renderer", cpuTime: 1 }]]);
  assert.throws(() => summarizeChromiumProcessCpu(valid, new Map([[1, { type: "browser", cpuTime: 2 }]])), /进程/);
  assert.throws(() => summarizeChromiumProcessCpu(valid, new Map([[1, { type: "gpu", cpuTime: 2 }], [2, { type: "renderer", cpuTime: 2 }]])), /不可归因/);
  assert.throws(() => summarizeChromiumProcessCpu(valid, new Map([[1, { type: "browser", cpuTime: 0.5 }], [2, { type: "renderer", cpuTime: 2 }]])), /不可归因/);
  assert.throws(() => summarizeChromiumProcessCpu(new Map([[1, { type: "browser", cpuTime: NaN }], [2, { type: "renderer", cpuTime: 1 }]]), valid), /CPU/);
});

test("产品场景诊断用 O(1) 数组记录 state、submit、civil 耗时", async () => {
  const { measureScenarioDiagnostic } = await import("../libos-product-parity.mjs");
  assert.equal(typeof measureScenarioDiagnostic, "function");
  let now = 0;
  const diagnostics = { stateNs: [], submitNs: [], civilNs: [] };
  const values = [];
  for (const key of ["stateNs", "submitNs", "civilNs"]) {
    values.push(await measureScenarioDiagnostic(() => ++now, diagnostics, key, async () => ++now));
  }
  assert.deepEqual(values, [2, 5, 8]);
  assert.deepEqual(diagnostics, { stateNs: [2], submitNs: [2], civilNs: [2] });
});

test("测量窗口只含预热之后的第一交易日至日结，不含存档恢复", async () => {
  let tick = 0;
  const calls = [];
  const host = {
    async step() { return ++tick; },
    async civil() { calls.push("civil"); return tick; },
  };
  let now = 0;
  const recorder = instrumentWindow(host, {
    warmupTicks: 2, measuredTicks: 3, now: () => ++now,
    start: async () => { calls.push("start"); },
    end: async () => { calls.push("end"); return { memoryPeak: 42 }; },
  });
  for (let i = 0; i < 5; i++) await recorder.host.step();
  await recorder.host.civil();
  await recorder.host.step();
  await recorder.host.civil();
  assert.deepEqual(calls, ["start", "civil", "end", "civil"]);
  assert.deepEqual(recorder.results(), { elapsedNs: 7, tickNs: [1, 1, 1], memoryPeak: 42 });
});

test("旧单日测量窗在 completed===warmup 的 state() 启动，step() 不重复启动", async () => {
  let tick = 0;
  const calls = [];
  const recorder = instrumentWindow({
    async state() { calls.push(`state:${tick}`); return tick; },
    async step() { calls.push(`step:${tick}`); return ++tick; },
    async civil() { return tick; },
  }, {
    warmupTicks: 2, measuredTicks: 3, now: () => 1,
    start: async () => { calls.push("start"); },
    end: async () => ({}),
  });
  await recorder.host.state();
  assert.deepEqual(calls, ["state:0"]);
  await recorder.host.step();
  await recorder.host.step();
  await recorder.host.state();
  assert.deepEqual(calls, ["state:0", "step:0", "step:1", "start", "state:2"]);
  await recorder.host.step();
  await recorder.host.step();
  await recorder.host.step();
  await recorder.host.civil();
  assert.equal(calls.filter((call) => call === "start").length, 1);
});

test("B-full 多日测量窗不在 state() 启动，只在 tick61 的 step() 启动", async () => {
  let tick = 0;
  const calls = [];
  const recorder = instrumentWindow({
    async state() { calls.push(`state:${tick}`); return tick; },
    async step() { calls.push(`step:${tick}`); return ++tick; },
    async civil() { calls.push(`civil:${tick}`); return tick; },
  }, {
    ...B_FULL, now: () => 1,
    start: async () => { calls.push("start"); }, end: async () => ({}),
  });
  await recorder.host.state();
  for (let i = 0; i < 60; i++) {
    await recorder.host.step();
    if (i < 59) await recorder.host.state();
  }
  await recorder.host.civil();
  assert.equal(calls.includes("start"), false);
  await recorder.host.step();
  assert.deepEqual(calls.slice(-2), ["start", "step:60"]);
  assert.equal(calls.filter((call) => call === "start").length, 1);
});

const B_FULL = Object.freeze({
  ticksPerDay: 60, warmupTicks: 8, bridgeTicks: 52, measurementStartTick: 60,
  measuredTicks: 240, measuredTradingDays: 4, measurementEndTick: 300,
});

test("旧单日测量窗不允许在测量开始前日结", async () => {
  let tick = 0;
  const recorder = instrumentWindow({
    async step() { return ++tick; },
    async civil() { return tick; },
  }, {
    warmupTicks: 2, measuredTicks: 3, now: () => 1,
    start: async () => {}, end: async () => ({}),
  });
  await recorder.host.step();
  await recorder.host.step();
  await assert.rejects(() => recorder.host.civil(), /提前遇到日结/);
});

test("B-full 排程显式返回 60/8/52/60/240/4/300，默认 60 旧语义保留", async () => {
  const { resolvePerformanceWindow } = await import("./libos-performance-window.mjs");
  assert.equal(typeof resolvePerformanceWindow, "function");
  assert.deepEqual(resolvePerformanceWindow(), { ticksPerDay: 60 });
  assert.deepEqual(resolvePerformanceWindow(B_FULL), B_FULL);
  assert.deepEqual(resolvePerformanceWindow(60, 8), { ticksPerDay: 60, warmupTicks: 8, measuredTicks: 52 });
  for (const value of [248, 0, 6, 6.5, Number.MAX_SAFE_INTEGER + 1, NaN, "60"]) {
    assert.throws(() => resolvePerformanceWindow({ ...B_FULL, ticksPerDay: value }), /tick/);
  }
  for (const patch of [
    { measuredTicks: 248 }, { measuredTicks: 241 }, { measurementStartTick: 61 },
    { bridgeTicks: -1 }, { measurementEndTick: 301 }, { measuredTradingDays: 0 },
  ]) assert.throws(() => resolvePerformanceWindow({ ...B_FULL, ...patch }), /测量窗|bridge|日界/);
});

test("Browser 页面参数携带完整 B-full 排程且不二次推导", async () => {
  const { browserWindowParameters } = await import("./libos-performance-window.mjs");
  assert.equal(typeof browserWindowParameters, "function");
  assert.deepEqual(browserWindowParameters(B_FULL), B_FULL);
  assert.deepEqual(browserWindowParameters({ ticksPerDay: 60 }), { ticksPerDay: 60 });
  for (const invalid of [0, -1, 249, 1.5, NaN]) {
    assert.throws(
      () => browserWindowParameters({ ticksPerDay: 60, measuredTicks: invalid }),
      /无效/,
      `单日 measuredTicks=${String(invalid)} 必须抛错`,
    );
    assert.throws(
      () => browserWindowParameters({ ...B_FULL, measuredTicks: invalid }),
      /测量窗|无效/,
      `B-full measuredTicks=${String(invalid)} 必须抛错`,
    );
  }
});

test("fixture 摘要默认保持旧算法字节等价，B-full 绑定完整窗口", async () => {
  const { productFixtureSha256, runLibosProductExperiment } = await import("../libos-product-parity.mjs");
  const { makeSetup, SCENARIO } = await import("../fixtures/libos-product-scenario.mjs");
  assert.equal(typeof productFixtureSha256, "function");
  const defaults = {
    stocks: [{ code: "600101", exchange: "Shanghai" }, { code: "002156", exchange: "Shenzhen" }],
    npcs: {}, strategy_params: { retail: {} },
  };
  const setup = makeSetup(defaults);
  const canonical = (value) => Array.isArray(value) ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
  const digest = (value) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
  const sourceSha256 = "a".repeat(64);
  const legacy = digest({ scenario: SCENARIO, setup, sourceSha256 });
  assert.equal(productFixtureSha256({ setup, sourceSha256 }), legacy);
  assert.equal(productFixtureSha256({ setup, sourceSha256, ticksPerDay: 60 }), legacy);
  const full = productFixtureSha256({ setup, sourceSha256, window: B_FULL });
  assert.notEqual(full, legacy);
  assert.notEqual(full, productFixtureSha256({ setup, sourceSha256,
    window: { ...B_FULL, measuredTicks: 180, measuredTradingDays: 3, measurementEndTick: 240 } }));
  assert.throws(() => productFixtureSha256({ setup, sourceSha256, window: { ...B_FULL, bridgeTicks: 51 } }), /bridge/);
  await assert.rejects(() => runLibosProductExperiment({
    mode: "native", serverBin: "/definitely-missing-libos-server", window: { ...B_FULL, ticksPerDay: 248 },
  }), /tick/);
});

test("B-full 测量器跨四个交易日计时，恢复后的重复 tick 不计时", async () => {
  let tick = 0;
  const calls = [];
  const host = {
    async step() { return ++tick; },
    async civil() { calls.push(`civil:${tick}`); return tick; },
  };
  let now = 0;
  const recorder = instrumentWindow(host, {
    ...B_FULL, now: () => ++now,
    start: async () => { calls.push("start"); },
    end: async () => { calls.push("end"); return { memoryPeak: 42 }; },
  });
  for (let i = 0; i < 60; i++) await recorder.host.step();
  await recorder.host.civil();
  await recorder.host.civil();
  await recorder.host.civil();
  for (let i = 61; i <= 300; i++) {
    await recorder.host.step();
    if ([120, 180, 240, 300].includes(i)) await recorder.host.civil();
  }
  await recorder.host.step();
  await recorder.host.civil();
  assert.deepEqual(calls.slice(0, 3), ["civil:60", "civil:60", "civil:60"]);
  assert.equal(calls[3], "start");
  assert.equal(calls.at(-2), "end");
  assert.equal(calls.filter((call) => call === "start").length, 1);
  assert.equal(calls.filter((call) => call === "end").length, 1);
  const result = recorder.results();
  assert.equal(result.tickNs.length, 240);
  assert.deepEqual(result.tickNs, Array(240).fill(1));
  assert.equal(result.memoryPeak, 42);
});

function authorityWitness() {
  const event = (value) => ({ key: { source: "Sealed" }, event: value });
  const trace = [];
  let seq = 0;
  for (let tick = 1; tick <= 300; tick++) {
    const facts = [];
    if (tick === 61) facts.push(event({ OrderAccepted: { account: "0" } }),
      event({ Trade: { code: 0, maker: "0", taker: "7" } }));
    if (tick === 62) facts.push(event({ Trade: { code: 1, maker: "8", taker: "0" } }),
      event({ OrderAccepted: { account: "7" } }));
    if (tick === 63) facts.push(event({ Trade: { code: 1, maker: "8", taker: "9" } }));
    seq += facts.length;
    trace.push({ kind: "tick", tick, from: seq - facts.length, to: seq, facts });
    if ([60, 120, 180, 240, 300].includes(tick)) {
      const civilDate = tick === 60 ? "2030-01-05" : `2030-01-${String(tick / 60 + 6).padStart(2, "0")}`;
      seq++;
      trace.push({ kind: "civil", tick, from: seq - 1, to: seq, civilDate, facts: [] });
    }
  }
  trace.push({ kind: "tick", tick: 61, from: seq, to: seq, facts: [] });
  const cursors = { next_account_ordinal: {}, next_stock_ordinal: {} };
  return {
    trace, inputs: [{ at: 60, intent: {} }, { at: 61, intent: {} }, { at: 300, intent: {} }, { at: 301, intent: {} }],
    checkpoint: { ingress_receipt_cursors: { next_account_ordinal: { friday: 1 }, next_stock_ordinal: {} } },
    measuredCheckpoint: { ingress_receipt_cursors: cursors },
    desks: 2, groups: 1,
  };
}

test("旧单日 authority 的 acknowledgedInputs 保持 [warmup,warmup+measuredTicks)", () => {
  const witness = authorityWitness();
  witness.trace = witness.trace.filter(({ kind, tick }) =>
    (kind === "tick" && tick >= 3 && tick <= 5) || (kind === "civil" && tick === 5));
  witness.trace.push({ kind: "civil", tick: 5, to: 51, civilDate: "2030-01-05", facts: [] });
  witness.trace.find((entry) => entry.kind === "tick" && entry.tick === 3).facts.push(
    { event: { OrderAccepted: { account: "0" } } },
    { event: { Trade: { code: 0, maker: "0", taker: "7" } } });
  witness.trace.find((entry) => entry.kind === "tick" && entry.tick === 4).facts.push(
    { event: { Trade: { code: 1, maker: "8", taker: "0" } } },
    { event: { OrderAccepted: { account: "7" } } });
  witness.trace.find((entry) => entry.kind === "tick" && entry.tick === 5).facts.push(
    { event: { Trade: { code: 1, maker: "8", taker: "9" } } });
  witness.inputs = [2, 3, 4, 5, 6].map((at) => ({ at, intent: {} }));
  const measured = measuredAuthority(witness, { warmupTicks: 2, measuredTicks: 3, activeGroups: 1 });
  assert.deepEqual(measured.receiptWitness.acknowledgedInputs.map(({ at }) => at), [2, 3, 4]);
});

test("空跑、错窗和假受理缺少权威凭证时拒绝", () => {
  assert.throws(() => measuredAuthority({ trace: [], inputs: [], checkpoint: {} }, {
    warmupTicks: 2, measuredTicks: 3, activeGroups: 1,
  }), /测量窗/);
});

test("B-full authority 只选 61..300 首段，校验四个日结、日期、最终 cursor 与输入边界", () => {
  const witness = authorityWitness();
  const measured = measuredAuthority(witness, { ...B_FULL, activeGroups: 1 });
  assert.equal(measured.facts.filter(({ kind }) => kind === "tick").length, 240);
  assert.deepEqual(measured.facts.filter(({ kind }) => kind === "civil").map(({ tick, civilDate }) => [tick, civilDate]), [
    [120, "2030-01-08"], [180, "2030-01-09"], [240, "2030-01-10"], [300, "2030-01-11"],
  ]);
  assert.deepEqual(measured.summary, {
    firstCommittedTick: 61, lastCommittedTick: 300, lastCommittedSeq: 10,
    activeGroups: 1, deskExchanges: ["Shanghai", "Shenzhen"], playerAccepts: 1, npcOrders: 1,
  });
  assert.deepEqual(measured.receiptWitness.acknowledgedInputs.map(({ at }) => at), [61, 300]);
  assert.deepEqual(measured.receiptWitness.cursor, witness.measuredCheckpoint.ingress_receipt_cursors);
});

test("B-full authority 拒绝缺日结、错日期、错 cursor、借用 warmup/bridge 和 Shanghai 仅 NPC", () => {
  const config = { ...B_FULL, activeGroups: 1 };
  const missing = authorityWitness();
  missing.trace = missing.trace.filter((entry) => !(entry.kind === "civil" && entry.tick === 180));
  assert.throws(() => measuredAuthority(missing, config), /日结|测量窗/);
  const wrongDate = authorityWitness();
  wrongDate.trace.find((entry) => entry.kind === "civil" && entry.tick === 180).civilDate = "2030-01-12";
  assert.throws(() => measuredAuthority(wrongDate, config), /日期/);
  const wrongCursor = authorityWitness();
  wrongCursor.measuredCheckpoint.ingress_receipt_cursors = {};
  assert.throws(() => measuredAuthority(wrongCursor, config), /游标/);
  const borrowed = authorityWitness();
  borrowed.trace.find((entry) => entry.kind === "tick" && entry.tick === 62).facts = [];
  borrowed.trace.find((entry) => entry.kind === "tick" && entry.tick === 4).facts.push({ event: {
    Trade: { code: 1, maker: "8", taker: "0" },
  } });
  assert.throws(() => measuredAuthority(borrowed, config), /双 Desk/);
  const npcOnly = authorityWitness();
  npcOnly.trace.find((entry) => entry.kind === "tick" && entry.tick === 61).facts.push({ event: {
    Trade: { code: 0, maker: "7", taker: "8" },
  } });
  const shanghaiPlayer = npcOnly.trace.find((entry) => entry.kind === "tick" && entry.tick === 61).facts[1];
  shanghaiPlayer.event.Trade = { code: 0, maker: "7", taker: "8" };
  assert.throws(() => measuredAuthority(npcOnly, config), /双 Desk/);
});

test("玩家和 NPC 的交易与双 Desk 必须来自窗口本身，不能借用预热期见证", () => {
  const event = (item) => ({ key: { source: "Sealed" }, event: item });
  const witness = {
    // 整场计数不得用于通过稳态窗。
    playerTradeCount: 10, npcTradeCount: 10, groups: 1, desks: 2, inputs: [],
    trace: [
      { kind: "tick", tick: 3, to: 31, facts: [
        event({ OrderAccepted: { account: "0" } }), event({ OrderAccepted: { account: "1" } }),
        event({ Trade: { code: 10, maker: "0", taker: "1" } }),
      ] },
      { kind: "tick", tick: 4, to: 44, facts: [] },
      { kind: "tick", tick: 5, to: 50, facts: [] },
      { kind: "civil", tick: 5, to: 51, facts: [] },
    ],
    checkpoint: { ingress_receipt_cursors: { next_account_ordinal: {}, next_stock_ordinal: {} } },
  };
  const config = { warmupTicks: 2, measuredTicks: 3, activeGroups: 1 };
  assert.throws(() => measuredAuthority(witness, config), /双 Desk/);
  witness.trace[1].facts.push(event({ Trade: { code: 11, maker: "1", taker: "0" } }));
  witness.trace[1].facts.push(event({ Trade: { code: 10, maker: "1", taker: "2" } }));
  assert.deepEqual(measuredAuthority(witness, config).summary, {
    firstCommittedTick: 3, lastCommittedTick: 5, lastCommittedSeq: 51,
    activeGroups: 1, deskExchanges: ["Shanghai", "Shenzhen"], playerAccepts: 1, npcOrders: 1,
  });
});
