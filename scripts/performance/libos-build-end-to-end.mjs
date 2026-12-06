#!/usr/bin/env node
// 构建端到端对照所需的两个真实制品；判定与采样由独立入口负责。
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { cp, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { executeBuildCommand } from "../build-targets.mjs";
import { verifySharedMemoryArtifact } from "../check-web-release-wasm.mjs";
import { preparePalSysroot } from "../../packages/libos/tools/prepare-pal-sysroot.mjs";
import { executeWasmPackBuild } from "../wasm-pack-build.mjs";
import {
  captureWasmBuildSourceIdentity, readWasmPackageMetadata, wasmBuildSourceSha256,
} from "../wasm-package-capability.mjs";
import { TARGET_FEATURES, TOOLCHAIN } from "./libos-end-to-end-contract.mjs";
import { exactJson, identity, sha } from "./libos-collect-performance.mjs";

export { TARGET_FEATURES, TOOLCHAIN };
export const NATIVE_FEATURE = "host-parity";
export const PERFORMANCE_TARGET_DIR = ".tmp/libos-perf-target";
export const BROWSER_COMPILE_RECEIPT = ".libos-browser-compile.json";
export const NATIVE_PREPARE_RECEIPT = ".libos-native-prepare.json";
const BROWSER_ENVIRONMENT = ".tmp/libos-perf-target/browser-environment";
const execFileAsync = promisify(execFile);
const NATIVE_SOURCES = ["Cargo.toml", "Cargo.lock", ".cargo", "rust-toolchain.toml", "apps/server", "packages"];
const NATIVE_DEPENDENCIES = new Set(["engine", "libos", "native_store"]);

function executeNativeCommand(command) {
  return new Promise((resolve, reject) => {
    const environment = { ...process.env, ...command.env };
    for (const name of ["VITE_ENGINE_HOST", "VITE_REMOTE_BASE_URL", "VITE_REMOTE_TOKEN"]) delete environment[name];
    const child = spawn(command.command, [...command.args, "--message-format=json-render-diagnostics"],
      { cwd: command.cwd, env: environment, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    const artifacts = [];
    let pending = "";
    const accept = (line) => {
      if (!line) return;
      let message;
      try { message = JSON.parse(line); }
      catch (error) { reject(new Error(`Native Cargo JSON 输出无效：${error.message}`, { cause: error })); return; }
      if (message.reason === "compiler-artifact") artifacts.push(message);
      else if (message.reason === "compiler-message") process.stderr.write(message.message.rendered);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        accept(line);
      }
    });
    child.once("error", (error) => reject(new Error(`无法启动 Native Cargo：${error.message}`, { cause: error })));
    child.once("close", (code, signal) => {
      if (code !== 0) { reject(new Error(`Native cargo 失败：${code === null ? signal : `exit ${code}`}`)); return; }
      try {
        accept(pending);
        resolve(artifacts);
      } catch (error) { reject(new Error(`Native Cargo JSON 输出无效：${error.message}`, { cause: error })); }
    });
  });
}

async function nativeDependencyState(artifacts, { requireFresh = true } = {}) {
  const state = {};
  for (const artifact of artifacts) {
    if (!NATIVE_DEPENDENCIES.has(artifact.target.name) || !artifact.target.kind.some((kind) => kind === "lib" || kind === "rlib")) continue;
    if (requireFresh) assert.equal(artifact.fresh, true, `Native 依赖 ${artifact.target.name} 不是 Fresh，禁止发布性能制品`);
    const filename = artifact.filenames.find((entry) => entry.endsWith(".rlib"));
    assert.ok(filename, `Native 依赖 ${artifact.target.name} 缺少 rlib`);
    const [stat, bytes] = await Promise.all([lstat(filename), readFile(filename)]);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), `Native 依赖 ${artifact.target.name} 目标库无效`);
    state[artifact.target.name] = { filename, sha256: sha(bytes), mtimeMs: stat.mtimeMs };
  }
  assert.deepEqual(Object.keys(state).sort(), [...NATIVE_DEPENDENCIES].sort(), "Native Cargo 未报告全部核心依赖");
  return state;
}

