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
