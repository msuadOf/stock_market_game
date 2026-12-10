import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { BOUNDARY_CASES, evaluateBoundaryCosts } from "./libos-boundary-cost.mjs";

const budgets = Object.fromEntries(["native", "browser"].map((target) => [target,
  JSON.parse(readFileSync(new URL(`./libos-boundary-budget-v1-${target}.json`, import.meta.url))),
]));
const expectedAbsoluteLimits = {
  native: { "clock-now": 5, "buffered-recv": 10, "spawn-join": 10000, "shutdown-wake": 5000 },
  browser: { "clock-now": 100, "buffered-recv": 100 },
};

const evidence = (low, high = low, direct = 100) => ({
  medianDirectNsPerOperation: direct,
  resolutionAdjustedIntervalNsPerOperation: [low, high],
});
const operations = (limits, interval) => Object.fromEntries(
  Object.keys(limits).map((name) => [name, interval]),
);

test("boundary 预算已由人类正式批准，旧草案不再并存", () => {
  for (const [target, budget] of Object.entries(budgets)) {
    assert.equal(existsSync(new URL(`./libos-boundary-budget-v1-${target}-draft.json`, import.meta.url)), false);
    assert.equal(budget.schema, "libos-boundary-budget-v1");
    assert.equal(budget.target, target);
    assert.equal(budget.status, "approved");
    assert.equal(budget.statusLabel, "已批准");
    assert.equal(budget.approved, true);
    assert.equal(budget.notAsserted, false);
    assert.equal(budget.unit, "ns/operation");
    assert.deepEqual(budget.cases, Object.fromEntries(Object.entries(expectedAbsoluteLimits[target]).map(
      ([name, maxMedianDeltaNs]) => [name, { maxMedianDeltaNs, maxMedianDeltaFraction: 0.05 }],
    )));
    assert.deepEqual(Object.keys(budget.cases).sort(), [...BOUNDARY_CASES[target]].sort());
  }
});

test("5% 正式预算在区间完整落入预算时通过，越过预算时判 regression", () => {
  for (const [target, budget] of Object.entries(budgets)) {
    assert.equal(evaluateBoundaryCosts(operations(budget.cases, evidence(5)), target, budget).verdict, "pass");
    assert.equal(evaluateBoundaryCosts(operations(budget.cases, evidence(5.001)), target, budget).verdict, "regression");
  }
});

test("正式预算的六项绝对护栏仍独立生效", () => {
  for (const [target, budget] of Object.entries(budgets)) {
    for (const [name, limit] of Object.entries(expectedAbsoluteLimits[target])) {
      const direct = 1_000_000;
      assert.equal(evaluateBoundaryCosts({ [name]: evidence(limit, limit, direct) }, target, {
        ...budget, cases: { [name]: budget.cases[name] },
      }).verdict, "pass");
      assert.equal(evaluateBoundaryCosts({ [name]: evidence(limit + 1, limit + 1, direct) }, target, {
        ...budget, cases: { [name]: budget.cases[name] },
      }).verdict, "regression");
    }
  }
});

test("正式预算跨阈值仍判 inconclusive，不冒充通过或回归", () => {
  for (const [target, budget] of Object.entries(budgets)) {
    const result = evaluateBoundaryCosts(operations(budget.cases, evidence(4.999, 5.001)), target, budget);
    assert.equal(result.verdict, "inconclusive");
    assert.ok(Object.values(result.cases).every(({ verdict }) => verdict === "inconclusive"));
  }
});