export async function nativeSource(root) {
  return (await identity(root, NATIVE_SOURCES)).sourceTreeSha256;
}

export function nativeArgs(jobs) {
  return [`+${TOOLCHAIN}`, "build", "--locked", "--release", "-p", "server", "--bin", "server",
    "--features", NATIVE_FEATURE, "--jobs", String(jobs)];
}

export function nativePrepareArgs(jobs) {
  return [`+${TOOLCHAIN}`, "build", "--locked", "--release", "-p", "server", "--lib",
    "--features", NATIVE_FEATURE, "--jobs", String(jobs)];
}

export function browserCompileArgs(jobs) {
  return [`+${TOOLCHAIN}`, "build", "--locked", "--release", "-p", "web-wasm",
    "--target", "wasm32-unknown-unknown", "--jobs", String(jobs)];
}

export function browserArgs(root, jobs) {
  return ["build", "apps/web-wasm", "--target", "web", "--release", "--out-dir",
    path.join(root, "apps/web-wasm/wasm-pack-output/libos-perf/wasm/pkg"), "--locked"];
}

function validateNativeArguments(native) {
  const nativeExpected = nativeArgs(1);
  assert.deepEqual(native.args.slice(0, -2), nativeExpected.slice(0, -2), "Native 构建参数不匹配锁定配置");
  const jobs = Number(native.args.at(-1));
  assert.ok(Number.isSafeInteger(jobs) && jobs > 0, "Native jobs 无效");
  assert.ok(native.args.includes("--release") && native.args.includes("--locked"), "Native 必须使用 locked release");
}

function validateBrowserArguments(sourceRoot, browser) {
  assert.deepEqual(browser.args, browserArgs(sourceRoot, 1), "Browser 构建参数不匹配锁定配置");
  assert.ok(browser.args.includes("--release") && browser.args.includes("--locked"), "Browser 必须使用 locked release");
}

export function validateBuildArguments(sourceRoot, native, browser) {
  validateNativeArguments(native);
  validateBrowserArguments(sourceRoot, browser);
}

export function validateNativeBuildReceipt(sourceRoot, receipt, expectedSourceSha256, expectedNativeSha256) {
  validateNativeArguments(receipt);
  assert.equal(receipt.toolchain, TOOLCHAIN, "Native 构建收据工具链不匹配");
  assert.equal(receipt.sourceSha256, expectedSourceSha256, "Native 构建收据不是当前源码");
  assert.equal(receipt.nativeSha256, expectedNativeSha256, "Native 制品不匹配构建收据");
  return receipt;
}

export function validateBrowserBuildReceipt(sourceRoot, receipt, metadata, expectedSourceSha256) {
  validateBrowserArguments(sourceRoot, receipt);
  assert.equal(receipt.toolchain, TOOLCHAIN, "Browser 构建收据工具链不匹配");
  assert.equal(receipt.sourceSha256, expectedSourceSha256, "Browser 构建收据不是当前源码");
  assert.equal(receipt.sourceSha256, metadata.provenance.sourceSha256, "Browser 构建收据不是当前源码 provenance");
  assert.equal(receipt.wasmSha256, metadata.provenance.wasmSha256, "Browser WASM 不匹配 provenance");
  assert.equal(receipt.glueSha256, metadata.provenance.glueSha256, "Browser glue 不匹配 provenance");
  assert.equal(receipt.artifactManifestSha256,
    sha(exactJson({ wasm: receipt.wasmSha256, glue: receipt.glueSha256 })), "Browser 制品清单摘要不匹配构建收据");
  return receipt;
}

