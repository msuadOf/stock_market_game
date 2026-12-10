import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BOUNDARY_CASES, evaluateBoundaryCosts } from "./libos-boundary-cost.mjs";

const drafts = Object.fromEntries(["native", "browser"].map((target) => [target,
  JSON.parse(readFileSync(new URL(`./libos-boundary-budget-v1-${target}-draft.json`, import.meta.url))),
]));

const evidence = (delta, direct = 100) => ({
  medianDirectNsPerOperation: direct,
  resolutionAdjustedIntervalNsPerOperation: [delta, delta],
});

test("boundary 预算草案显式待最终确认，且不被标记为已批准", () => {
  for (const [target, draft] of Object.entries(drafts)) {
    assert.equal(draft.schema, "libos-boundary-budget-v1");
    assert.equal(draft.target, target);
    assert.equal(draft.status, "pending-final-confirmation");
    assert.equal(draft.statusLabel, "待最终确认草案");
    assert.equal(draft.approved, false);
    assert.equal(draft.notAsserted, true);
    assert.deepEqual(Object.keys(draft.cases).sort(), [...BOUNDARY_CASES[target]].sort());
    for (const limit of Object.values(draft.cases)) {
      assert.equal(limit.maxMedianDeltaFraction, 0.05);
      assert.ok(Number.isFinite(limit.maxMedianDeltaNs) && limit.maxMedianDeltaNs > 0);
    }
  }
});

test("5% 草案在区间完整落入预算时通过，越过预算时判 regression", () => {
  for (const [target, draft] of Object.entries(drafts)) {
    const operations = Object.fromEntries(Object.keys(draft.cases).map((name) => [name, evidence(4)]));
    assert.equal(evaluateBoundaryCosts(operations, target, draft).verdict, "pass");
    const regressions = Object.fromEntries(Object.keys(draft.cases).map((name) => [name, evidence(6)]));
    assert.equal(evaluateBoundaryCosts(regressions, target, draft).verdict, "regression");
  }
});
