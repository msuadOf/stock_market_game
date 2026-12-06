import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  browserArgs, browserCompileArgs, buildBrowserCompile, buildBrowserPackage, buildNative,
  buildNativePrepare, nativeArgs, nativePrepareArgs, loadBrowserEnvironment,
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

function nativeArtifacts(targetDir) {
  return ["engine", "libos", "native_store"].map((name) => ({ target: { name, kind: [name === "engine" ? "rlib" : "lib"] }, fresh: true,
    filenames: [path.join(targetDir, "release/deps", `lib${name}.rlib`)] }));
}

async function writeNativeDependencies(targetDir) {
  for (const artifact of nativeArtifacts(targetDir)) {
    await mkdir(path.dirname(artifact.filenames[0]), { recursive: true });
    await writeFile(artifact.filenames[0], `${artifact.target.name}-library`);
  }
  return nativeArtifacts(targetDir).map((artifact) => ({ ...artifact, fresh: false }));
}

async function prepareNativeFixture(root, deps = {}) {
  await buildNativePrepare(root, 1, { source: async () => sourceSha256,
    execute: async ({ env }) => {
      const directory = path.join(env.CARGO_TARGET_DIR, "release");
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "libserver.rlib"), "library");
      return writeNativeDependencies(env.CARGO_TARGET_DIR);
    }, rustc: async () => rustc, ...deps });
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

test("Native workflow 依次执行两个独立受预算监督的构建阶段", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/libos-performance.yml", import.meta.url), "utf8");
  const prepareIndex = workflow.indexOf("libos-build-end-to-end.mjs native-prepare");
  const nativeIndex = workflow.indexOf("libos-build-end-to-end.mjs native ");
  assert.ok(prepareIndex >= 0 && nativeIndex > prepareIndex, "Native 必须先预编译再完成最终 binary");
  for (const index of [prepareIndex, nativeIndex]) {
    const step = workflow.slice(workflow.lastIndexOf("      - name:", index), index);
    assert.match(step, /libos-remaining-budget\.mjs "\$LIBOS_PERF_DEADLINE"/);
    assert.match(step, /run-long-validation\.mjs "\$remaining" --/);
  }
  assert.doesNotMatch(workflow, /run-long-validation\.mjs 300000 --/);
});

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

test("Native 预编译只构建 server library，最终阶段复用目标目录并校验 Fresh", async (t) => {
  const root = await tempRoot(t);
  const target = path.join(root, ".tmp/libos-perf-target/native");
  const library = path.join(target, "release/libserver.rlib");
  const server = path.join(target, "release/server");
  const commands = [];
  const execute = async (command) => {
    commands.push(command);
    assert.deepEqual(command.args, command === commands[0] ? nativePrepareArgs(2) : nativeArgs(2));
    assert.equal(command.env.CARGO_TARGET_DIR, target);
    await mkdir(path.dirname(library), { recursive: true });
    if (commands.length === 1) {
      await writeFile(library, "prepared-library");
      return writeNativeDependencies(target);
    }
    await writeFile(server, "server");
    return nativeArtifacts(target);
  };
  let artifacts;
  const prepareExecute = async (command) => { artifacts = await execute(command); return artifacts; };
  const prepared = await buildNativePrepare(root, 2, { source: async () => sourceSha256, execute: prepareExecute, rustc: async () => rustc });
  assert.equal(prepared.targetDirectory, target);
  const result = await buildNative(root, 2, { source: async () => sourceSha256, execute, rustc: async () => rustc });
  assert.deepEqual(result, { server, receiptPath: `${server}.libos-build.json` });
  assert.equal(commands.length, 2);
  const prepareReceipt = JSON.parse(await readFile(prepared.receiptPath, "utf8"));
  assert.equal(prepareReceipt.dependencies.engine.sha256, sha("engine-library"), "冷预编译必须记录实际 rlib，而不要求它已经 Fresh");
  const receipt = JSON.parse(await readFile(result.receiptPath, "utf8"));
  assert.deepEqual(receipt.args, nativeArgs(2));
  assert.equal(receipt.nativeSha256, sha("server"));
});

