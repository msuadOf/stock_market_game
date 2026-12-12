import assert from "node:assert/strict";

import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { it } from "node:test";

import path from "node:path";

import { buildFullRegressionArtifacts, executeFullRegression } from "./run-full-regression.mjs";
import { resolveWorkspaceRoot } from "./workspace-paths.mjs";
import { runBoundedCommand } from "./run-with-deadline.mjs";

import { CARGO_BUILD_JOBS_ENV, createInventoryFixture, testRegressionEnv } from "./full-regression-test-support.mjs";

it("fake build/execute 的 Cargo jobs 与所有预算日志一致且保留执行并发", { timeout: 10000 }, async () => {
  const logs = [];
  const baseEnv = { ...process.env, [CARGO_BUILD_JOBS_ENV]: "8" };
  const fixture = await createInventoryFixture({ buildOptions: {
    cpuCount: 128, baseEnv,
    progressIntervalMs: 5,
    log: (line) => logs.push(JSON.parse(line)),
    run: async (options, stdout) => {
      assert.equal(options.command, "cargo");
      assert.equal(options.env.CARGO_BUILD_JOBS, "8");
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { stdout, stderr: "" };
    },
  } });
  try {
    const start = logs.find((entry) => entry.phase === "build-start");
    assert.equal(start.cargo_build_jobs, 8);
    assert.equal(start.available_cpu_count, 128);
    const budgetLogs = logs.filter((entry) => Object.hasOwn(entry, "cpu_jobs"));
    assert.ok(budgetLogs.some((entry) => entry.stage === "cargo_test_build"));
    assert.ok(budgetLogs.some((entry) => entry.status === "running"));
    assert.ok(budgetLogs.every((entry) => entry.cpu_jobs === 8));
    const inventory = JSON.parse(await readFile(fixture.inventoryPath, "utf8"));
    assert.equal(inventory.build.available_cpu_count, 128);
    let scriptsObserved = false;
    const result = await executeFullRegression({
      cpuCount: 128, baseEnv, inventoryPath: fixture.inventoryPath,
      runScripts: async ({ env, cpuCount }) => {
        assert.equal(env[CARGO_BUILD_JOBS_ENV], "8");
        assert.equal(cpuCount, 32);
        scriptsObserved = true;
        return { file_count: 1 };
      },
      run: async ({ command, args, env }) => {
          const isDoctest = command === "cargo" && args.includes("--doc");
        assert.equal(env[CARGO_BUILD_JOBS_ENV], "8");
        if (command === "cargo") {
          if (isDoctest) {
            assert.equal(env.CARGO_BUILD_JOBS, "1");
            assert.equal(args.at(-1), "--test-threads=1");
          } else {
            assert.equal(env.CARGO_BUILD_JOBS, "8");
            assert.equal(args.at(-1), "--test-threads=95");
          }
        }
        return { stdout: args.includes("--list")
          ? (args.includes("--exact")
            ? "lifecycle::year_boundary_keeps_company_operations_and_disclosure_state_authoritative: test\n"
            : (args.includes("--ignored") ? "" : Array.from({ length: 80 }, (_, index) => `ordinary::case${index}: test\n`).join("")))
          : "" };
      },
    });
    const binaries = result.steps.find((step) => step.label === "Rust prebuilt test binaries");
    assert.equal(binaries.available_cpu_count, 96);
    assert.equal(binaries.max_concurrent_cases, 32);
    assert.equal(binaries.test_threads, 1);
    assert.equal(scriptsObserved, true);
  } finally { await fixture.cleanup(); }
});

it("reports Cargo build progress before a real timed-out child is killed", async () => {
  const workspaceRoot = await resolveWorkspaceRoot(process.cwd());
  const inventoryPath = path.join(workspaceRoot, ".tmp", "full-regression", `timeout-inventory-${process.pid}-${Date.now()}.json`);
  const logs = [];
  const diagnostics = [];
  const message = JSON.stringify({ reason: "compiler-artifact", package_id: "slow-package 0.1.0", target: { name: "slow_test" } });
  try {
    await assert.rejects(buildFullRegressionArtifacts({
      cwd: process.cwd(), inventoryPath,
      cpuCount: 4, baseEnv: testRegressionEnv(),
      log: (line) => logs.push(JSON.parse(line)),
      writeDiagnostic: (chunk) => diagnostics.push(chunk.toString()),
      progressIntervalMs: 100,
      run: (options) => runBoundedCommand({
        ...options,
        command: process.execPath,
        args: ["-e", `process.stdout.write(${JSON.stringify(`${message}\n`)}); process.stderr.write('Compiling slow-package\\n'); setInterval(() => {}, 1000)`],
        timeoutMs: 650,
        cleanupReserveMs: 100,
      }),
    }), /total 650ms deadline.*process tree/i);
    assert.ok(logs.some((entry) => entry.phase === "build" && entry.status === "started" && entry.cpu_jobs === 4));
    assert.ok(logs.some((entry) => entry.phase === "build" && entry.status === "running" && entry.last_completed_target === "slow-package 0.1.0 slow_test" && entry.elapsed_ms >= 100));
    assert.ok(logs.some((entry) => entry.phase === "build" && entry.status === "failed" && entry.last_completed_target === "slow-package 0.1.0 slow_test"));
    assert.match(diagnostics.join(""), /Compiling slow-package/);
    await assert.rejects(readFile(inventoryPath), /ENOENT/);
  } finally {
    await rm(inventoryPath, { force: true });
  }
});

