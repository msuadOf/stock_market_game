import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defaultCatalogFixture, defaultCompanyCatalogFixture, defaultStockCatalogFixture } from "./catalog-test-fixture.ts";
import { prepareBaselineUpdate } from "./host-update.ts";
import { normalizeSerdeValue } from "./protocol/guards.ts";
import { parseProtocolSnapshot, parseProtocolSnapshotSerde } from "./protocol/parse.ts";
import type { CodedSnapshot } from "./protocol/stock-identity.ts";
import type { DailyCandle } from "../types/generated/DailyCandle.ts";
import { ProtocolError } from "./protocol/types.ts";
import { dailyCandle, market, mirrorOrigin } from "./protocol-test-fixtures.ts";

const identity = defaultCatalogFixture;
const path = "baseline.snapshot";

function snapshotFixture(): Record<string, unknown> {
  return {
    seq: 2n,
    tick: 2n,
    day: 1n,
    phase: "Continuous",
    mirror_origin: mirrorOrigin(2),
    markets: {
      "0": market(),
      "1": { ...market(), last_price: "1100" },
    },
    accounts: {
      "0": {
        cash: "999890000",
        positions: {
          "0": { qty: 100, t1_locked: 0, invested_cents: "100000", recovered_cents: "0" },
        },
        reserved_cash: "110000",
        reserved_sell_qty: {},
      },
    },
    daily_candles: { "0": [], "1": [] },
    active_daily_candles: { "0": dailyCandle(), "1": { ...dailyCandle(), volume: 10 } },
  };
}

function mapFixture(): Record<string, unknown> {
  const source = snapshotFixture();
  const markets = source["markets"] as Record<string, unknown>;
  const accounts = source["accounts"] as Record<string, unknown>;
  const account = accounts["0"] as Record<string, unknown>;
  return {
    ...source,
    markets: new Map([[0, markets["0"]], [1, markets["1"]]]),
    accounts: new Map([[0n, {
      ...account,
      positions: new Map([[0, (account["positions"] as Record<string, unknown>)["0"]]]),
      reserved_sell_qty: new Map(),
    }]]),
    daily_candles: new Map([["0", []], ["1", []]]),
    active_daily_candles: new Map([["0", source["active_daily_candles"] && (source["active_daily_candles"] as Record<string, unknown>)["0"]], ["1", (source["active_daily_candles"] as Record<string, unknown>)["1"]]]),
  };
}

function legacy(value: unknown, parsePath = path): CodedSnapshot {
  return parseProtocolSnapshot(normalizeSerdeValue(value, parsePath), parsePath, identity);
}

function failure(value: unknown, parse: (input: unknown) => unknown, name = "输入"): ProtocolError {
  try {
    parse(value);
  } catch (error) {
    assert.ok(error instanceof ProtocolError);
    return error;
  }
  assert.fail(`${name} 必须被拒绝`);
}

test("baseline fusion 不遍历完整 snapshot，只拒绝多余字段而不读取其值", () => {
  let ignoredReads = 0;
  const input = snapshotFixture();
  Object.defineProperty(input, "ignored", { enumerable: true, get() { ignoredReads++; return new Map([["deep", { nested: 1n }]]); } });

  const current = failure(input, value => parseProtocolSnapshotSerde(value, path, identity));
  assert.equal(ignoredReads, 0, "融合路径不得为 normalize 深克隆读取未使用字段");

  const previous = failure(input, value => legacy(value));
  assert.equal(ignoredReads, 1, "旧路径必须先 normalize 完整 snapshot");
  assert.equal(current.code, previous.code);
  assert.equal(current.where, previous.where);

  const source = readFileSync(new URL("./protocol/parse.ts", import.meta.url), "utf8");
  assert.match(source, /export function parseProtocolSnapshotSerde/);
  assert.match(source, /parseSnapshotSource\(record\(serdeView\(value, path\), path\), path\)/);
});