async function assertAbsent(filename) {
  try {
    await lstat(filename);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error(`拒绝覆盖既有性能制品或收据：${filename}`);
}

async function writeReceipt(filename, value) {
  const staging = `${filename}.${process.pid}`;
  await writeFile(staging, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  await rename(staging, filename);
}

function validateJobs(jobs) {
  assert.ok(Number.isSafeInteger(jobs) && jobs > 0 && jobs <= availableParallelism(),
    "请指定有效的 Cargo jobs 数");
}

function validateNativePrepareArguments(prepare) {
  assert.deepEqual(prepare.args.slice(0, -1), nativePrepareArgs(1).slice(0, -1),
    "Native 预编译参数不匹配锁定配置");
  const jobs = Number(prepare.args.at(-1));
  assert.ok(Number.isSafeInteger(jobs) && jobs > 0, "Native 预编译 jobs 无效");
  assert.ok(prepare.args.includes("--release") && prepare.args.includes("--locked") && prepare.args.includes("--lib"),
    "Native 预编译必须使用 locked release library");
}

async function nativeLibraryState(targetDir) {
  const filename = path.join(targetDir, "release/libserver.rlib");
  const [stat, bytes] = await Promise.all([lstat(filename), readFile(filename)]);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && bytes.length > 0, "Native server library 目标库缺失或为空");
  return { filename, sha256: sha(bytes), mtimeMs: stat.mtimeMs };
}

export async function buildNativePrepare(root, jobs, deps = {}) {
  validateJobs(jobs);
  const source = deps.source ?? (() => nativeSource(root));
  const execute = deps.execute ?? executeNativeCommand;
  const readRustc = deps.rustc ?? (() => execFileSync("rustc", [`+${TOOLCHAIN}`, "--version", "--verbose"],
    { cwd: root, encoding: "utf8" }));
  const sourceSha256 = await source(root);
  const targetDir = path.join(root, PERFORMANCE_TARGET_DIR, "native");
  const receiptPath = path.join(targetDir, NATIVE_PREPARE_RECEIPT);
  await assertAbsent(path.join(targetDir, "release/server"));
  await assertAbsent(`${path.join(targetDir, "release/server")}.libos-build.json`);
  await assertAbsent(receiptPath);
  const args = nativePrepareArgs(jobs);
  const artifacts = await execute({ command: "cargo", args, cwd: root, env: { CARGO_TARGET_DIR: targetDir } });
  assert.equal(await source(root), sourceSha256, "Native 构建期间源码改变");
  const dependencies = await nativeDependencyState(artifacts, { requireFresh: false });
  const library = await nativeLibraryState(targetDir);
  const rustc = await readRustc(root);
  await writeReceipt(receiptPath, { args, toolchain: TOOLCHAIN, rustc, sourceSha256,
    targetDirectory: targetDir, targetLibrarySha256: library.sha256, targetLibraryMtimeMs: library.mtimeMs,
    dependencies });
  return { targetDirectory: targetDir, receiptPath };
}

export async function buildNative(root, jobs, deps = {}) {
  validateJobs(jobs);
  const source = deps.source ?? (() => nativeSource(root));
  const execute = deps.execute ?? executeNativeCommand;
  const readRustc = deps.rustc ?? (() => execFileSync("rustc", [`+${TOOLCHAIN}`, "--version", "--verbose"],
    { cwd: root, encoding: "utf8" }));
  const targetDir = path.join(root, PERFORMANCE_TARGET_DIR, "native");
  const prepareReceiptPath = path.join(targetDir, NATIVE_PREPARE_RECEIPT);
  let prepareReceipt;
  try { prepareReceipt = JSON.parse(await readFile(prepareReceiptPath, "utf8")); }
  catch (error) { throw new Error(`缺少 Native 预编译阶段收据：${error.message}`, { cause: error }); }
  validateNativePrepareArguments(prepareReceipt);
  assert.deepEqual(prepareReceipt.args, nativePrepareArgs(jobs), "Native 预编译阶段参数不匹配");
  assert.equal(prepareReceipt.toolchain, TOOLCHAIN, "Native 预编译阶段工具链不匹配");
  assert.equal(prepareReceipt.targetDirectory, targetDir, "Native 预编译阶段目标目录不匹配");
  assert.equal(await readRustc(root), prepareReceipt.rustc, "Native 预编译阶段 rustc 工具链漂移");
  const sourceSha256 = await source(root);
  assert.equal(sourceSha256, prepareReceipt.sourceSha256, "Native 预编译阶段不是当前源码");
  const args = nativeArgs(jobs);
  const server = path.join(targetDir, "release/server");
  const receiptPath = `${server}.libos-build.json`;
  await assertAbsent(server);
  await assertAbsent(receiptPath);
  const artifacts = await execute({ command: "cargo", args, cwd: root, env: { CARGO_TARGET_DIR: targetDir } });
  assert.equal(await source(root), sourceSha256, "Native 构建期间源码改变");
  const rustc = await readRustc(root);
  assert.equal(rustc, prepareReceipt.rustc, "Native 构建期间 rustc 工具链改变");
  const dependencies = await nativeDependencyState(artifacts);
  assert.deepEqual(dependencies, prepareReceipt.dependencies, "Native 最终阶段重编译或改写了核心依赖，不是 Fresh 构建");
  const nativeSha256 = sha(await readFile(server));
  const receipt = validateNativeBuildReceipt(root, {
    args, toolchain: TOOLCHAIN, rustc, sourceSha256, nativeSha256,
  }, sourceSha256, nativeSha256);
  await writeReceipt(receiptPath, receipt);
  return { server, receiptPath };
}

async function browserRustflags(root) {
  const { stdout } = await execFileAsync("cargo", [`+${TOOLCHAIN}`, "-Zunstable-options", "config", "get",
    "--format=json", "target.wasm32-unknown-unknown.rustflags"], { cwd: path.join(root, "apps/web-wasm") });
  const flags = JSON.parse(stdout).target["wasm32-unknown-unknown"].rustflags;
  if (flags.filter((flag) => flag.startsWith("panic=")).join() !== "panic=unwind") {
    throw new Error("unexpected product panic flags");
  }
  const compact = [];
  for (let index = 0; index < flags.length; index++) {
    if (flags[index] === "-C") {
      assert.ok(typeof flags[index + 1] === "string" && flags[index + 1].length > 0, "Browser rustflags 的 -C 缺少参数");
      compact.push(`-C${flags[++index]}`);
    } else compact.push(flags[index]);
  }
  return compact.join(" ");
}

async function prepareBrowserEnvironment(root) {
  const directory = path.join(root, BROWSER_ENVIRONMENT);
  await mkdir(path.dirname(directory), { recursive: true });
  await assertAbsent(directory);
  await mkdir(directory);
  try {
    const rustc = await execFileAsync("rustup", ["which", "--toolchain", TOOLCHAIN, "rustc"]);
    const rustcPath = rustc.stdout.trim();
    if (!path.isAbsolute(rustcPath) || rustcPath.includes("\n")) throw new Error("rustup 未返回绝对 rustc 路径");
    const sysroot = path.join(directory, "sysroot");
    await preparePalSysroot(rustcPath, sysroot);
    const wrapper = path.join(directory, "rustc-wrapper");
    await execFileAsync(rustcPath, [path.join(import.meta.dirname, "../wasm-panic/rustc-wrapper.rs"), "-o", wrapper]);
    const marker = { toolchain: TOOLCHAIN, wrapperSha256: sha(await readFile(wrapper)), rustflags: await browserRustflags(root) };
    await writeFile(path.join(directory, "environment.json"), `${JSON.stringify(marker, null, 2)}\n`, { flag: "wx" });
    return { RUSTC_WRAPPER: wrapper, WASM_PANIC_SYSROOT: sysroot };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function loadBrowserEnvironment(root, { readRustflags = browserRustflags } = {}) {
  const directory = path.join(root, BROWSER_ENVIRONMENT);
  let marker;
  try { marker = JSON.parse(await readFile(path.join(directory, "environment.json"), "utf8")); }
  catch (error) { throw new Error(`无法读取 Browser Cargo 阶段环境：${error.message}`, { cause: error }); }
  assert.equal(marker.toolchain, TOOLCHAIN, "Browser 构建环境工具链不匹配");
  assert.equal(marker.rustflags, await readRustflags(root), "Browser 构建环境 rustflags 漂移");
  const wrapper = path.join(directory, "rustc-wrapper");
  const sysroot = path.join(directory, "sysroot");
  const [wrapperStat, sysrootStat] = await Promise.all([lstat(wrapper), lstat(sysroot)]);
  assert.ok(wrapperStat.isFile() && !wrapperStat.isSymbolicLink(), "Browser rustc wrapper 无效");
  assert.ok(sysrootStat.isDirectory() && !sysrootStat.isSymbolicLink(), "Browser sysroot 无效");
  assert.equal(await realpath(wrapper), wrapper, "Browser rustc wrapper 不得经过符号链");
  assert.equal(sha(await readFile(wrapper)), marker.wrapperSha256, "Browser rustc wrapper 摘要漂移");
  return { RUSTC_WRAPPER: wrapper, WASM_PANIC_SYSROOT: sysroot };
}

function browserTargetWasm(targetDirectory) {
  return path.join(targetDirectory, "wasm32-unknown-unknown/release/web_wasm.wasm");
}

async function browserTargetState(targetDirectory) {
  const filename = browserTargetWasm(targetDirectory);
  const [stat, bytes] = await Promise.all([lstat(filename), readFile(filename)]);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && bytes.length > 0, "Browser Cargo 目标库缺失或为空");
  return { sha256: sha(bytes), mtimeMs: stat.mtimeMs };
}

export async function buildBrowserCompile(root, jobs, deps = {}) {
  validateJobs(jobs);
  const captureSource = deps.captureSource ?? captureWasmBuildSourceIdentity;
  const sourceSha = deps.sourceSha ?? wasmBuildSourceSha256;
  const execute = deps.execute ?? executeBuildCommand;
  const prepareEnvironment = deps.prepareEnvironment ?? prepareBrowserEnvironment;
  const sourceSnapshot = await captureSource(root);
  const sourceSha256 = sourceSha(sourceSnapshot);
  const targetDirectory = path.join(root, PERFORMANCE_TARGET_DIR, "browser");
  const receiptPath = path.join(targetDirectory, BROWSER_COMPILE_RECEIPT);
  await assertAbsent(receiptPath);
  const args = browserCompileArgs(jobs);
  let environment;
  try {
    environment = await prepareEnvironment(root);
    await execute({ command: "cargo", args, cwd: path.join(root, "apps/web-wasm"), env: { ...process.env,
      RUSTUP_TOOLCHAIN: TOOLCHAIN, CARGO_BUILD_JOBS: String(jobs), CARGO_TARGET_DIR: targetDirectory,
      ...environment } });
    assert.equal(sourceSha(await captureSource(root)), sourceSha256, "Browser 构建期间源码改变");
    const target = await browserTargetState(targetDirectory);
    await writeReceipt(receiptPath, { args, toolchain: TOOLCHAIN, sourceSha256, targetDirectory,
      environmentDirectory: path.join(root, BROWSER_ENVIRONMENT), targetWasmSha256: target.sha256,
      targetWasmMtimeMs: target.mtimeMs });
  } catch (error) {
    if (deps.prepareEnvironment === undefined) await rm(path.join(root, BROWSER_ENVIRONMENT), { recursive: true, force: true });
    throw error;
  }
  return { targetDirectory, receiptPath };
}

export async function buildBrowserPackage(root, jobs, deps = {}) {
  validateJobs(jobs);
  const captureSource = deps.captureSource ?? captureWasmBuildSourceIdentity;
  const sourceSha = deps.sourceSha ?? wasmBuildSourceSha256;
  const execute = deps.execute ?? executeBuildCommand;
  const loadEnvironment = deps.loadEnvironment ?? ((receivedRoot) => loadBrowserEnvironment(receivedRoot));
  const configure = deps.configure ?? ((command, run) => executeWasmPackBuild(root, command, run));
  const readMetadata = deps.metadata ?? readWasmPackageMetadata;
  const verify = deps.verify ?? verifySharedMemoryArtifact;
  const readRustc = deps.rustc ?? (() => execFileSync("rustc", [`+${TOOLCHAIN}`, "--version", "--verbose"],
    { cwd: root, encoding: "utf8" }));
  const targetDirectory = path.join(root, PERFORMANCE_TARGET_DIR, "browser");
  const compileReceiptPath = path.join(targetDirectory, BROWSER_COMPILE_RECEIPT);
  try {
    let compileReceipt;
    try { compileReceipt = JSON.parse(await readFile(compileReceiptPath, "utf8")); }
    catch (error) { throw new Error(`缺少 Browser Cargo 编译阶段收据：${error.message}`, { cause: error }); }
    assert.deepEqual(compileReceipt.args, browserCompileArgs(jobs), "Browser Cargo 阶段参数不匹配");
    assert.equal(compileReceipt.toolchain, TOOLCHAIN, "Browser Cargo 阶段工具链不匹配");
    assert.equal(compileReceipt.targetDirectory, targetDirectory, "Browser Cargo 阶段目标目录不匹配");
    assert.equal(compileReceipt.environmentDirectory, path.join(root, BROWSER_ENVIRONMENT), "Browser Cargo 阶段环境目录不匹配");
    const sourceSnapshot = await captureSource(root);
    const sourceSha256 = sourceSha(sourceSnapshot);
    assert.equal(sourceSha256, compileReceipt.sourceSha256, "Browser Cargo 阶段不是当前源码");
    const targetBefore = await browserTargetState(targetDirectory);
    assert.equal(targetBefore.sha256, compileReceipt.targetWasmSha256, "Browser Cargo 目标库摘要与阶段收据不匹配");
    assert.equal(targetBefore.mtimeMs, compileReceipt.targetWasmMtimeMs, "Browser Cargo 目标库在包装前已改变");
    const environment = await loadEnvironment(root, compileReceipt);
    const destination = path.join(root, "apps/web/wasm-pkg");
    await assertAbsent(destination);
    const outDir = path.join(root, "apps/web-wasm/wasm-pack-output/libos-perf/wasm/pkg");
    await mkdir(path.join(root, ".tmp"), { recursive: true });
    await mkdir(path.dirname(outDir), { recursive: true });
    await rm(outDir, { recursive: true, force: true });
    const args = browserArgs(root, jobs);
    const command = { command: "wasm-pack", args, cwd: root, env: { ...process.env,
      RUSTUP_TOOLCHAIN: TOOLCHAIN, CARGO_BUILD_JOBS: String(jobs), CARGO_TARGET_DIR: targetDirectory,
      ...environment } };
    await configure(command, execute);
    const metadata = await readMetadata(outDir);
    await verify(outDir);
    assert.equal(metadata.provenance.sourceSha256, sourceSha256, "Browser 制品不是当前源码构建");
    assert.equal(sourceSha(await captureSource(root)), sourceSha256, "Browser 构建期间源码改变");
    assert.deepEqual(await browserTargetState(targetDirectory), targetBefore, "Browser 包装阶段重编译或改写了 Cargo 目标库");
    const rustc = await readRustc(root);
    const receipt = validateBrowserBuildReceipt(root, {
      args, toolchain: TOOLCHAIN, rustc, sourceSha256,
      wasmSha256: metadata.provenance.wasmSha256,
      glueSha256: metadata.provenance.glueSha256,
      artifactManifestSha256: sha(exactJson({
        wasm: metadata.provenance.wasmSha256, glue: metadata.provenance.glueSha256,
      })),
    }, metadata, sourceSha256);
    await cp(outDir, destination, { recursive: true, force: false, errorOnExist: true });
    const receiptPath = path.join(destination, ".libos-build.json");
    await writeReceipt(receiptPath, receipt);
    return { packageDirectory: destination, receiptPath };
  } finally {
    if (deps.loadEnvironment === undefined) await rm(path.join(root, BROWSER_ENVIRONMENT), { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [side, rawJobs] = process.argv.slice(2);
    const builders = { "native-prepare": buildNativePrepare, native: buildNative,
      "browser-compile": buildBrowserCompile, "browser-package": buildBrowserPackage };
    assert.ok(Object.hasOwn(builders, side), "用法：libos-build-end-to-end.mjs <native-prepare|native|browser-compile|browser-package> <jobs>");
    const jobs = Number(rawJobs);
    validateJobs(jobs);
    const root = path.resolve(import.meta.dirname, "../..");
    const result = await builders[side](root, jobs);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`LibOS 性能制品构建失败：${error.message}\n`);
    process.exitCode = 1;
  }
}