it("reports bounded rendered Cargo errors from a real failing child", async () => {
  const workspaceRoot = await resolveWorkspaceRoot(process.cwd());
  const inventoryPath = path.join(workspaceRoot, ".tmp", "full-regression", `failure-inventory-${process.pid}-${Date.now()}.json`);
  const logs = [];
  const message = JSON.stringify({ reason: "compiler-message", package_id: "broken-package 0.1.0", message: { level: "error", rendered: "error[E0001]: deliberate fixture failure" } });
  try {
    await assert.rejects(buildFullRegressionArtifacts({
      cwd: process.cwd(), inventoryPath,
      baseEnv: testRegressionEnv(),
      log: (line) => logs.push(JSON.parse(line)),
      writeDiagnostic: () => undefined,
      run: (options) => runBoundedCommand({
        ...options,
        command: process.execPath,
        args: ["-e", `process.stdout.write(${JSON.stringify(message)}); process.exit(2)`],
      }),
    }), /exited with 2/i);
    assert.ok(logs.some((entry) => entry.status === "compiler_error" && entry.package === "broken-package 0.1.0" && /deliberate fixture failure/.test(entry.diagnostic)));
    assert.ok(logs.some((entry) => entry.status === "failed" && entry.compiler_errors === 1));
    await assert.rejects(readFile(inventoryPath), /ENOENT/);
  } finally {
    await rm(inventoryPath, { force: true });
  }
});

it("keeps the timeout reason when Cargo leaves an incomplete JSON line", async () => {
  const workspaceRoot = await resolveWorkspaceRoot(process.cwd());
  const inventoryPath = path.join(workspaceRoot, ".tmp", "full-regression", `partial-inventory-${process.pid}-${Date.now()}.json`);
  const logs = [];
  try {
    await assert.rejects(buildFullRegressionArtifacts({
      cwd: process.cwd(), inventoryPath,
      baseEnv: testRegressionEnv(),
      log: (line) => logs.push(JSON.parse(line)),
      writeDiagnostic: () => undefined,
      run: (options) => runBoundedCommand({
        ...options,
        command: process.execPath,
        args: ["-e", `process.stdout.write(${JSON.stringify('{"reason":')}); setInterval(() => {}, 1000)`],
        timeoutMs: 500,
        cleanupReserveMs: 100,
      }),
    }), (error) => /total 500ms deadline/i.test(error.message) && /malformed JSON/i.test(error.message));
    assert.ok(logs.some((entry) => entry.status === "failed" && /total 500ms deadline/i.test(entry.error) && /malformed JSON/i.test(entry.error)));
    await assert.rejects(readFile(inventoryPath), /ENOENT/);
  } finally {
    await rm(inventoryPath, { force: true });
  }
});

