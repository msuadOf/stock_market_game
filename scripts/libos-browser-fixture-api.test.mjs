import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { it } from "node:test";
import ts from "../apps/web/node_modules/typescript/lib/typescript.js";

const fixture = path.resolve(import.meta.dirname, "../agents/wasm-tombstone-followup/browser-fixture");

// 浏览器夹具不在任何 tsconfig 内，TS 编译不会发现它对 LibOS API 的漂移；
// 这类漂移只会在真实 Chromium 里以 TypeError 形式爆出来（WS4 实测）。
it("浏览器夹具必须按当前 LibOS primary API 构造 supervisor", { timeout: 10000 }, async () => {
  const entries = await readdir(fixture, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".ts")).map((entry) => entry.name).sort();
  assert.ok(files.length > 0, "夹具目录必须存在 TypeScript 入口");
  const violations = [];
  let constructions = 0;
  for (const name of files) {
    const absolute = path.join(fixture, name);
    const bytes = await readFile(absolute, "utf8");
    const source = ts.createSourceFile(absolute, bytes, ts.ScriptTarget.Latest, true);
    assert.equal(source.parseDiagnostics.length, 0, absolute);
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        && ["createEngineSupervisor", "createPrimarySupervisor"].includes(node.expression.text)) {
        constructions += 1;
        const [argument] = node.arguments;
        if (argument === undefined || !ts.isObjectLiteralExpression(argument)) {
          violations.push(`${absolute}: supervisor 选项必须是对象字面量`);
        } else {
          const keys = argument.properties.filter(ts.isPropertyAssignment).map((property) => property.name.getText(source));
          if (!keys.includes("primary")) violations.push(`${absolute}: 必须用 primary 交付被监督主 Worker`);
          if (keys.includes("engine")) violations.push(`${absolute}: 旧选项名 engine 已在 LibOS 去项目化中改名 primary`);
          if (node.expression.text === "createPrimarySupervisor" && !keys.includes("poolAdapter")) {
            violations.push(`${absolute}: R+C 夹具必须显式提供 poolAdapter，禁止回退槽位 Worker`);
          }
        }
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === "bootstrapEngine") {
        violations.push(`${absolute}: bootstrapEngine 已改名 bootstrapPrimary`);
      }
      // 线程角色与 primary 布局字段同批去项目化：engine → primary。
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "role"
        && ts.isStringLiteral(node.initializer) && node.initializer.text === "engine") {
        violations.push(`${absolute}: 线程角色 engine 已改名 primary`);
      }
      if (ts.isElementAccessExpression(node) && /['"]engine['"]/u.test(node.argumentExpression.getText(source))) {
        violations.push(`${absolute}: primary 布局字段 engine 已改名 primary`);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(violations, []);
  assert.ok(constructions >= 2, "必须覆盖夹具中的 supervisor 构造点");
});