test("Native 最终阶段拒绝覆盖、源码漂移及被改写的预编译库", async (t) => {
  const root = await tempRoot(t);
  const target = path.join(root, ".tmp/libos-perf-target/native");
  let captures = 0;
  await assert.rejects(() => buildNativePrepare(root, 1, {
    source: async () => ++captures === 1 ? sourceSha256 : "e".repeat(64),
    execute: async () => {}, rustc: async () => rustc,
  }), /构建期间源码改变/);
  captures = 0;
  await assert.rejects(() => buildNative(root, 1, { source: async () => sourceSha256 }), /预编译阶段收据/);
  await prepareNativeFixture(root);
  await writeFile(path.join(target, "release/deps/libengine.rlib"), "tampered");
  await assert.rejects(() => buildNative(root, 1, { source: async () => sourceSha256,
    rustc: async () => rustc, execute: async () => nativeArtifacts(target) }), /核心依赖.*不匹配|重编译或改写/);
});

test("Native 最终阶段拒绝核心依赖重编译及 rustc 漂移", async (t) => {
  const root = await tempRoot(t);
  await prepareNativeFixture(root);
  await assert.rejects(() => buildNative(root, 1, { source: async () => sourceSha256,
    rustc: async () => `${rustc}drifted\n`, execute: async () => [] }), /rustc 工具链漂移/);
  await assert.rejects(() => buildNative(root, 1, { source: async () => sourceSha256,
    rustc: async () => rustc, execute: async () => [{ target: { name: "engine", kind: ["lib"] }, fresh: false, filenames: [] }] }), /不是 Fresh/);
});

test("Native 构建拒绝覆盖既有收据，且不启动构建", async (t) => {
  const root = await tempRoot(t);
  await prepareNativeFixture(root);
  const target = path.join(root, ".tmp/libos-perf-target/native/release");
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "server.libos-build.json"), "existing");
  let calls = 0;
  await assert.rejects(() => buildNative(root, 1, {
    source: async () => sourceSha256,
    execute: async () => { calls++; }, rustc: async () => rustc,
  }), /拒绝覆盖/);
  assert.equal(calls, 0);
});

test("Native 构建拒绝覆盖既有输出制品", async (t) => {
  const root = await tempRoot(t);
  await prepareNativeFixture(root);
  const target = path.join(root, ".tmp/libos-perf-target/native/release");
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "server"), "existing-server");
  let calls = 0;
  await assert.rejects(() => buildNative(root, 1, {
    source: async () => sourceSha256,
    execute: async () => { calls++; }, rustc: async () => rustc,
  }), /拒绝覆盖/);
  assert.equal(calls, 0);
});

test("Native 构建期间源码变化时拒绝发布收据", async (t) => {
  const root = await tempRoot(t);
  await prepareNativeFixture(root);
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

test("Browser Cargo 编译期间源码变化时拒绝发布阶段收据", async (t) => {
  const root = await tempRoot(t);
  let captures = 0;
  await assert.rejects(() => buildBrowserCompile(root, 1, {
    captureSource: async () => ({ capture: ++captures }),
    sourceSha: (snapshot) => snapshot.capture === 1 ? sourceSha256 : "e".repeat(64),
    prepareEnvironment: async () => ({}),
    execute: async ({ env }) => {
      const directory = path.join(env.CARGO_TARGET_DIR, "wasm32-unknown-unknown/release");
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "web_wasm.wasm"), "raw-wasm");
    },
  }), /构建期间源码改变/);
  await assert.rejects(() => readFile(path.join(root, ".tmp/libos-perf-target/browser/.libos-browser-compile.json")), { code: "ENOENT" });
});