it("构建清单只记录执行所需的标签和相对路径，不扫描内容", async () => {
  const fixture = await createInventoryFixture();
  try {
    const inventory = JSON.parse(await readFile(fixture.inventoryPath, "utf8"));
    assert.equal(inventory.schema, "full-regression-artifact-inventory");
    assert.equal(inventory.schema_version, 1);
    assert.equal("source_fingerprint" in inventory, false);
    assert.equal("identity_digest" in inventory, false);
    assert.equal(inventory.artifacts.length, 1);
    assert.match(inventory.artifacts[0].executable_relative_path, /^\.tmp\/build-cache\/full-regression\//);
    assert.deepEqual(Object.keys(inventory.artifacts[0]).sort(), ["executable_relative_path", "label"]);
    const temporaryFiles = (await readdir(path.dirname(fixture.inventoryPath)))
      .filter((entry) => entry.startsWith(`${path.basename(fixture.inventoryPath)}.`) && entry.endsWith(".tmp"));
    assert.deepEqual(temporaryFiles, []);
  } finally {
    await fixture.cleanup();
  }
});

it("accepts a reordered inventory with extras and duplicate artifacts during execution", async () => {
  const fixture = await createInventoryFixture();
  try {
    const decoded = JSON.parse(await readFile(fixture.inventoryPath, "utf8"));
    const reordered = { extra: "保留", ...decoded, artifacts: [...decoded.artifacts, ...decoded.artifacts] };
    await writeFile(fixture.inventoryPath, JSON.stringify(reordered));
    let ordinaryExecutions = 0;
    await assert.rejects(executeFullRegression({
      cpuCount: 1, baseEnv: testRegressionEnv(),
      inventoryPath: fixture.inventoryPath,
      run: async ({ command, args }) => {
        if (command === process.execPath) return;
        assert.equal(command, fixture.artifact);
        if (args.includes("--list")) return { stdout: args.includes("--ignored") ? "" : "ordinary: test\n" };
        ordinaryExecutions += 1;
      },
    }), /required long validation target.*resolved to 2 prebuilt binaries/i);
    assert.equal(ordinaryExecutions, 2, "重复 artifacts 必须保留现有执行语义");
  } finally {
    await fixture.cleanup();
  }
});

it("preserves deeply nested JSON extras accepted by the inventory wire format", async () => {
  const fixture = await createInventoryFixture();
  try {
    const decoded = JSON.parse(await readFile(fixture.inventoryPath, "utf8"));
    let extra = { note: "保留深层扩展", empty: null };
    for (let depth = 0; depth < 2000; depth += 1) extra = { nested: extra, empty: null };
    const originalJson = JSON.stringify({ ...decoded, extra });
    await writeFile(fixture.inventoryPath, originalJson);
    let calls = 0;
    const webBatches = [];
    await executeFullRegression({
      baseEnv: testRegressionEnv(),
      runScripts: async () => ({ file_count: 0 }),
      runWeb: async ({ batchIndex }) => { webBatches.push(batchIndex); },
      inventoryPath: fixture.inventoryPath,
      run: async ({ args }) => {
        calls += 1;
        return { stdout: args.includes("--list")
          ? (args.includes("--exact") ? "lifecycle::year_boundary_keeps_company_operations_and_disclosure_state_authoritative: test\n" : (args.includes("--ignored") ? "" : "ordinary: test\n"))
          : "" };
      },
    });
    assert.equal(calls, 7);
    assert.deepEqual(webBatches, [12, ...Array.from({ length: 12 }, (_, index) => index)]);
  } finally {
    await fixture.cleanup();
  }
});

it("清单格式或路径错误时不启动测试", async () => {
  const fixture = await createInventoryFixture();
  let runs = 0;
  try {
    const original = JSON.parse(await readFile(fixture.inventoryPath, "utf8"));
    const mutations = [
      ["missing schema", (record) => { delete record.schema; }, /malformed or bound/i],
      ["legacy schema", (record) => { record.schema = "full-regression-artifact-inventory-v1"; }, /malformed or bound/i],
      ["missing schema version", (record) => { delete record.schema_version; }, /malformed or bound/i],
      ["string schema version", (record) => { record.schema_version = "1"; }, /malformed or bound/i],
      ["unknown schema version", (record) => { record.schema_version = 2; }, /malformed or bound/i],
      ["changed source", (record) => { record.source_root += "-other"; }, /malformed or bound/i],
      ["changed workspace", (record) => { record.workspace_root += "-other"; }, /malformed or bound/i],
      ["changed target", (record) => { record.cargo_target_dir += "-other"; }, /malformed or bound/i],
      ["changed temp", (record) => { record.process_tmp_dir += "-other"; }, /malformed or bound/i],
      ["missing artifacts", (record) => { delete record.artifacts; }, /malformed or bound/i],
      ["empty artifacts", (record) => { record.artifacts = []; }, /malformed or bound/i],
      ["missing artifact label", (record) => { delete record.artifacts[0].label; }, /invalid artifact entry/i],
      ["absolute artifact path", (record) => { record.artifacts[0].executable_relative_path = fixture.artifact; }, /invalid artifact entry/i],
      ["escaped artifact path", (record) => { record.artifacts[0].executable_relative_path = "../escaped"; }, /escaped the Cargo target/i],
    ];
    for (const [label, mutate, errorPattern] of mutations) {
      const record = structuredClone(original);
      mutate(record);
      await writeFile(fixture.inventoryPath, JSON.stringify(record));
      await assert.rejects(executeFullRegression({
        baseEnv: testRegressionEnv(),
        inventoryPath: fixture.inventoryPath,
        run: async () => { runs += 1; },
      }), errorPattern, label);
      assert.equal(runs, 0, label);
    }
  } finally {
    await fixture.cleanup();
  }
});