it("deferred 夹具必须经 primary handshake 等池 ready 后才能运行合同", { timeout: 10000 }, async () => {
  const engine = await readFile(path.join(fixture, "engine.ts"), "utf8");
  const main = await readFile(path.join(fixture, "main.ts"), "utf8");
  const vite = await readFile(path.join(fixture, "vite.config.mjs"), "utf8");
  assert.match(engine, /createFacadePrimaryHandshake/u);
  assert.match(engine, /await handshake\.configure\(/u);
  assert.match(engine, /handshake\.assertPoolConfigured\(\)/u);
  assert.match(engine, /type:'ready',poolReady:true/u);
  assert.doesNotMatch(engine, /installSubstrate|start_wasm_reclaimer\(/u, "旧 substrate 接线与提前启动消费者都会破坏 R+C 合同");
  assert.match(main, /poolReady !== true/u);
  assert.match(vite, /\/assets\/libos-pool\.mjs/u);
  assert.match(vite, /productAdapter\(/u);
  assert.match(vite, /gate-address-request/u);
  assert.match(vite, /await gateReady/u);
  assert.match(vite, /VERIFICATION_ADAPTER_SIGNATURE_MISMATCH/u);
  assert.match(vite, /VERIFICATION_ADAPTER_FOOTER_MISMATCH/u);
});

it("join lifecycle 必须使用 R+C 执行器且禁止旧槽位 child 完成证明", { timeout: 10000 }, async () => {
  const main = await readFile(path.join(fixture, "join-lifecycle-main.ts"), "utf8");
  const engine = await readFile(path.join(fixture, "join-lifecycle-engine.ts"), "utf8");
  const contract = await readFile(path.join(fixture, "join-lifecycle-contract.mjs"), "utf8");
  assert.match(main, /createPrimarySupervisor/u);
  assert.match(main, /poolAdapter/u);
  assert.match(main, /禁止创建旧槽位 child Worker/u);
  assert.doesNotMatch(main, /createEngineSupervisor|join-lifecycle-child|joinWordOffset|decodeJoinState/u);
  assert.match(engine, /handshake\.assertPoolConfigured\(\)/u);
  assert.match(contract, /libos-executor/u);
  assert.match(contract, /WASM_POOL_FATAL/u);
  assert.match(contract, /incomplete/u);
});

it("full-host engine 必须按 primary transport 契约完成 handshake 配置", { timeout: 10000 }, async () => {
  const engine = await readFile(path.join(fixture, "full-host-engine.ts"), "utf8");
  assert.match(engine, /data\.type !== 'bindPrimaryTransport'/u);
  assert.doesNotMatch(engine, /bindEngineTransport/u);
  assert.match(engine, /createFacadePrimaryHandshake/u);
  assert.match(engine, /role:'primary'/u);
  assert.match(engine, /data\.dataPort\.addEventListener\(['"]message['"]/u);
  assert.match(engine, /data\.type !== 'init'/u);
  const setup = engine.indexOf("glue.facade_slot_init_for_setup(data.setup)");
  const layout = engine.indexOf("glue.facade_slot_layout()");
  const configure = engine.indexOf("await handshake.configure(");
  assert.ok(setup >= 0, "dataPort init 必须把 setup 交给 facade_slot_init_for_setup");
  assert.ok(layout > setup, "facade_slot_layout 必须在 setup 初始化后读取");
  assert.ok(configure > layout, "handshake.configure 必须在 layout 读取后完成");
  assert.match(engine, /await handshake\.configure\(\{module,memory,layout,diagnostics:false\}, waitAbort, waitDeath\)/u);
});

it("full-host Worker URL transform 必须保持 ?worker&url default 导出契约", { timeout: 10000 }, async () => {
  const { fullHostFixturePlugin } = await import("../agents/wasm-tombstone-followup/browser-fixture/full-host-transform.mjs");
  const plugin = fullHostFixturePlugin("/repo");
  assert.equal(plugin.name, "full-host-fixture");
  assert.equal(plugin.enforce, "pre");
  assert.equal(plugin.transform("", "/repo/apps/web/src/host/other-worker.ts?worker&url"), undefined);
  const transformed = plugin.transform("", "/repo/apps/web/src/host/engine-control-worker.ts?worker&url");
  assert.match(transformed, /full-host-control\.ts\?worker&url/u);
  assert.match(transformed, /export default worker;/u);
});

it("full-host 必须校验故障事件存在且按 failurePending、failure、terminal 顺序收尾", { timeout: 10000 }, async () => {
  const { validateFullHostFailureOrder } = await import("../agents/wasm-tombstone-followup/browser-fixture/full-host-order.mjs");
  const failurePending = { type: "failurePending" };
  const failure = { type: "failure", failure: { code: "WASM_WORKER_DEATH" } };
  const terminal = { type: "terminal", release: { kind: "unknown" } };
  const events = [failurePending, { type: "nativeError" }, failure, { type: "termination" }, terminal];
  assert.deepEqual(validateFullHostFailureOrder(events), { failurePendingIndex: 0, failureIndex: 2, terminalIndex: 4 });
});

it("full-host 故障顺序校验必须拒绝缺失任一收尾事件", { timeout: 10000 }, async () => {
  const { validateFullHostFailureOrder } = await import("../agents/wasm-tombstone-followup/browser-fixture/full-host-order.mjs");
  const events = [
    { type: "failurePending" },
    { type: "failure", failure: { code: "WASM_WORKER_DEATH" } },
    { type: "terminal", release: { kind: "unknown" } },
  ];
  for (const missing of ["failurePending", "failure", "terminal"]) {
    assert.throws(() => validateFullHostFailureOrder(events.filter((event) => event.type !== missing)), new RegExp(`缺失.*${missing}`, "u"));
  }
});

it("full-host 故障顺序校验必须拒绝 failurePending、failure、terminal 乱序", { timeout: 10000 }, async () => {
  const { validateFullHostFailureOrder } = await import("../agents/wasm-tombstone-followup/browser-fixture/full-host-order.mjs");
  const ordered = [
    { type: "failurePending" },
    { type: "failure", failure: { code: "WASM_WORKER_DEATH" } },
    { type: "terminal", release: { kind: "unknown" } },
  ];
  for (const sequence of [
    [ordered[1], ordered[0], ordered[2]],
    [ordered[0], ordered[2], ordered[1]],
    [ordered[2], ordered[0], ordered[1]],
  ]) {
    assert.throws(() => validateFullHostFailureOrder(sequence), /顺序/u);
  }
});

it("full-host 故障顺序校验必须拒绝非 unknown terminal", { timeout: 10000 }, async () => {
  const { validateFullHostFailureOrder } = await import("../agents/wasm-tombstone-followup/browser-fixture/full-host-order.mjs");
  for (const kind of ["released", undefined]) {
    assert.throws(() => validateFullHostFailureOrder([
      { type: "failurePending" },
      { type: "failure", failure: { code: "WASM_WORKER_DEATH" } },
      { type: "terminal", release: { kind } },
    ]), /unknown/u);
  }
});

it("full-host 关停预算与故障断言覆盖生产 6000ms 合同", { timeout: 10000 }, async () => {
  const host = await readFile(path.join(fixture, "full-host.mjs"), "utf8");
  const control = await readFile(path.join(fixture, "full-host-control.ts"), "utf8");
  assert.deepEqual([...host.matchAll(/timeout: (\d+)/g)].map((match) => Number(match[1])), [8000, 8000]);
  assert.match(host, /import \{ validateFullHostFailureOrder \} from '\.\/full-host-order\.mjs'/u);
  assert.match(host, /validateFullHostFailureOrder\(events\)/u);
  assert.match(host, /failure\?\.failure\.code, 'WASM_WORKER_DEATH'/u);
  assert.match(host, /event\.type\s*===\s*['"]nativeError['"]\s*&&\s*event\.message\.includes\(\s*['"]WASM_PRIMARY_TOMBSTONE_PROBE['"]\s*\)/u);
  assert.doesNotMatch(host, /event\.type\s*===\s*['"]nativeError['"]\s*&&\s*event\.message\.includes\(\s*['"]unreachable['"]\s*\)/u);
  assert.match(host, /event\.release\.kind === 'unknown'/u);
  assert.match(host, /typeof event\.filename === 'string'/u);
  assert.match(control, /filename: event\.filename, lineno: event\.lineno, colno: event\.colno/u);
});

it("serde engine 必须按产品 primary 顺序初始化并等待页面命令", { timeout: 10000 }, async () => {
  const source = await readFile(path.join(fixture, "serde-engine.ts"), "utf8");
  const engine = source.slice(source.indexOf('async function initialize'));
  const ordered = [
    "createFacadeSharedMemory(",
    "handshake.registerMemory(memory)",
    "bindFacadeThreadEnvironment(",
    "instantiateFacadeModule(glue,module,memory)",
    "glue.wasm_tombstone_init_primary()",
    "handshake.registerDeath(primary)",
    "glue.init_wasm_wait(",
    "glue.facade_slot_init_for_setup(init.setup)",
    "glue.facade_slot_layout()",
    "installFacadeSlotLayout(layout)",
    "await handshake.configure(",
  ];
  let previous = -1;
  for (const token of ordered) {
    const index = engine.indexOf(token);
    assert.ok(index > previous, `serde 初始化步骤缺失或顺序错误：${token}`);
    previous = index;
  }
  assert.match(engine, /handshake\.assertPoolConfigured\(\)/u);
  assert.match(engine, /serde\.js_serde_wasm_test_count\(\)/u);
  assert.match(engine, /serde\.js_serde_wasm_test_name\(position\)/u);
  assert.match(engine, /serde\.js_serde_wasm_test_name\(testIndex\)/u);
  assert.match(engine, /serde\.run_js_serde_wasm_test\(testIndex\)/u);
  assert.doesNotMatch(engine, /verification_tombstone_primary_panic/u);
});

it("serde 清单必须拒绝零测试、重复、缺失与未知测试", { timeout: 10000 }, async () => {
  const { validateSerdeInventory, SERDE_TEST_NAMES } = await import("../agents/wasm-tombstone-followup/browser-fixture/serde-contract.mjs");
  assert.equal(SERDE_TEST_NAMES.length, 7);
  assert.deepEqual(validateSerdeInventory(7, SERDE_TEST_NAMES), SERDE_TEST_NAMES);
  assert.throws(() => validateSerdeInventory(0, []), /零测试/u);
  assert.throws(() => validateSerdeInventory(7, [...SERDE_TEST_NAMES.slice(0, 6), SERDE_TEST_NAMES[0]]), /重复/u);
  assert.throws(() => validateSerdeInventory(6, SERDE_TEST_NAMES.slice(0, 6)), /缺失/u);
  assert.throws(() => validateSerdeInventory(8, [...SERDE_TEST_NAMES, "unexpected"]), /未知/u);
});

it("serde 运行器必须逐页执行清单并在正常 final release 后收尾", { timeout: 10000 }, async () => {
  const host = await readFile(path.join(fixture, "serde-browser.mjs"), "utf8");
  const page = await readFile(path.join(fixture, "serde.ts"), "utf8");
  const control = await readFile(path.join(fixture, "serde-control.ts"), "utf8");
  assert.match(host, /chromium\.launch\(\{ headless: true \}\)/u);
  assert.match(host, /crossOriginIsolated/u);
  assert.match(host, /validateSerdeInventory\(/u);
  assert.match(host, /new Promise\(\(_, reject\) => \{ timer = setTimeout\(\(\) => reject\(new Error\(`\$\{label\} 超过 8000ms`\)\), 8000\)/u);
  assert.match(host, /await runPage\('run', index\)/u);
  assert.match(host, /assert\.deepEqual\(tests\.map\(test => test\.name\), SERDE_TEST_NAMES/u);
  assert.match(page, /new Worker\(new URL\('\.\/serde-control\.ts'/u);
  assert.match(page, /new MessageChannel\(\)/u);
  assert.match(page, /type: 'beginShutdown'/u);
  assert.match(page, /type: 'shutdown'/u);
  assert.match(page, /release\?\.kind !== 'released'/u);
  assert.match(page, /growthStopped !== true/u);
  assert.match(page, /referencesDropped !== true/u);
  assert.match(control, /createEngineControlOwner\(/u);
  assert.match(control, /new URL\('\.\/serde-engine\.ts'/u);
  assert.match(control, /new URL\('\.\/child\.ts'/u);
  assert.doesNotMatch(control, /full-host-engine\.ts/u);
});

// WS1 把 reclaimer 线程名 engine-deferred-drop 改为 libos-deferred-drop（Rust 侧由
// terminology_guard 强制，但该守卫只覆盖 packages/libos）；夹具与 perf 台账里的旧名
// 会让浏览器合同把真实后台析构误判成"没有专属 Worker"。
it("浏览器夹具与性能台账不得残留旧 reclaimer 线程名", { timeout: 10000 }, async () => {
  const roots = [
    path.resolve(import.meta.dirname, "../agents/wasm-tombstone-followup/browser-fixture"),
    path.resolve(import.meta.dirname, "../agents/libos-contract/browser-perf"),
  ];
  const stale = [];
  for (const root of roots) {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      // 只扫会被执行或加载的文件：Markdown 需要如实登记历史旧名，不在此列。
      if (!entry.isFile() || entry.name.endsWith(".md")) continue;
      const absolute = path.join(root, entry.name);
      const bytes = await readFile(absolute, "utf8");
      if (bytes.includes("engine-deferred-drop")) stale.push(absolute);
    }
  }
  assert.deepEqual(stale, []);
});
