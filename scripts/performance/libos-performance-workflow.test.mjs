import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { remainingBudget } from "./libos-remaining-budget.mjs";

const workflow = readFileSync(new URL("../../.github/workflows/libos-performance.yml", import.meta.url), "utf8");
const steps = workflow.split(/^      - name: /m).slice(1);
const runCommands = steps.map((step) => step.match(/^        run: (.+)$/m)?.[1]).filter(Boolean);

function blockRun(step) {
  const match = step.match(/^        run: \|\n((?:^          .*\n?)*)/m);
  assert.ok(match, "步骤必须包含可执行的 block run");
  return match[1].replaceAll(/^          /gm, "");
}

test("剩余预算封顶 300000ms，截止时间耗尽则显式失败", () => {
  const deadline = 1_000_000;
  assert.equal(remainingBudget(deadline, deadline * 1000 - 300_000), 300_000);
  assert.equal(remainingBudget(deadline, deadline * 1000 - 1234), 1234);
  assert.throws(() => remainingBudget(deadline, deadline * 1000), /耗尽/);
  assert.throws(() => remainingBudget(0, 0), /正整数/);
});

test("性能 workflow 仅手动触发并使用 GitHub-hosted Ubuntu runner", () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /workflow_call:|pull_request_target:|schedule:/);
  assert.match(workflow, /^    runs-on: ubuntu-24\.04$/m);
  assert.doesNotMatch(workflow, /self-hosted|libos-performance\]/);
  assert.match(workflow, /concurrency:\n  group: libos-performance\n  cancel-in-progress: false/);
  assert.doesNotMatch(workflow, /secrets\./);
});

test("整批只建立一个共享截止时间，所有长命令使用剩余预算", () => {
  assert.equal((workflow.match(/date \+%s\) \+ 1740/g) ?? []).length, 1);
  assert.match(workflow, /LIBOS_PERF_DEADLINE/);
  const longSteps = steps.filter((step) => !step.includes("node --test") &&
    /libos-build-end-to-end|libos-collect-end-to-end|libos-boundary-cost|cargo (?:build|rustc)|playwright install|pnpm install/.test(step));
  assert.ok(longSteps.length >= 7);
  for (const step of longSteps) {
    assert.match(step, /libos-remaining-budget\.mjs "\$LIBOS_PERF_DEADLINE"/);
    assert.match(step, /run-long-validation\.mjs "\$remaining" --/);
  }
  assert.doesNotMatch(workflow, /run-long-validation\.mjs 300000 --/);
});

test("锁定 wasm-bindgen 解压时移除压缩包顶层目录，并校验版本与 SHA256", () => {
  const install = steps.find((step) => step.includes("Install locked wasm-bindgen"));
  assert.ok(install, "必须存在锁定 wasm-bindgen 安装步骤");
  const body = blockRun(install);
  assert.match(body, /https:\/\/github\.com\/wasm-bindgen\/wasm-bindgen\/releases\/download\/0\.2\.122\/wasm-bindgen-0\.2\.122-x86_64-unknown-linux-musl\.tar\.gz/);
  assert.match(body, /run-long-validation\.mjs "\$remaining" -- tar -xzf "\$archive" -C "\$install_dir" --strip-components=1\n/);
  assert.match(body, /test "\$\("\$install_dir\/wasm-bindgen" --version\)" = "wasm-bindgen 0\.2\.122"/);
  assert.match(body, /test "\$\(sha256sum "\$install_dir\/wasm-bindgen" \| cut -d ' ' -f 1\)" = "970c6a0acf10bcdab0fadaae5bac27bbd5f424fd03dab61f5cc59de754115ce8"/);
});

