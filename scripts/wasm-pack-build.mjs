import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, realpath, stat, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { captureWasmBuildSourceIdentity, invalidateWasmPackageMetadata, isDefaultFeaturesRelease, produceWasmPackageMetadata, wasmBuildSourceSha256 } from "./wasm-package-capability.mjs";
import { resolveWasmBindgenExecutable } from "./frontend-build-identity.mjs";

export const LOCKED_WASM_BINDGEN = "0.2.122";

async function licenseSnapshot(filename) {
  try {
    const metadata = await stat(filename);
    if (!metadata.isFile() || metadata.size === 0) throw new Error("expected a non-empty regular file");
    const content = await readFile(filename);
    if (content.length === 0) throw new Error("file became empty while reading");
    return { metadata, hash: createHash("sha256").update(content).digest("hex"), real: await realpath(filename) };
  } catch (error) {
    throw new Error(`LICENSE integrity check failed at ${filename}: ${error.message}; inspect the source and build output before retrying.`, { cause: error });
  }
}

async function assertLicenseTarget(source, target) {
  let metadata;
  try { metadata = await lstat(target); } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (metadata.isSymbolicLink()) throw new Error(`LICENSE output alias/symlink rejected: ${target}; use an isolated regular file.`);
  if (!metadata.isFile() || metadata.nlink !== 1) throw new Error(`LICENSE output alias/shared or non-regular file rejected: ${target}; use an isolated regular file.`);
  if (source.real === await realpath(target) || (source.metadata.dev === metadata.dev && source.metadata.ino === metadata.ino)) {
    throw new Error(`LICENSE source/output alias rejected: ${target}; choose an isolated wasm-pack --out-dir.`);
  }
}

async function assertUnchanged(filename, before) {
  const after = await licenseSnapshot(filename);
  if (after.hash !== before.hash) throw new Error(`LICENSE source changed during wasm-pack build: ${filename}; inspect the build before retrying.`);
  return after;
}

function wasmPackNoInstallArgs(args) {
  const normalized = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--") {
      normalized.push(...args.slice(index));
      break;
    }
    if (argument === "--mode") {
      if (args[index + 1] !== "no-install") throw new Error("wasm-pack --mode must be no-install; other modes can trigger wasm-bindgen installation and are rejected.");
      index += 1;
      continue;
    }
    if (argument.startsWith("--mode=")) {
      if (argument !== "--mode=no-install") throw new Error("wasm-pack --mode must be no-install; other modes can trigger wasm-bindgen installation and are rejected.");
      continue;
    }
    normalized.push(argument);
  }
  normalized.splice(1, 0, "--mode", "no-install");
  return normalized;
}

function assertWasmBindgenIdentity(identity) {
  if (identity === null || typeof identity !== "object" || identity.name !== "wasm-bindgen" || identity.version !== `wasm-bindgen ${LOCKED_WASM_BINDGEN}` ||
      typeof identity.executable !== "string" || !path.isAbsolute(identity.executable) || typeof identity.executableSha256 !== "string" || !/^[a-f0-9]{64}$/.test(identity.executableSha256)) {
    throw new Error(`wasm-pack requires a resolved wasm-bindgen ${LOCKED_WASM_BINDGEN} identity with an absolute executable and SHA-256.`);
  }
}

