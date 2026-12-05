import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnModuleWorker } from "../../browser/browser-transport.ts";
import { startPool } from "../../browser/pal-pool.mjs";

test("100 ms / 5 ms local clocks without origins reject startup before creating workers", async t => {
  let workers = 0, samples = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: class { constructor() { workers++; } } });
  t.after(() => original ? Object.defineProperty(globalThis, "Worker", original) : delete globalThis.Worker);
  const unsupported = /performance\.timeOrigin.*hostClockDegradation=no-time-origin/;
  for (const reading of [100, 5]) {
    t.mock.getter(globalThis, "performance", () => ({ now() { samples++; return reading; } }));
    assert.throws(() => spawnModuleWorker(new URL(import.meta.url), "clock"), unsupported);
    await assert.rejects(startPool({ width: 1 }), unsupported);
    await assert.rejects(import(`../../browser/host-clock-env.ts?missing=${reading}`), unsupported);
  }
  assert.equal(workers, 0);
  assert.equal(samples, 0);
});

test("100 ms / 5 ms local clocks with comparable origins map to 1100 ms / 1105 ms", async t => {
  for (const [origin, reading, expected] of [[1000, 100, 1100], [1100, 5, 1105]]) {
    t.mock.getter(globalThis, "performance", () => ({ timeOrigin: origin, now: () => reading }));
    const clock = await import(`../../browser/host-clock-env.ts?origin=${origin}`);
    assert.equal(clock.hostClockDegradation, "none");
    assert.equal(clock.host_clock_now(), expected);
  }
});
