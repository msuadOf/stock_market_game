import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { it } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
// 平台分支只准出现在这两个位置：libos（通用封装库本体）与 apps/web-wasm
// （把 libos 绑到浏览器的 wasm 外壳，天然平台相关，登记在案）。
const ALLOWED = ["packages/libos", "apps/web-wasm"];
const CONSUMERS = ["packages/engine", "apps/server", "apps/desktop"];
const HARNESS = "verification-harness";

async function rustFiles(directory) {
  const found = [];
  async function walk(relative) {
    let entries;
    try { entries = await readdir(path.join(root, relative), { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      // 只扫生产代码：集成测试/示例/基准目录与单测模块一样允许平台门控。
      if (["target", "node_modules", "tests", "examples", "benches"].includes(entry.name)) continue;
      const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) await walk(child);
      else if (entry.name.endsWith(".rs")) found.push(child);
    }
  }
  await walk(directory);
  return found;
}

/** 生产代码里的平台分支。测试模块门控与 verification-harness 验证导出是登记例外。 */
async function platformBranches(directory) {
  const branches = [];
  for (const relative of await rustFiles(directory)) {
    if (relative.endsWith("_tests.rs")) continue;
    const lines = (await readFile(path.join(root, relative), "utf8")).split("\n");
    lines.forEach((line, index) => {
      if (!line.includes("cfg(") || (!line.includes("wasm") && !line.includes("target_arch"))) return;
      if (line.includes(HARNESS) || /\btest\b/.test(line)) return;
      if (relative === "packages/engine/build.rs"
          && line.trim() === 'println!("cargo:rustc-check-cfg=cfg(libos_wasm)");') return;
      branches.push({ relative, line: index + 1, text: line.trim() });
    });
  }
  return branches;
}

it("平台分支只能出现在 libos 与登记的 wasm 外壳，消费方生产代码必须零平台知识", { timeout: 20000 }, async () => {
  const leaked = [];
  for (const consumer of CONSUMERS) {
    for (const branch of await platformBranches(consumer)) {
      leaked.push(`${branch.relative}:${branch.line}: ${branch.text}`);
    }
  }
  assert.deepEqual(leaked, [], "逻辑层/服务端/桌面端不得出现平台分支；WASM 差异只归 LibOS");
});

it("libos 必须仍然同时持有两端分支，封装不许被掏空", { timeout: 20000 }, async () => {
  const branches = await platformBranches("packages/libos");
  assert.ok(branches.length >= 20, `libos 平台分支过少（${branches.length}），封装可能被搬到消费方`);
  const joined = branches.map((branch) => branch.text).join("\n");
  assert.match(joined, /cfg\(target_family = "wasm"\)/, "libos 必须保留 wasm 分支");
  assert.match(joined, /cfg\(not\(target_family = "wasm"\)\)/, "libos 必须保留 native 分支");
});

it("通用库不得反向依赖产品代码（只许文档提及路径）", { timeout: 20000 }, async () => {
  const offenders = [];
  for (const relative of await rustFiles("packages/libos")) {
    const lines = (await readFile(path.join(root, relative), "utf8")).split("\n");
    lines.forEach((line, index) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("///") || trimmed.startsWith("//!")) return;
      if (/^\s*(?:pub\s+)?use\s+.*apps\//u.test(line) || /\bapps::/u.test(line)) {
        offenders.push(`${relative}:${index + 1}: ${trimmed}`);
      }
    });
  }
  assert.deepEqual(offenders, [], "libos 是通用库，不得 use 产品 crate 或产品路径");
  for (const relative of await readdir(path.join(root, "packages/libos/browser"))) {
    if (!relative.endsWith(".ts")) continue;
    const source = await readFile(path.join(root, "packages/libos/browser", relative), "utf8");
    assert.ok(!/from\s+["'][^"']*apps\//u.test(source), `packages/libos/browser/${relative} 不得 import 产品代码`);
  }
});
