import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as parity from "./libos-product-parity.mjs";

const topology = Object.freeze({ groups: Object.freeze(["rt-group-0"]), desks: Object.freeze(["rt-desk-0", "rt-desk-1"]) });

async function select(options) {
  assert.equal(typeof parity.observeScenarioTopology, "function", "缺少场景 topology 观测选择契约");
  return parity.observeScenarioTopology(options);
}

test("多日场景复用最终 restore 前真实 topology，不读取恢复后的空列表", async () => {
  let calls = 0;
  const observed = await select({
    multiday: true,
    lastObservedTopology: topology,
    async observeTopology() { calls++; return { groups: [], desks: [] }; },
  });
  assert.equal(observed, topology);
  assert.equal(calls, 0);
});

test("默认 60 场景仍执行返回后 observeTopology", async () => {
  let calls = 0;
  const observed = await select({
    multiday: false,
    lastObservedTopology: { groups: ["过期拓扑"], desks: [] },
    async observeTopology() { calls++; return topology; },
  });
  assert.equal(observed, topology);
  assert.equal(calls, 1);
});

test("多日场景缺少最终 restore 前观测时显式失败，不伪造 topology", async () => {
  await assert.rejects(() => select({
    multiday: true,
    lastObservedTopology: undefined,
    async observeTopology() { return topology; },
  }), /最终 restore 前.*topology/u);
});

test("Native 与 Browser 均在清空或恢复前记录真实观测，并由多日路径复用", async () => {
  const source = await readFile(new URL("./libos-product-parity.mjs", import.meta.url), "utf8");
  assert.match(source, /lastObservedTopology\s*=\s*await observeTopology\(\);\s*socket\.close\(\)/u,
    "Native 必须在关闭连接与 load 前记录最终 restore 前观测");
  assert.match(source, /lastObservedTopology\s*=\s*observeTopology\(\);\s*spawnNames\.clear\(\)/u,
    "Browser 必须在清空 spawnNames 与 load 前记录最终 restore 前观测");
  const selections = [...source.matchAll(/observeScenarioTopology\(\{\s*multiday:\s*(?:window|performanceWindow)\.measurementStartTick !== undefined,\s*lastObservedTopology,\s*observeTopology,?\s*\}\)/gu)];
  assert.equal(selections.length, 2, "Native 与 Browser 都必须按多日条件选择最终观测");
});
