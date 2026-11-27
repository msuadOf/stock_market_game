import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { instanceFactory } from "../../tools/pal-instance-glue.mjs";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const [artifact, browserBin, playwright, ...ids] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(resolve(playwright)));
const assets = new Map([["/", ["text/html", "<!doctype html><title>PAL</title>"]],
  ["/pal.wasm", ["application/wasm", await readFile(artifact)]]]);
assets.set("/tests/pal-browser/instance.mjs", ["text/javascript", instanceFactory(await readFile(resolve(artifact, "../pal_browser_contract.js"), "utf8"))]);
for (const file of ["tests/pal-browser/page.mjs", "tests/pal-browser/client.mjs", "tests/pal-browser/adapter.mjs",
  "browser/pal-control.mjs", "browser/pal-executor.mjs", "browser/pal-pool.mjs", "browser/pal-imports.mjs"]) {
  assets.set("/" + file, ["text/javascript", await readFile(new URL("../../" + file, import.meta.url))]);
}
const server = createServer((req, res) => {
  const item = assets.get(req.url);
  res.writeHead(item ? 200 : 404, { "Content-Type": item?.[0] ?? "text/plain",
    "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" });
  res.end(item?.[1]);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
let browser;
let performancePassed = true;
try {
  browser = await chromium.launch({ executablePath: browserBin, headless: true,
    args: !ids.length || ids.includes("52") || ids.includes("41") || ids.some(id => ["59", "61", "64"].includes(id)) ? ["--js-flags=--allow-natives-syntax"] : [] });
  console.log(JSON.stringify({ browser: browser.version(), wasmSha256: createHash("sha256").update(assets.get("/pal.wasm")[1]).digest("hex"), load: (await readFile("/proc/loadavg", "utf8")).trim(),
    affinity: (await readFile("/proc/self/status","utf8")).match(/^Cpus_allowed_list:\s+(.+)$/m)[1] }));
  const cases = ids.length ? ids.map(Number) : [
    5, 0, 1, 2, 3, 4, ...Array.from({ length: 32 }, (_, i) => i + 20), 6, 6, 6, 6, 6, 7, 8, 9, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66,
  ];
  const scenarios = cases.flatMap((test) => {
    const sinks = test === 41 ? ["full", "contended"] :
      [42, 43].includes(test) ? ["normal", "full", "closed", "blocked", "contended"] : [null];
    return sinks.map((sink) => ({ test, sink }));
  });
  for (const { test, sink } of scenarios) {
    const loadBefore = (await readFile("/proc/loadavg", "utf8")).trim();
    const page = await browser.newPage();
    const live = new Set(), exited = new Set();
    const cdp = [41, 61, 64].includes(test) ? await browser.newBrowserCDPSession() : undefined;
    if (cdp) {
      cdp.on("Target.targetInfoChanged", ({ targetInfo }) => {
        if (targetInfo.url.endsWith("/pal-executor.mjs")) live.add(targetInfo.targetId);
      });
      cdp.on("Target.targetCreated", ({ targetInfo }) => {
        if (targetInfo.url.endsWith("/pal-executor.mjs")) live.add(targetInfo.targetId);
      });
      cdp.on("Target.targetDestroyed", ({ targetId }) => exited.add(targetId));
      await cdp.send("Target.setDiscoverTargets", { discover: true });
    }
    try {
      await page.goto("http://127.0.0.1:" + server.address().port);
      const record = await page.evaluate(async ([id, sink]) => (await import("/tests/pal-browser/page.mjs")).run(id, sink), [test, sink]);
      if (cdp) {
        const end = Date.now() + 5000;
        while (live.size !== 2 || ![...live].every(id => exited.has(id))) {
          if (Date.now() > end) throw new Error("missing physical executor destruction receipts: " + live.size);
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      }
      const receipt = record?.receipt ?? record;
      if (![7, 8, 9, 52].includes(test)) assert.equal(receipt, 1);
      let budget;
      if (test === 7 || test === 52) {
        budget = {};
        for (const [name, { rows }] of Object.entries(receipt)) {
          assert.equal(rows.length, 31);
          assert.ok(rows.every(({ direct, facade }) => direct > 0 && facade > 0));
          const differences = rows.map(({ direct, facade }) => 100 * (facade / direct - 1)).sort((a, b) => a - b);
          budget[name] = differences[15];
          if (budget[name] > 5) performancePassed = false;
        }
      }
      console.log(JSON.stringify({ test, sink, receipt, budget, loadBefore, loadAfter: (await readFile("/proc/loadavg", "utf8")).trim(), stats: record?.stats }));
    } finally { await cdp?.detach(); await page.close(); }
  }
  assert.ok(performancePassed, "至少一个操作的 31 对配对差中位数超过 5%");
} finally { await browser?.close(); server.close(); }
