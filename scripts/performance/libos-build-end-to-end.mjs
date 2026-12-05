#!/usr/bin/env node
// 构建端到端对照所需的两个真实制品；判定与采样由独立入口负责。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { executeBuildCommand } from "../build-targets.mjs";
import { verifySharedMemoryArtifact } from "../check-web-release-wasm.mjs";
import { withFrontendWasmSysroot } from "../frontend-wasm-sysroot.mjs";
import { executeWasmPackBuild } from "../wasm-pack-build.mjs";
import {
  captureWasmBuildSourceIdentity, readWasmPackageMetadata, wasmBuildSourceSha256,
} from "../wasm-package-capability.mjs";
import { TARGET_FEATURES, TOOLCHAIN } from "./libos-end-to-end-contract.mjs";
import { exactJson, identity, sha } from "./libos-collect-performance.mjs";

export { TARGET_FEATURES, TOOLCHAIN };
export const NATIVE_FEATURE = "host-parity";
export const PERFORMANCE_TARGET_DIR = ".tmp/libos-perf-target";
const NATIVE_SOURCES = ["Cargo.toml", "Cargo.lock", ".cargo", "rust-toolchain.toml", "apps/server", "packages"];

export async function nativeSource(root) {
  return (await identity(root, NATIVE_SOURCES)).sourceTreeSha256;
}

export function nativeArgs(jobs) {
  return [`+${TOOLCHAIN}`, "build", "--locked", "--release", "-p", "server", "--bin", "server",
    "--features", NATIVE_FEATURE, "--jobs", String(jobs)];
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

export async function buildNative(root, jobs, deps = {}) {
  validateJobs(jobs);
  const source = deps.source ?? (() => nativeSource(root));
  const execute = deps.execute ?? executeBuildCommand;
  const readRustc = deps.rustc ?? (() => execFileSync("rustc", [`+${TOOLCHAIN}`, "--version", "--verbose"],
    { cwd: root, encoding: "utf8" }));
  const sourceSha256 = await source(root);
  const targetDir = path.join(root, PERFORMANCE_TARGET_DIR, "native");
  const args = nativeArgs(jobs);
  const server = path.join(targetDir, "release/server");
  const receiptPath = `${server}.libos-build.json`;
  await assertAbsent(server);
  await assertAbsent(receiptPath);
  await execute({ command: "cargo", args, cwd: root,
    env: { CARGO_TARGET_DIR: targetDir } });
  assert.equal(await source(root), sourceSha256, "Native 构建期间源码改变");
  const rustc = await readRustc(root);
  const nativeSha256 = sha(await readFile(server));
  const receipt = validateNativeBuildReceipt(root, {
    args, toolchain: TOOLCHAIN, rustc, sourceSha256, nativeSha256,
  }, sourceSha256, nativeSha256);
  await writeReceipt(receiptPath, receipt);
  return { server, receiptPath };
}

export async function buildBrowser(root, jobs, deps = {}) {
  validateJobs(jobs);
  const captureSource = deps.captureSource ?? captureWasmBuildSourceIdentity;
  const sourceSha = deps.sourceSha ?? wasmBuildSourceSha256;
  const execute = deps.execute ?? executeBuildCommand;
  const configure = deps.configure ?? ((command, run) => withFrontendWasmSysroot(command,
    (configured) => executeWasmPackBuild(root, configured, run), { tempRoot: path.join(root, ".tmp") }));
  const readMetadata = deps.metadata ?? readWasmPackageMetadata;
  const verify = deps.verify ?? verifySharedMemoryArtifact;
  const readRustc = deps.rustc ?? (() => execFileSync("rustc", [`+${TOOLCHAIN}`, "--version", "--verbose"],
    { cwd: root, encoding: "utf8" }));
  const sourceSnapshot = await captureSource(root);
  const sourceSha256 = sourceSha(sourceSnapshot);
  const destination = path.join(root, "apps/web/wasm-pkg");
  await assertAbsent(destination);
  const outDir = path.join(root, "apps/web-wasm/wasm-pack-output/libos-perf/wasm/pkg");
  await mkdir(path.join(root, ".tmp"), { recursive: true });
  await mkdir(path.dirname(outDir), { recursive: true });
  await rm(outDir, { recursive: true, force: true });
  const args = browserArgs(root, jobs);
  const command = {
    command: "wasm-pack", args, cwd: root,
    env: { ...process.env, RUSTUP_TOOLCHAIN: TOOLCHAIN, CARGO_BUILD_JOBS: String(jobs),
      CARGO_TARGET_DIR: path.join(root, PERFORMANCE_TARGET_DIR, "browser") },
  };
  await configure(command, execute);
  const metadata = await readMetadata(outDir);
  await verify(outDir);
  assert.equal(metadata.provenance.sourceSha256, sourceSha256, "Browser 制品不是当前源码构建");
  assert.equal(sourceSha(await captureSource(root)), sourceSha256, "Browser 构建期间源码改变");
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
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [side, rawJobs] = process.argv.slice(2);
    assert.ok(["native", "browser"].includes(side), "用法：libos-build-end-to-end.mjs <native|browser> <jobs>");
    const jobs = Number(rawJobs);
    validateJobs(jobs);
    const root = path.resolve(import.meta.dirname, "../..");
    const result = await (side === "native" ? buildNative : buildBrowser)(root, jobs);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`LibOS 性能制品构建失败：${error.message}\n`);
    process.exitCode = 1;
  }
}
