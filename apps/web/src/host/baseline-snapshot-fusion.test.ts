import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defaultCatalogFixture, defaultCompanyCatalogFixture, defaultStockCatalogFixture } from "./catalog-test-fixture.ts";
import { prepareBaselineUpdate } from "./host-update.ts";
import { normalizeSerdeValue } from "./protocol/guards.ts";
import { parseProtocolSnapshot } from "./protocol/parse.ts";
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

  const current = failure(input, value => parseProtocolSnapshot(value, path, identity));
  assert.equal(ignoredReads, 0, "融合路径不得为 normalize 深克隆读取未使用字段");

  const previous = failure(input, value => legacy(value));
  assert.equal(ignoredReads, 1, "旧路径必须先 normalize 完整 snapshot");
  assert.equal(current.code, previous.code);
  assert.equal(current.where, previous.where);

  const source = readFileSync(new URL("./protocol/parse.ts", import.meta.url), "utf8");
  assert.match(source, /export function parseProtocolSnapshotSerde/);
  assert.match(source, /parseProtocolSnapshotSerde\(value, path, identity\)/);
});

test("baseline fusion 的 Map/BigInt 与 JSON 输入等价，并保留 coded keys 和可变数组", () => {
  const json = JSON.parse(JSON.stringify(snapshotFixture(), (_key, value: unknown) => typeof value === "bigint" ? Number(value) : value)) as unknown;
  const fromJson = parseProtocolSnapshot(json, path, identity);
  const fromMap = parseProtocolSnapshot(mapFixture(), path, identity);
  assert.deepEqual(parseProtocolSnapshot(new Map(Object.entries(mapFixture())), path, identity), fromJson);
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
  assert.deepEqual(parseProtocolSnapshot(frozen, path, identity), fromJson);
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
    const current = failure(input, value => parseProtocolSnapshot(value, path, identity), name);
    const previous = failure(input, value => legacy(value));
    assert.equal(current.code, previous.code, name);
    assert.equal(current.where, previous.where, name);
  }
  const rootCollision = new Map<unknown, unknown>([
    ["markets", new Map<unknown, unknown>([[1, market()], ["1", market()]])],
    ...Object.entries(snapshotFixture()).filter(([key]) => key !== "markets"),
  ]);
  assert.equal(failure(rootCollision, value => parseProtocolSnapshot(value, path, identity)).where, failure(rootCollision, value => legacy(value)).where);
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
  assert.deepEqual(update.snapshot, parseProtocolSnapshot(mapFixture(), path, identity));
  const source = readFileSync(new URL("./host-update.ts", import.meta.url), "utf8");
  assert.match(source, /parseProtocolSnapshotSerde\(snapshot, "baseline\.snapshot", resolver\)/);
});
