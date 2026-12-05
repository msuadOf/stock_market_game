import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildBrowser, buildNative, nativeArgs, browserArgs,
  validateBrowserBuildReceipt, validateNativeBuildReceipt,
} from "./libos-build-end-to-end.mjs";
import { exactJson, sha } from "./libos-collect-performance.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const sourceSha256 = "a".repeat(64);
const nativeSha256 = "b".repeat(64);
const wasmSha256 = "c".repeat(64);
const glueSha256 = "d".repeat(64);
const rustc = "rustc fixture\ncommit-hash: fixture\nhost: x86_64-unknown-linux-gnu\n";

async function tempRoot(t) {
  await mkdir(path.join(repo, ".tmp"), { recursive: true });
  const root = await mkdtemp(path.join(repo, ".tmp", "libos-build-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function nativeReceipt(root) {
  return { args: nativeArgs(2), toolchain: "nightly-2026-09-05", rustc,
    sourceSha256, nativeSha256, root };
}

function browserReceipt(root, overrides = {}) {
  return { args: browserArgs(root, 2), toolchain: "nightly-2026-09-05", rustc,
    sourceSha256, wasmSha256, glueSha256,
    artifactManifestSha256: sha(exactJson({ wasm: wasmSha256, glue: glueSha256 })), ...overrides };
}

function browserMetadata(overrides = {}) {
  return { provenance: { sourceSha256, wasmSha256, glueSha256, ...overrides } };
}

test("Native 构建收据拒绝参数、源码、制品和工具链漂移", () => {
  const root = "/repo";
  const valid = nativeReceipt(root);
  assert.doesNotThrow(() => validateNativeBuildReceipt(root, valid, sourceSha256, nativeSha256));
  for (const [mutate, pattern] of [
    [(r) => { r.args = [...nativeArgs(2), "--wrong"]; }, /参数/],
    [(r) => { r.sourceSha256 = "e".repeat(64); }, /源码/],
    [(r) => { r.nativeSha256 = "f".repeat(64); }, /制品/],
    [(r) => { r.toolchain = "stable"; }, /工具链/],
  ]) {
    const receipt = structuredClone(valid);
    mutate(receipt);
    assert.throws(() => validateNativeBuildReceipt(root, receipt, sourceSha256, nativeSha256), pattern);
  }
});

test("Native 构建拒绝覆盖既有收据，且不启动构建", async (t) => {
  const root = await tempRoot(t);
  const target = path.join(root, ".tmp/libos-perf-target/native/release");
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "server.libos-build.json"), "existing");
  let calls = 0;
  await assert.rejects(() => buildNative(root, 1, {
    source: async () => sourceSha256,
    execute: async () => { calls++; },
  }), /拒绝覆盖/);
  assert.equal(calls, 0);
});

test("Native 构建拒绝覆盖既有输出制品", async (t) => {
  const root = await tempRoot(t);
  const target = path.join(root, ".tmp/libos-perf-target/native/release");
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "server"), "existing-server");
  let calls = 0;
  await assert.rejects(() => buildNative(root, 1, {
    source: async () => sourceSha256,
    execute: async () => { calls++; },
  }), /拒绝覆盖/);
  assert.equal(calls, 0);
});

test("Native 构建期间源码变化时拒绝发布收据", async (t) => {
  const root = await tempRoot(t);
  let calls = 0;
  await assert.rejects(() => buildNative(root, 1, {
    source: async () => ++calls === 1 ? sourceSha256 : "e".repeat(64),
    execute: async ({ env }) => {
      const target = path.join(env.CARGO_TARGET_DIR, "release");
      await mkdir(target, { recursive: true });
      await writeFile(path.join(target, "server"), "server");
    },
    rustc: async () => rustc,
  }), /构建期间源码改变/);
  await assert.rejects(() => readFile(path.join(root, ".tmp/libos-perf-target/native/release/server.libos-build.json")), { code: "ENOENT" });
});

test("Browser 构建期间源码变化时拒绝发布收据", async (t) => {
  const root = await tempRoot(t);
  let captures = 0;
  await assert.rejects(() => buildBrowser(root, 1, {
    captureSource: async () => ({ capture: ++captures }),
    sourceSha: (snapshot) => snapshot.capture === 1 ? sourceSha256 : "e".repeat(64),
    configure: async (command) => command,
    execute: async ({ args }) => {
      const outDir = args[args.indexOf("--out-dir") + 1];
      await mkdir(outDir, { recursive: true });
      await writeFile(path.join(outDir, "package.json"), "{}");
    },
    metadata: async () => browserMetadata(),
    verify: async () => {},
    rustc: async () => rustc,
  }), /构建期间源码改变/);
  await assert.rejects(() => readFile(path.join(root, "apps/web/wasm-pkg/.libos-build.json")), { code: "ENOENT" });
});

test("Browser 构建收据拒绝 provenance、glue 和制品清单漂移", () => {
  const root = "/repo";
  const valid = browserReceipt(root);
  assert.doesNotThrow(() => validateBrowserBuildReceipt(root, valid, browserMetadata(), sourceSha256));
  for (const [receipt, metadata, pattern] of [
    [browserReceipt(root, { wasmSha256: "e".repeat(64) }), browserMetadata(), /WASM|provenance/],
    [browserReceipt(root, { glueSha256: "f".repeat(64) }), browserMetadata(), /glue|provenance/],
    [valid, browserMetadata({ sourceSha256: "1".repeat(64) }), /源码|provenance/],
    [browserReceipt(root, { artifactManifestSha256: "2".repeat(64) }), browserMetadata(), /清单/],
  ]) {
    assert.throws(() => validateBrowserBuildReceipt(root, receipt, metadata, sourceSha256), pattern);
  }
});