export async function executeWasmPackBuild(root, command, commandRunner, resolveWasmBindgen = resolveWasmBindgenExecutable) {
  const buildArgs = wasmPackNoInstallArgs(command.args);
  const crate = path.join(root, "apps/web-wasm");
  const outIndex = buildArgs.indexOf("--out-dir");
  if (command.command !== "wasm-pack" || command.cwd !== root || buildArgs[0] !== "build" || buildArgs[1] !== "--mode" || buildArgs[2] !== "no-install" || buildArgs[3] !== "apps/web-wasm" || outIndex < 0 || buildArgs.lastIndexOf("--out-dir") !== outIndex || typeof buildArgs[outIndex + 1] !== "string" || buildArgs[outIndex + 1].length === 0) {
    throw new Error("LICENSE gate requires the workspace wasm-pack build with one explicit --out-dir.");
  }
  const manifest = await readFile(path.join(crate, "Cargo.toml"), "utf8");
  if (!/^license-file\s*=\s*"\.\.\/\.\.\/LICENSE"\s*$/m.test(manifest)) throw new Error(`LICENSE gate requires apps/web-wasm/Cargo.toml license-file = "../../LICENSE"; update the gate for a changed manifest.`);
  // wasm-pack 按 Cargo.lock 选择 CLI，并在缺少对应版本时安装。
  const lock = await readFile(path.join(root, "Cargo.lock"), "utf8");
  const versions = [...lock.matchAll(/^name = "wasm-bindgen"\r?\nversion = "([^"]+)"/gm)];
  if (versions.length !== 1 || versions[0][1] !== LOCKED_WASM_BINDGEN ||
      !manifest.split(/\r?\n/).includes(`wasm-bindgen = "=${LOCKED_WASM_BINDGEN}"`)) {
    throw new Error(`wasm-pack requires the exact wasm-bindgen CLI and crate version ${LOCKED_WASM_BINDGEN}`);
  }
  const environment = { ...process.env, ...command.env };
  const wasmBindgen = await resolveWasmBindgen(environment);
  assertWasmBindgenIdentity(wasmBindgen);
  // wasm-pack 0.13.1 先将 out-dir 与 crate 拼接并 clean，再原样拼接 license-file。
  // 这里显式使用 resolve：Node path.join 对绝对参数的行为与 Rust Path::join 不同。
  const outDir = path.resolve(crate, buildArgs[outIndex + 1]);
  const sourceFile = path.join(root, "LICENSE");
  // 先解析真实 outDir，再处理 ../..，避免目录符号链改变文件系统实际目标。
  const wasmPackLicense = async () => path.resolve(await realpath(outDir), "../../LICENSE");
  const packageLicense = path.join(outDir, "LICENSE");
  const releaseDefaultFeatures = isDefaultFeaturesRelease(command);
  const producesCapability = releaseDefaultFeatures && command.env?.RUSTUP_TOOLCHAIN === "nightly-2026-09-05";
  const verificationBuild = command.args.some((arg, index) => (arg === "--features" && command.args[index + 1]?.split(/[ ,]+/).includes("verification-harness")) || (arg.startsWith("--features=") && arg.slice(11).split(/[ ,]+/).includes("verification-harness")));
  const receiptPath = path.join(outDir, "wasm-verification-receipt.json");
  const sourceSnapshot = (producesCapability || verificationBuild) ? await captureWasmBuildSourceIdentity(root) : undefined;
  const before = await licenseSnapshot(sourceFile);
  await mkdir(outDir, { recursive: true });
  await assertLicenseTarget(before, await wasmPackLicense());
  await assertLicenseTarget(before, packageLicense);
  await invalidateWasmPackageMetadata(outDir);
  try {
    const stale = await lstat(receiptPath);
    if (!stale.isFile() || stale.isSymbolicLink() || stale.nlink !== 1) throw new Error("验证receipt不能为别名文件");
    await rm(receiptPath);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  if (releaseDefaultFeatures && !producesCapability) throw new Error("WASM package metadata requires the actual release command to pin RUSTUP_TOOLCHAIN=nightly-2026-09-05.");
  const bindgenDirectory = path.dirname(wasmBindgen.executable);
  command.args.splice(0, command.args.length, ...buildArgs);
  command.env = { ...command.env, PATH: environment.PATH === undefined ? bindgenDirectory : `${bindgenDirectory}${path.delimiter}${environment.PATH}`, WASM_BINDGEN: wasmBindgen.executable };
  let buildError;
  try { await commandRunner(command); } catch (error) { buildError = error; }
  let currentSource;
  try { currentSource = await assertUnchanged(sourceFile, before); } catch (error) {
    if (buildError !== undefined) throw new AggregateError([buildError, error], `${buildError.message}; ${error.message}`);
    throw error;
  }
  if (buildError !== undefined) throw buildError;
  await assertLicenseTarget(currentSource, await wasmPackLicense());
  await assertLicenseTarget(currentSource, packageLicense);
  // license-file 含 ../.. 时 wasm-pack 不会生成 pkg/LICENSE，须显式补齐实际分发文件。
  await copyFile(sourceFile, packageLicense);
  const packaged = await licenseSnapshot(packageLicense);
  if (packaged.hash !== before.hash) throw new Error(`LICENSE package content mismatch at ${packageLicense}; no artifact may be published.`);
  await assertUnchanged(sourceFile, before);
  if (producesCapability) await produceWasmPackageMetadata({ root, outDir, command, sourceSnapshot });
  if (verificationBuild) {
    const after = await captureWasmBuildSourceIdentity(root);
    if (JSON.stringify(after) !== JSON.stringify(sourceSnapshot)) throw new Error("验证构建期间源码改变");
    const digest = bytes => createHash("sha256").update(bytes).digest("hex");
    const [wasm, glue] = await Promise.all([readFile(path.join(outDir, "web_wasm_bg.wasm")), readFile(path.join(outDir, "web_wasm.js"))]);
    if (!wasm.length || !glue.length) throw new Error("验证构建缺少实际产物");
    await writeFile(receiptPath, JSON.stringify({ kind: "wasm-verification-build", sourceSha256: wasmBuildSourceSha256(sourceSnapshot), wasmSha256: digest(wasm), glueSha256: digest(glue), args: command.args, toolchain: command.env?.RUSTUP_TOOLCHAIN ?? null }, null, 2) + "\n", { flag: "wx" });
  }
}