test("Browser 构建拆成独立受监督的 Cargo 与 wasm-pack 阶段", () => {
  const compile = steps.find((step) => step.includes("Build Browser Cargo target library"));
  const pack = steps.find((step) => step.includes("Build Browser product WASM"));
  assert.ok(compile && pack, "Browser 必须拆成 Cargo 与 wasm-pack 两个步骤");
  assert.ok(steps.indexOf(compile) < steps.indexOf(pack));
  for (const step of [compile, pack]) {
    assert.match(step, /libos-remaining-budget\.mjs "\$LIBOS_PERF_DEADLINE"/);
    assert.match(step, /run-long-validation\.mjs "\$remaining" --/);
    assert.doesNotMatch(step, /run-long-validation\.mjs 300000 --/);
  }
  assert.match(blockRun(compile), /libos-build-end-to-end\.mjs browser-compile "\$CARGO_BUILD_JOBS"/);
  assert.match(blockRun(pack), /libos-build-end-to-end\.mjs browser-package "\$CARGO_BUILD_JOBS"/);
  assert.doesNotMatch(workflow, /libos-build-end-to-end\.mjs browser /);
});

test("采集与判定串行，批准预算在采样前复制到外部且失败也上传原始收据", () => {
  const freeze = workflow.indexOf("Freeze approved end-to-end budget");
  const collect = workflow.indexOf("libos-collect-end-to-end.mjs");
  const summarize = workflow.indexOf("libos-summarize-end-to-end.mjs");
  const judge = workflow.indexOf("libos-end-to-end-performance.mjs");
  assert.ok(freeze >= 0 && freeze < collect && summarize > collect && judge > summarize);
  assert.match(workflow, /APPROVED_BUDGET_SHA256: "b05370350a96426f06d747e505b8ba79d367ac765b3d240b3a64f1e5141d842e"/);
  assert.match(workflow, /source_budget="scripts\/performance\/libos-end-to-end-budget-v2\.json"/);
  assert.match(workflow, /cp -- scripts\/performance\/libos-end-to-end-budget-v2\.json "\$RUNNER_TEMP\/libos-performance\/budget\.json"/);
  assert.match(workflow, /sha256sum .*budget\.json.* > .*budget\.sha256/);
  assert.ok(workflow.slice(judge).includes('"$RUNNER_TEMP/libos-performance/budget.json"'));
  assert.doesNotMatch(workflow.slice(judge), /scripts\/performance\/libos-end-to-end-budget-v2\.json/);
  assert.match(workflow, /if: always\(\)[\s\S]*uses: actions\/upload-artifact@v4/);
  assert.ok(workflow.includes("${{ runner.temp }}/libos-performance"), "artifact 必须上传完整收据目录");
  for (const filename of ["budget.json", "budget.sha256", "summary.json", "comparison.json"]) {
    assert.ok(workflow.includes(filename), `artifact 必须包含 ${filename}`);
  }
});

test("Native 与 Browser boundary 采集显式接入各自正式预算", () => {
  const native = steps.find((step) => step.includes("Collect Native boundary costs"));
  const browser = steps.find((step) => step.includes("Collect Browser boundary costs"));
  assert.ok(native && browser, "必须存在 Native 与 Browser boundary 采集步骤");
  assert.match(blockRun(native), /libos-boundary-cost\.mjs native .* "\$GITHUB_WORKSPACE\/scripts\/performance\/libos-boundary-budget-v1-native\.json"(?: 2>&1 \| tee .*)?$/m);
  assert.match(blockRun(browser), /libos-boundary-cost\.mjs browser .* "\$GITHUB_WORKSPACE\/scripts\/performance\/libos-boundary-budget-v1-browser\.json"(?: 2>&1 \| tee .*)?$/m);
});

test("构建使用锁定工具链、4 个构建 job，并在首次 taskset 前动态记录 CPU 合同", () => {
  assert.match(workflow, /node-version: 24\.18\.0/);
  assert.match(workflow, /toolchain: nightly-2026-09-05/);
  assert.match(workflow, /CARGO_BUILD_JOBS: "4"/);
  assert.doesNotMatch(workflow, /CPU_SET: "0-15"/);
  assert.ok(workflow.includes("RUNNER_NAME"));
  const recordIndex = workflow.indexOf("Record runner and CPU contract");
  const firstTaskset = workflow.indexOf("taskset -c");
  assert.ok(recordIndex >= 0 && firstTaskset > recordIndex, "CPU 合同记录必须早于首个 taskset 构建");
  const recordStep = steps.find((step) => step.includes("Record runner and CPU contract"));
  assert.ok(recordStep);
  const body = blockRun(recordStep);
  assert.match(body, /\/proc\/self\/status/);
  assert.match(body, /Cpus_allowed_list/);
  assert.match(body, /test -z "\$cpu_set"/);
  assert.match(body, /echo .*CPU_SET=.*>> "\$GITHUB_ENV"/);
  assert.match(body, /CPU_SET="\$cpu_set"/, "当前步骤也必须在写入 GITHUB_ENV 后设置 CPU_SET");
  assert.match(body, /environment\.txt/);
});