test("baseline fusion 的 Map/BigInt 与 JSON 输入等价，并保留 coded keys 和可变数组", () => {
  const json = JSON.parse(JSON.stringify(snapshotFixture(), (_key, value: unknown) => typeof value === "bigint" ? Number(value) : value)) as unknown;
  const fromJson = parseProtocolSnapshotSerde(json, path, identity);
  const fromMap = parseProtocolSnapshotSerde(mapFixture(), path, identity);
  assert.deepEqual(parseProtocolSnapshotSerde(new Map(Object.entries(mapFixture())), path, identity), fromJson);
  assert.deepEqual(fromMap, fromJson);
  assert.deepEqual(fromMap, legacy(mapFixture()));
  assert.equal(fromMap.tick, 2);
  assert.equal(fromMap.accounts["0"]?.positions["000812"]?.qty, 100);
  assert.deepEqual(Object.keys(fromMap.markets), ["000812", "002156"]);
  for (const mapping of [fromMap.markets, fromMap.accounts, fromMap.daily_candles, fromMap.active_daily_candles]) {
    assert.equal(Object.getPrototypeOf(mapping), null);
  }
  const code = Object.keys(fromMap.markets)[0];
  assert.ok(code !== undefined);
  fromMap.daily_candles[code] = [dailyCandle() as DailyCandle];
  assert.equal(fromMap.daily_candles[code]?.length, 1);
  const frozen = snapshotFixture();
  for (const value of [frozen["markets"], frozen["accounts"], frozen["active_daily_candles"]]) {
    if (value !== null && typeof value === "object") Object.freeze(value);
  }
  Object.freeze(frozen);
  assert.deepEqual(parseProtocolSnapshotSerde(frozen, path, identity), fromJson);
});

function depthSnapshotFixture(): Record<string, unknown> {
  const source = snapshotFixture();
  const markets = source["markets"] as Record<string, Record<string, unknown>>;
  for (const stock of Object.values(markets)) {
    stock["bids"] = [["999", 100], ["998", 200]];
    stock["asks"] = [["1001", 300], ["1002", 400]];
  }
  return source;
}

function depthMapFixture(): Record<string, unknown> {
  const source = depthSnapshotFixture();
  const markets = source["markets"] as Record<string, Record<string, unknown>>;
  return {
    ...source,
    markets: new Map(Object.entries(markets).map(([key, stock]) => [Number(key), { ...stock, bids: stock["bids"], asks: stock["asks"] }])),
  };
}

function assertDepth(snapshot: CodedSnapshot): void {
  const expectedBids = [["999", 100], ["998", 200]];
  const expectedAsks = [["1001", 300], ["1002", 400]];
  for (const stock of Object.values(snapshot.markets)) {
    assert.deepEqual(stock.bids, expectedBids);
    assert.deepEqual(stock.asks, expectedAsks);
    assert.deepEqual(stock.asks?.[0], ["1001", 300]);
    assert.deepEqual(Array.from(stock.asks ?? []), expectedAsks);
    assert.deepEqual(stock.asks?.map((entry) => entry), expectedAsks);
  }
}

test("baseline fusion 非空两档盘口逐档匹配旧路径，map/from 与首档访问不漏元素", () => {
  const json = JSON.parse(JSON.stringify(depthSnapshotFixture(), (_key, value: unknown) => typeof value === "bigint" ? Number(value) : value)) as unknown;
  const expected = legacy(depthSnapshotFixture());
  assertDepth(expected);
  for (const input of [json, depthMapFixture()]) {
    const current = parseProtocolSnapshotSerde(input, path, identity);
    assert.deepEqual(current, expected);
    assertDepth(current);
  }
});

test("公开 snapshot 与 baseline fusion 保持 getter receiver 语义", () => {
  const source = depthSnapshotFixture();
  const markets = source["markets"] as Record<string, Record<string, unknown>>;
  for (const stock of Object.values(markets)) {
    Object.defineProperty(stock, "last_price", {
      enumerable: true,
      configurable: true,
      get(this: Record<string, unknown>) { assert.equal(this, stock, "getter receiver 必须是源对象"); return this["last_close"]; },
    });
  }
  const expected = legacy(source);
  assert.equal(Object.values(expected.markets)[0]?.last_price, "1000");
  assert.deepEqual(parseProtocolSnapshot(source, path, identity), expected);
  assert.deepEqual(parseProtocolSnapshotSerde(source, path, identity), expected);
});

