// The npm distribution is portable. Use the same upstream native release on
// Linux x64 so optimization fits the frontend build's shared 300 s deadline.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const release = "https://github.com/WebAssembly/binaryen/releases/download/version_132/binaryen-version_132-x86_64-linux.tar.gz";
const archiveDigest = "195ddc94f9bc89f45abdabb0b9eea86023d727ba90eac8b35b80f2544fc30572";
const executableDigest = "1014958e6f20d412f1542320b43970214b0fb1ed780595e8f7c0d8761ed53725";

async function verify(file, expected) {
  if (createHash("sha256").update(await readFile(file)).digest("hex") !== expected) {
    throw new Error(`Binaryen 132 integrity check failed for ${file}`);
  }
}

export async function wasmOptBin(root) {
  if (process.platform !== "linux" || process.arch !== "x64") {
    const bin = path.join(root, "node_modules", ".bin");
    await access(path.join(bin, process.platform === "win32" ? "wasm-opt.cmd" : "wasm-opt"));
    return bin;
  }
  const bin = path.join(root, "target", "binaryen-132-linux-x64");
  const executable = path.join(bin, "wasm-opt");
  try {
    await verify(executable, executableDigest);
    return bin;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(bin, { recursive: true });
  const work = await mkdtemp(path.join(bin, ".install-"));
  try {
    const archive = path.join(work, "binaryen.tar.gz");
    await run("curl", ["--fail", "--silent", "--show-error", "--location", "--max-time", "90", "--output", archive, release]);
    await verify(archive, archiveDigest);
    await run("tar", ["-xzf", archive, "-C", work, "--strip-components=2", "binaryen-version_132/bin/wasm-opt"]);
    const candidate = path.join(work, "wasm-opt");
    await verify(candidate, executableDigest);
    await rename(candidate, executable);
    return bin;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