test("job 使用 30 分钟最外层硬上限", () => {
  assert.match(workflow, /^    timeout-minutes: 30$/m);
  assert.doesNotMatch(workflow, /^    timeout-minutes: (?!30$)\d+$/m);
});

test("除截止时间初始化外，每个 run 在启动子进程前检查共享预算", () => {
  const guardedSteps = steps.slice(1).filter((step) => /^        run:/m.test(step));
  assert.equal(guardedSteps.length, runCommands.length - 1);
  for (const step of guardedSteps) {
    const run = step.match(/^        run: (.+)$/m)?.[1];
    assert.ok(run, "初始化后的每个 run 步骤都必须有 guard");
    const body = run === "|" ? blockRun(step) : `${run}\n`;
    const beforeFirstCommand = body.split("\n").slice(0, 3).join("\n");
    if (step.includes("before checkout")) {
      assert.match(beforeFirstCommand, /deadline-epoch/);
      assert.match(beforeFirstCommand, /date \+%s/);
    } else {
      assert.match(beforeFirstCommand, /libos-remaining-budget\.mjs"? "\$LIBOS_PERF_DEADLINE"/);
    }
    assert.doesNotMatch(workflow, /continue-on-error: true/);
  }
});

test("每个 uses 步骤均有紧邻的前置 deadline guard", () => {
  const usesSteps = steps.filter((step) => /^        uses:/m.test(step));
  assert.equal(usesSteps.length, 6);
  for (const step of usesSteps) {
    const index = steps.indexOf(step);
    assert.ok(index > 0, "uses 步骤不能成为首个步骤");
    const guard = steps[index - 1];
    assert.match(guard, /^        run:/m);
    assert.match(guard, /deadline|预算/iu);
    assert.match(blockRun(guard), /deadline-epoch|libos-remaining-budget\.mjs/);
  }
});

test("截止时间耗尽时前置 guard 失败且后续命令不启动", () => {
  const testStep = steps.find((step) => step.includes("Test collectors and adjudicators"));
  assert.ok(testStep);
  const guard = steps[steps.indexOf(testStep) - 1];
  const directory = mkdtempSync(path.join(tmpdir(), "libos-workflow-guard-"));
  try {
    const deadlineFile = path.join(directory, "deadline-epoch");
    const marker = path.join(directory, "must-not-start");
    writeFileSync(deadlineFile, `${Math.floor(Date.now() / 1000) - 1}\n`);
    const result = spawnSync("bash", ["-c", `${blockRun(guard)}\ntouch "$MARKER"\n`], {
      encoding: "utf8",
      env: { ...process.env, LIBOS_PERF_DEADLINE: deadlineFile, MARKER: marker },
      timeout: 2000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /共享截止时间已耗尽/);
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("artifact 上传始终尝试且不受共享 deadline 阻断，并有独立执行空间", () => {
  const upload = steps.find((step) => step.includes("uses: actions/upload-artifact@v4"));
  assert.ok(upload);
  assert.doesNotMatch(workflow, /artifact-deadline/);
  assert.match(upload, /^        if: always\(\)$/m);
  assert.doesNotMatch(upload, /LIBOS_PERF_DEADLINE|outputs\.allowed/);
  assert.match(upload, /^        timeout-minutes: 5$/m, "上传必须有独立且明确的 step 执行空间");
  assert.equal((workflow.match(/^  [a-z][a-z0-9-]*:$/gm) ?? []).length, 1, "诊断文件必须留在同一 job，避免跨 job 临时目录假设");
  assert.match(upload, /\$\{\{ runner\.temp \}\}\/libos-performance/);
  assert.match(upload, /\.tmp\/libos-perf-logs/);
});
