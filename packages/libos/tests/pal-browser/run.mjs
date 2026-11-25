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
    args: !ids.length || ids.includes("52") ? ["--js-flags=--allow-natives-syntax"] : [] });
  console.log(JSON.stringify({ browser: browser.version(), wasmSha256: createHash("sha256").update(assets.get("/pal.wasm")[1]).digest("hex"), load: (await readFile("/proc/loadavg", "utf8")).trim(),
    affinity: (await readFile("/proc/self/status","utf8")).match(/^Cpus_allowed_list:\s+(.+)$/m)[1] }));
  const cases = ids.length ? ids.map(Number) : [
    5, 0, 1, 2, 3, 4, ...Array.from({ length: 32 }, (_, i) => i + 20), 6, 6, 6, 6, 6, 7, 8, 9, 52,
  ];
  const scenarios = cases.flatMap((test) => {
    const sinks = test === 41 ? ["full", "contended"] :
      [42, 43].includes(test) ? ["normal", "full", "closed", "blocked", "contended"] : [null];
    return sinks.map((sink) => ({ test, sink }));
  });
  for (const { test, sink } of scenarios) {
    const loadBefore = (await readFile("/proc/loadavg", "utf8")).trim();
    const page = await browser.newPage();
    try {
      await page.goto("http://127.0.0.1:" + server.address().port);
      const record = await page.evaluate(async ([id, sink]) => (await import("/tests/pal-browser/page.mjs")).run(id, sink), [test, sink]);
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
    } finally { await page.close(); }
  }
  assert.ok(performancePassed, "至少一个操作的 31 对配对差中位数超过 5%");
} finally { await browser?.close(); server.close(); }