test("Browser Cargo 与 wasm-pack 是独立阶段，包装阶段复用同一目标库且内容不变", async (t) => {
  const root = await tempRoot(t);
  const targetDirectory = path.join(root, ".tmp/libos-perf-target/browser");
  const rawWasm = path.join(targetDirectory, "wasm32-unknown-unknown/release/web_wasm.wasm");
  const environment = { CARGO_TARGET_DIR: targetDirectory, WASM_PANIC_SYSROOT: path.join(root, "shared-sysroot") };
  const commands = [];
  let prepareCalls = 0;
  const compiled = await buildBrowserCompile(root, 2, {
    captureSource: async () => ({}),
    sourceSha: () => sourceSha256,
    prepareEnvironment: async () => { prepareCalls++; return environment; },
    execute: async (command) => {
      commands.push(command);
      assert.equal(command.command, "cargo");
      assert.equal(command.cwd, path.join(root, "apps/web-wasm"), "Cargo 必须从产品 crate 目录加载共享内存配置");
      assert.deepEqual(command.args, browserCompileArgs(2));
      await mkdir(path.dirname(rawWasm), { recursive: true });
      await writeFile(rawWasm, "raw-wasm");
    },
  });
  assert.equal(compiled.targetDirectory, targetDirectory);
  const before = await readFile(rawWasm);
  const packaged = await buildBrowserPackage(root, 2, {
    captureSource: async () => ({}),
    sourceSha: () => sourceSha256,
    loadEnvironment: async (receivedRoot, receipt) => {
      assert.equal(receivedRoot, root);
      assert.equal(receipt.targetDirectory, targetDirectory);
      return environment;
    },
    configure: async (command, run) => run(command),
    execute: async (command) => {
      commands.push(command);
      assert.equal(command.command, "wasm-pack");
      assert.equal(command.env.CARGO_TARGET_DIR, targetDirectory);
      assert.equal(command.env.WASM_PANIC_SYSROOT, environment.WASM_PANIC_SYSROOT);
      assert.equal(command.env.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS, undefined, "rustflags 必须由产品 crate 的 Cargo config 提供");
      assert.equal(command.env.CARGO_ENCODED_RUSTFLAGS, undefined, "WASM rustflags 不得泄漏到宿主 wasm-bindgen CLI 安装");
      assert.ok(!command.args.includes("--features"), "产品包装阶段不得启用 verification-harness");
      const outDir = command.args[command.args.indexOf("--out-dir") + 1];
      await mkdir(outDir, { recursive: true });
      await writeFile(path.join(outDir, "web_wasm_bg.wasm"), "optimized-wasm");
      await writeFile(path.join(outDir, "web_wasm.js"), "// glue\n");
    },
    metadata: async () => browserMetadata({ wasmSha256, glueSha256: sha("// glue\n") }),
    verify: async () => {},
    rustc: async () => rustc,
  });
  assert.equal(packaged.packageDirectory, path.join(root, "apps/web/wasm-pkg"));
  assert.equal(prepareCalls, 1);
  assert.deepEqual(commands.map(({ command }) => command), ["cargo", "wasm-pack"]);
  assert.deepEqual(await readFile(rawWasm), before, "包装阶段不得重编译或改写第一阶段目标库");
});

test("Browser 包装期间源码变化时拒绝发布最终收据和 provenance", async (t) => {
  const root = await tempRoot(t);
  const targetDirectory = path.join(root, ".tmp/libos-perf-target/browser");
  const rawWasm = path.join(targetDirectory, "wasm32-unknown-unknown/release/web_wasm.wasm");
  await mkdir(path.dirname(rawWasm), { recursive: true });
  await writeFile(rawWasm, "raw-wasm");
  await buildBrowserCompile(root, 1, {
    captureSource: async () => ({}), sourceSha: () => sourceSha256,
    prepareEnvironment: async () => ({}), execute: async () => {},
  });
  let captures = 0;
  let rustcCalls = 0;
  await assert.rejects(() => buildBrowserPackage(root, 1, {
    captureSource: async () => ({ capture: ++captures }),
    sourceSha: (snapshot) => snapshot.capture === 1 ? sourceSha256 : "e".repeat(64),
    loadEnvironment: async () => ({}),
    configure: async (command, run) => run(command),
    execute: async (command) => {
      const outDir = command.args[command.args.indexOf("--out-dir") + 1];
      await mkdir(outDir, { recursive: true });
      await writeFile(path.join(outDir, "web_wasm_bg.wasm"), "optimized-wasm");
      await writeFile(path.join(outDir, "web_wasm.js"), "// glue\n");
    },
    metadata: async () => browserMetadata({ wasmSha256, glueSha256: sha("// glue\n") }),
    verify: async () => {},
    rustc: async () => { rustcCalls++; return rustc; },
  }), /Browser 构建期间源码改变/);
  assert.equal(captures, 2, "必须在包装后重新读取源码，不能只检查包装前或 provenance");
  assert.equal(rustcCalls, 0, "源码漂移必须在读取工具链和生成最终收据前失败");
  const destination = path.join(root, "apps/web/wasm-pkg");
  await assert.rejects(() => lstat(destination), { code: "ENOENT" });
  await assert.rejects(() => readFile(path.join(destination, ".libos-build.json")), { code: "ENOENT" });
});