test("公开 snapshot 与 baseline fusion 忽略非枚举字段，并拒绝缺失的必需字段", () => {
  const source = depthSnapshotFixture();
  const markets = source["markets"] as Record<string, Record<string, unknown>>;
  Object.defineProperty(markets["0"], "ignored", { enumerable: false, get() { assert.fail("非枚举 getter 不得读取"); } });
  Object.defineProperty(source, "ignored", { enumerable: false, value: 1n });
  assert.deepEqual(parseProtocolSnapshot(source, path, identity), legacy(source));
  assert.deepEqual(parseProtocolSnapshotSerde(source, path, identity), legacy(source));

  Object.defineProperty(source, "seq", { enumerable: false, value: 2n });
  const current = failure(source, value => parseProtocolSnapshotSerde(value, path, identity));
  const previous = failure(source, value => legacy(value));
  assert.equal(current.code, previous.code);
  assert.equal(current.where, previous.where);
  const publicError = failure(source, value => parseProtocolSnapshot(value, path, identity));
  assert.equal(publicError.code, previous.code);
  assert.equal(publicError.where, previous.where);
});

test("公开 snapshot 保留 normalize 的多错误优先级", () => {
  const invalid = { ...snapshotFixture(), seq: -1, day: -1 };
  const current = failure(invalid, value => parseProtocolSnapshot(value, path, identity));
  const previous = failure(normalizeSerdeValue(invalid, path), value => parseProtocolSnapshot(value, path, identity));
  assert.equal(current.code, previous.code);
  assert.equal(current.where, `${path}.seq`);
  assert.equal(current.where, previous.where);
});

function replaceField(name: string, value: unknown): unknown {
  return { ...snapshotFixture(), [name]: value };
}

test("baseline fusion 错误负控与旧路径保持完全相同的 code/path", () => {
  const colliding = replaceField("markets", new Map<unknown, unknown>([[1, market()], ["1", market()]]));
  const account = (snapshotFixture()["accounts"] as Record<string, Record<string, unknown>>)["0"]!;
  const missingMarket = replaceField("accounts", { "0": { ...account, positions: { "2": account["positions"] && (account["positions"] as Record<string, unknown>)["0"] } } });
  const invalid = [
    ["Map 键碰撞", colliding],
    ["__proto__", replaceField("markets", JSON.parse('{"__proto__":{}}') as unknown)],
    ["prototype", replaceField("markets", JSON.parse('{"prototype":{}}') as unknown)],
    ["constructor", replaceField("markets", JSON.parse('{"constructor":{}}') as unknown)],
    ["不安全 bigint", replaceField("seq", 9_007_199_254_740_992n)],
    ["不安全 AccountId", replaceField("accounts", new Map([[9_007_199_254_740_992n, account]]))],
    ["缺字段", { ...snapshotFixture(), seq: undefined }],
    ["非法 enum", replaceField("phase", "FuturePhase")],
    ["未知 StockId", replaceField("markets", { "99": market() })],
    ["持仓缺行情", missingMarket],
  ] as const;
  for (const [name, input] of invalid) {
    const current = failure(input, value => parseProtocolSnapshotSerde(value, path, identity), name);
    const previous = failure(input, value => legacy(value));
    assert.equal(current.code, previous.code, name);
    assert.equal(current.where, previous.where, name);
  }
  const rootCollision = new Map<unknown, unknown>([
    ["markets", new Map<unknown, unknown>([[1, market()], ["1", market()]])],
    ...Object.entries(snapshotFixture()).filter(([key]) => key !== "markets"),
  ]);
  assert.equal(failure(rootCollision, value => parseProtocolSnapshotSerde(value, path, identity)).where, failure(rootCollision, value => legacy(value)).where);
});

test("prepareBaselineUpdate 使用融合入口，不 normalize snapshot，也不改变 baseline 契约", () => {
  let ignoredReads = 0;
  const input = snapshotFixture();
  Object.defineProperty(input, "ignored", { enumerable: true, get() { ignoredReads++; return {}; } });
  assert.throws(() => prepareBaselineUpdate("1", input, identity.stockCatalog, identity.companyCatalog, { civilDate: null, revision: null }), { code: "PROTOCOL_MALFORMED" });
  assert.equal(ignoredReads, 0);
  const update = prepareBaselineUpdate("1", mapFixture(), defaultStockCatalogFixture.slice(0, 2), defaultCompanyCatalogFixture.slice(0, 2), { civilDate: "2030-01-02", revision: null });
  assert.equal(update.type, "baseline");
  assert.equal(update.snapshot.seq, 2);
  assert.deepEqual(update.snapshot, parseProtocolSnapshotSerde(mapFixture(), path, identity));
  const source = readFileSync(new URL("./host-update.ts", import.meta.url), "utf8");
  assert.match(source, /parseProtocolSnapshotSerde\(snapshot, "baseline\.snapshot", resolver\)/);
});