test("Browser 环境加载只共享 wrapper/sysroot，不向宿主命令注入 rustflags", async (t) => {
  const root = await tempRoot(t);
  const directory = path.join(root, ".tmp/libos-perf-target/browser-environment");
  const wrapper = path.join(directory, "rustc-wrapper");
  const sysroot = path.join(directory, "sysroot");
  await mkdir(sysroot, { recursive: true });
  await writeFile(wrapper, "wrapper-fixture");
  await writeFile(path.join(directory, "environment.json"), JSON.stringify({
    toolchain: "nightly-2026-09-05", wrapperSha256: sha("wrapper-fixture"), rustflags: "fixture-flags",
  }));
  const environment = await loadBrowserEnvironment(root, { readRustflags: async () => "fixture-flags" });
  assert.deepEqual(environment, { RUSTC_WRAPPER: wrapper, WASM_PANIC_SYSROOT: sysroot });
  assert.equal(environment.CARGO_ENCODED_RUSTFLAGS, undefined);
  assert.equal(environment.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS, undefined);
});

test("Browser 包装阶段缺少 Cargo 阶段收据时显式失败", async (t) => {
  const root = await tempRoot(t);
  await assert.rejects(() => buildBrowserPackage(root, 1, {
    captureSource: async () => ({}),
  }), /Browser Cargo 编译阶段/);
});

test("Browser 包装阶段拒绝已被改写的 Cargo 目标库", async (t) => {
  const root = await tempRoot(t);
  const targetDirectory = path.join(root, ".tmp/libos-perf-target/browser");
  const rawWasm = path.join(targetDirectory, "wasm32-unknown-unknown/release/web_wasm.wasm");
  await mkdir(path.dirname(rawWasm), { recursive: true });
  await writeFile(rawWasm, "raw-wasm");
  await buildBrowserCompile(root, 1, {
    captureSource: async () => ({}), sourceSha: () => sourceSha256,
    prepareEnvironment: async () => ({}), execute: async () => {},
  });
  await writeFile(rawWasm, "tampered-wasm");
  await assert.rejects(() => buildBrowserPackage(root, 1, {
    captureSource: async () => ({}), sourceSha: () => sourceSha256,
  }), /目标库.*(改变|不匹配)/);
});

test("Browser 包装阶段在环境加载前失败也清理私有 sysroot", async (t) => {
  const root = await tempRoot(t);
  const targetDirectory = path.join(root, ".tmp/libos-perf-target/browser");
  const rawWasm = path.join(targetDirectory, "wasm32-unknown-unknown/release/web_wasm.wasm");
  const environmentDirectory = path.join(root, ".tmp/libos-perf-target/browser-environment");
  await mkdir(path.dirname(rawWasm), { recursive: true });
  await mkdir(environmentDirectory, { recursive: true });
  await writeFile(rawWasm, "raw-wasm");
  await buildBrowserCompile(root, 1, {
    captureSource: async () => ({}), sourceSha: () => sourceSha256,
    prepareEnvironment: async () => ({}), execute: async () => {},
  });
  await writeFile(rawWasm, "tampered-wasm");
  await assert.rejects(() => buildBrowserPackage(root, 1, {
    captureSource: async () => ({}), sourceSha: () => sourceSha256,
  }), /目标库.*(改变|不匹配)/);
  await assert.rejects(() => lstat(environmentDirectory), { code: "ENOENT" });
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
