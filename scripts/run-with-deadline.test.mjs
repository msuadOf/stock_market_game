import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { it } from "node:test";
import { readFileSync } from "node:fs";

import { ORDINARY_TEST_MAX_MS, cleanupReservePhases, createTokenScanController, parseArgs, readProcessIdentity, runBoundedCommand, runWithDeadline } from "./run-with-deadline.mjs";

it("嵌套 supervisor 不创建逃离外部 deadline 的进程组", async () => {
  let spawnOptions;
  const child = new EventEmitter();
  const result = runBoundedCommand({ command: "nested", timeoutMs: 200,
    env: { STOCK_GAME_DEADLINE_GROUP: "owned" },
    spawnProcess: (_command, _args, options) => { spawnOptions = options; return child; },
  });
  child.emit("close", 0, null);
  await result;
  assert.equal(spawnOptions.detached, false);
  assert.equal(spawnOptions.env.STOCK_GAME_DEADLINE_GROUP, "owned");
});

it("direct 策略原样继承父进程 command token，不新增也不删除", async () => {
  const parentTokenKeys = Object.keys(process.env)
    .filter((key) => key.startsWith("STOCK_GAME_COMMAND_TOKEN_"))
    .sort();
  const result = await runBoundedCommand({
    command: process.execPath,
    args: ["-e", "process.stdout.write(JSON.stringify(Object.keys(process.env).filter((key) => key.startsWith('STOCK_GAME_COMMAND_TOKEN_')).sort()))"],
    timeoutMs: 1_000,
    captureOutput: true,
    processTreePolicy: "direct",
  });
  const childTokenKeys = JSON.parse(result.stdout);
  assert.deepEqual(childTokenKeys, parentTokenKeys);
});

it("direct 策略在隔离环境中不新增 command token", async () => {
  const result = await runBoundedCommand({
    command: process.execPath,
    args: ["-e", "process.stdout.write(JSON.stringify(Object.keys(process.env).filter((key) => key.startsWith('STOCK_GAME_COMMAND_TOKEN_')).sort()))"],
    env: {},
    timeoutMs: 1_000,
    captureOutput: true,
    processTreePolicy: "direct",
  });
  assert.deepEqual(JSON.parse(result.stdout), []);
});

it("direct 策略超时只 SIGKILL 直接 ChildProcess，不调用自定义清理 hook", async () => {
  let hookCalls = 0;
  const killSignals = [];
  let closeObserved = false;
  await assert.rejects(runBoundedCommand({
    command: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
    timeoutMs: 300,
    cleanupReserveMs: 100,
    processTreePolicy: "direct",
    spawnProcess: (command, args, options) => {
      const child = spawn(command, args, options);
      const originalKill = child.kill.bind(child);
      child.kill = (signal) => {
        killSignals.push(signal);
        return originalKill(signal);
      };
      child.on("close", () => { closeObserved = true; });
      return child;
    },
    terminateProcessTree: async () => { hookCalls += 1; },
  }), /total 300ms deadline/);
  assert.equal(hookCalls, 0);
  assert.ok(killSignals.includes("SIGKILL"));
  assert.equal(closeObserved, true);
});

it("direct 策略正常 close(0) 不调用清理 hook", async () => {
  const child = new EventEmitter();
  let hookCalls = 0;
  const result = runBoundedCommand({
    command: "direct-success", timeoutMs: 200,
    processTreePolicy: "direct",
    spawnProcess: () => child,
    terminateProcessTree: async () => { hookCalls += 1; },
  });
  child.emit("close", 0, null);
  await result;
  assert.equal(hookCalls, 0);
});

it("processTreePolicy 只接受 owned 或 direct", () => {
  for (const processTreePolicy of ["tree", "", null, 0]) {
    assert.throws(() => runBoundedCommand({
      command: "invalid-policy", timeoutMs: 200, processTreePolicy,
    }), /processTreePolicy must be owned or direct/);
  }
});

it("未确认 close 的 hard deadline 不宣称 process tree 已终止", async () => {
  const child = new EventEmitter();
  await assert.rejects(runBoundedCommand({ command: "unconfirmed", timeoutMs: 50,
    cleanupReserveMs: 10, spawnProcess: () => child,
  }), (error) => {
    assert.match(error.message, /termination.*unconfirmed/i);
    assert.doesNotMatch(error.message, /was terminated/);
    return true;
  });
});

it("close 已观察而树终止未完成时 hard cutoff 分别归因 close 与 cleanup", async () => {
  const child = new EventEmitter();
  const result = runBoundedCommand({
    command: "close-observed", timeoutMs: 60, cleanupReserveMs: 20,
    spawnProcess: () => child,
    terminateProcessTree: () => new Promise(() => {}),
  });
  child.emit("close", 1, null);
  await assert.rejects(result, (error) => {
    assert.match(error.message, /direct child close was observed/);
    assert.match(error.message, /process tree termination remains unconfirmed/);
    assert.match(error.message, /cleanup settlement did not complete/);
    assert.doesNotMatch(error.message, /close did not settle/);
    return true;
  });
});

it("清理树失败仍保留执行退出码和原始stderr", async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const result = runBoundedCommand({ command: "failed-command", timeoutMs: 200,
    captureOutput: true, spawnProcess: () => child,
    terminateProcessTree: async () => { throw new Error("taskkill exit 128"); },
  });
  child.stderr.emit("data", Buffer.from("compiler failed"));
  child.emit("close", 2, null);
  await assert.rejects(result, (error) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.message, /exited with 2.*compiler failed.*taskkill exit 128/);
    assert.equal(error.errors.length, 2);
    return true;
  });
});

it("外部 deadline 终止事件循环阻塞 child 创建的独立进程组", { skip: process.platform !== "linux" }, async () => {
  let descendantPid;
  const result = runBoundedCommand({ command: process.execPath,
    args: ["--input-type=module", "-e", "import {spawn} from 'node:child_process'; const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}); process.stdout.write(String(child.pid)+'\\n'); while(true) {}"],
    timeoutMs: 800, cleanupReserveMs: 200, captureOutput: true,
    onStdout: (chunk) => { descendantPid = Number(chunk.toString().trim()); },
  });
  await assert.rejects(result, /total 800ms deadline.*process tree/);
  assert.ok(Number.isInteger(descendantPid));
  try {
    const stat = readFileSync(`/proc/${descendantPid}/stat`, "utf8");
    assert.equal(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0], "Z");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
});

it("accepts an ordinary command that finishes inside the ten-second gate", async () => {
  await runWithDeadline({
    command: process.execPath,
    args: ["-e", "process.exit(0)"],
    timeoutMs: 1_000,
  });
});

it("rejects attempts to weaken the ten-second gate", () => {
  assert.throws(
    () => runWithDeadline({ command: process.execPath, timeoutMs: ORDINARY_TEST_MAX_MS + 1 }),
    /10000ms/,
  );
  assert.deepEqual(parseArgs(["10000", "--", "node", "--version"]), {
    timeoutMs: 10_000,
    command: "node",
    args: ["--version"],
  });
});

it("terminates an over-time ordinary command", async () => {
  await assert.rejects(
    runWithDeadline({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      timeoutMs: 50,
    }),
    /total 50ms deadline.*process tree/i,
  );
});

it("uses a referenced second cutoff when a killed child never emits close", async () => {
  const child = new EventEmitter();
  child.pid = undefined;
  const startedAt = Date.now();
  await assert.rejects(
    runBoundedCommand({
      command: "never-closes",
      timeoutMs: 50,
      cleanupReserveMs: 10,
      spawnProcess: () => child,
    }),
    /total 50ms deadline.*close did not settle.*10ms cleanup reserve/i,
  );
  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs >= 40 && elapsedMs < 250, `unexpected hard-cutoff wall time: ${elapsedMs}ms`);
});

it("captures stdout and stderr for build tools without shell redirection", async () => {
  const result = await runBoundedCommand({
    command: process.execPath,
    args: ["-e", "process.stdout.write('artifact\\n'); process.stderr.write('diagnostic\\n')"],
    timeoutMs: 1_000,
    captureOutput: true,
  });
  assert.equal(result.stdout, "artifact\n");
  assert.equal(result.stderr, "diagnostic\n");
});

it("delivers captured child output before a real child times out", async () => {
  const stdoutChunks = [];
  const stderrChunks = [];
  await assert.rejects(runBoundedCommand({
    command: process.execPath,
    args: ["-e", "process.stdout.write('artifact\\n'); process.stderr.write('Compiling fixture\\n'); setInterval(() => {}, 1000)"],
    timeoutMs: 500,
    cleanupReserveMs: 100,
    captureOutput: true,
    onStdout: (chunk) => stdoutChunks.push(chunk.toString()),
    onStderr: (chunk) => stderrChunks.push(chunk.toString()),
  }), /total 500ms deadline.*process tree/i);
  assert.equal(stdoutChunks.join(""), "artifact\n");
  assert.equal(stderrChunks.join(""), "Compiling fixture\n");
});

it("delivers captured failure diagnostics before rejecting a real child", async () => {
  const stderrChunks = [];
  await assert.rejects(runBoundedCommand({
    command: process.execPath,
    args: ["-e", "process.stderr.write('error: compiler failed\\n'); process.exit(2)"],
    timeoutMs: 1_000,
    captureOutput: true,
    onStderr: (chunk) => stderrChunks.push(chunk.toString()),
  }), /exited with 2.*compiler failed/i);
  assert.equal(stderrChunks.join(""), "error: compiler failed\n");
});

it("terminates a real child and reports a streaming callback failure", async () => {
  await assert.rejects(runBoundedCommand({
    command: process.execPath,
    args: ["-e", "process.stdout.write('data'); setInterval(() => {}, 1000)"],
    timeoutMs: 1_000,
    captureOutput: true,
    onStdout: () => { throw null; },
  }), /stdout callback failed: null/);
});

it("rejects an already aborted signal before spawning a child", async () => {
  const controller = new AbortController();
  const reason = new Error("sibling failed before start");
  controller.abort(reason);
  let spawns = 0;
  await assert.rejects(runBoundedCommand({
    command: "must-not-start", timeoutMs: 100,
    signal: controller.signal,
    spawnProcess: () => { spawns += 1; },
  }), (error) => error === reason);
  assert.equal(spawns, 0);
});

it("waits for child close after abort and removes the signal listener on settlement", async () => {
  const child = new EventEmitter();
  const controller = new AbortController();
  const reason = new Error("sibling failed during execution");
  let settled = false;
  const result = runBoundedCommand({
    command: "in-flight", timeoutMs: 200,
    signal: controller.signal, spawnProcess: () => child,
  });
  const rejection = assert.rejects(result, (error) => {
    assert.match(error.message, /was aborted because a sibling command failed/);
    assert.equal(error.cause, reason);
    return true;
  }).then(() => { settled = true; });
  controller.abort(reason);
  await Promise.resolve();
  assert.equal(settled, false);
  child.emit("close", null, "SIGKILL");
  await rejection;
});

it("settles once when close, error and a later abort repeat completion events", async () => {
  const child = new EventEmitter();
  const controller = new AbortController();
  let listenerRemovals = 0;
  const originalRemove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.removeEventListener = (...args) => {
    listenerRemovals += 1;
    return originalRemove(...args);
  };
  const result = runBoundedCommand({
    command: "repeat-events", timeoutMs: 200,
    signal: controller.signal, spawnProcess: () => child,
  });
  child.emit("close", 0, null);
  child.emit("error", new Error("late error"));
  controller.abort(new Error("late sibling failure"));
  child.emit("close", 2, null);
  assert.deepEqual(await result, { stdout: "", stderr: "" });
  assert.equal(listenerRemovals, 1);
});

it("preserves a spawn error when close and abort arrive after rejection", async () => {
  const child = new EventEmitter();
  const controller = new AbortController();
  const result = runBoundedCommand({
    command: "missing-command", timeoutMs: 200,
    signal: controller.signal, spawnProcess: () => child,
  });
  const rejection = assert.rejects(result, /cannot start ordinary test command missing-command: injected spawn failure/);
  child.emit("error", new Error("injected spawn failure"));
  child.emit("close", 0, null);
  controller.abort(new Error("late sibling failure"));
  await rejection;
});

it("keeps a streaming callback error ahead of a sibling abort on close", async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const controller = new AbortController();
  const result = runBoundedCommand({
    command: "stream-failure", timeoutMs: 200,
    signal: controller.signal, spawnProcess: () => child,
    captureOutput: true,
    onStderr: () => { throw new Error("injected callback failure"); },
  });
  const rejection = assert.rejects(result, /stderr callback failed: injected callback failure/);
  child.stderr.emit("data", Buffer.from("diagnostic"));
  controller.abort(new Error("sibling failure"));
  child.emit("close", null, "SIGKILL");
  await rejection;
});

it("accumulates captured streams and passes their original chunks to callbacks", async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const chunks = [Buffer.from("artifact"), Buffer.from("\n"), Buffer.from("diagnostic")];
  const stdoutChunks = [];
  const stderrChunks = [];
  const result = runBoundedCommand({
    command: "captured-streams", timeoutMs: 200, captureOutput: true,
    spawnProcess: () => child,
    onStdout: (chunk) => stdoutChunks.push(chunk),
    onStderr: (chunk) => stderrChunks.push(chunk),
  });
  child.stdout.emit("data", chunks[0]);
  child.stdout.emit("data", chunks[1]);
  child.stderr.emit("data", chunks[2]);
  child.emit("close", 0, null);
  assert.deepEqual(await result, { stdout: "artifact\n", stderr: "diagnostic" });
  assert.equal(stdoutChunks[0], chunks[0]);
  assert.equal(stdoutChunks[1], chunks[1]);
  assert.equal(stderrChunks[0], chunks[2]);
});


it("合法 spawn 的同步耗时计入 deadline，不能由随后 close 0 假绿", async () => {
  const child = new EventEmitter();
  const result = runBoundedCommand({
    command: "delayed-spawn", timeoutMs: 60, cleanupReserveMs: 15,
    spawnProcess: () => {
      const until = performance.now() + 90;
      while (performance.now() < until) {}
      queueMicrotask(() => child.emit("close", 0, null));
      return child;
    },
  });
  await assert.rejects(result, /deadline|execution budget/);
});

it("父事件循环阻塞后先收到 close 0 仍必须拒绝过期成功", async () => {
  const child = new EventEmitter();
  const result = runBoundedCommand({
    command: "blocked-parent", timeoutMs: 60, cleanupReserveMs: 15,
    spawnProcess: () => child,
  });
  const until = performance.now() + 90;
  while (performance.now() < until) {}
  child.emit("close", 0, null);
  await assert.rejects(result, /deadline|execution budget/);
});

it("系统 wall clock 跳变不延长真实执行与清理预算", async () => {
  const originalNow = Date.now;
  try {
    const result = runBoundedCommand({ command: process.execPath,
      args: ["-e", "setInterval(()=>{},1000)"], timeoutMs: 250, cleanupReserveMs: 75 });
    Date.now = () => originalNow() - 3_600_000;
    const started = performance.now();
    await assert.rejects(result, /total 250ms deadline/);
    assert.ok(performance.now() - started < 750);
  } finally { Date.now = originalNow; }
});

it("自定义 terminateProcessTree 保持第三参 Date 绝对截止与原三参接口", async () => {
  const child = new EventEmitter();
  const wallStarted = Date.now();
  let received;
  const result = runBoundedCommand({ command: "custom-cleanup-clock", timeoutMs: 250,
    spawnProcess: () => {
      const until = performance.now() + 40;
      while (performance.now() < until) {}
      return child;
    },
    terminateProcessTree: (...args) => { received = args; },
  });
  child.emit("close", 17, null);
  await assert.rejects(result, /exited with 17/);
  assert.equal(received.length, 3);
  assert.ok(received[2] >= wallStarted + 200 && received[2] <= wallStarted + 275, String(received[2]));
});

it("cleanup 窗口先安排 final owned-handle signal，再保留 hard rejection 返回缓冲", () => {
  assert.deepEqual(cleanupReservePhases(300), { finalSignalReserve: 200, finalReturnReserve: 150 });
  assert.deepEqual(cleanupReservePhases(320), { finalSignalReserve: 200, finalReturnReserve: 150 });
  assert.deepEqual(cleanupReservePhases(10), { finalSignalReserve: 7, finalReturnReserve: 5 });
  assert.deepEqual(cleanupReservePhases(1), { finalSignalReserve: 1, finalReturnReserve: 0 });
  assert.deepEqual(cleanupReservePhases(2), { finalSignalReserve: 2, finalReturnReserve: 0 });
  for (const reserve of [3, 10, 50, 300, 1000]) {
    const phases = cleanupReservePhases(reserve);
    assert.ok(phases.finalSignalReserve > phases.finalReturnReserve, `reserve=${reserve} 时 final signal 必须先于 hard rejection`);
    assert.ok(phases.finalSignalReserve <= reserve, `reserve=${reserve} 时 final signal 不得越过 cleanup 窗口`);
    assert.ok(phases.finalReturnReserve >= 1);
  }
});

it("hard rejection 不取消已排期的 final owned-handle kill", { timeout: 10000 }, async () => {
  let childPid;
  const started = performance.now();
  await assert.rejects(runBoundedCommand({
    command: process.execPath,
    args: ["-e", "process.stdout.write(String(process.pid)+'\\n'); setInterval(() => {}, 1000)"],
    timeoutMs: 600,
    cleanupReserveMs: 300,
    captureOutput: true,
    onStdout: (chunk) => { childPid ??= Number(chunk.toString().trim()); },
    terminateProcessTree: () => new Promise(() => {}),
  }), /total 600ms deadline.*termination remains unconfirmed/i);
  const elapsedMs = performance.now() - started;
  assert.ok(Number.isInteger(childPid) && childPid > 0, "必须先运行真实 child");
  assert.ok(elapsedMs >= 400 && elapsedMs < 1_000, `hard rejection wall 异常：${elapsedMs}ms`);
  let state;
  try {
    const stat = readFileSync(`/proc/${childPid}/stat`, "utf8");
    state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
  }
  assert.ok(state === undefined || state === "Z" || state === "X", `hard rejection 时 final owned-handle kill 尚未生效：${childPid} state=${state}`);
});

it("token cleanup 在前两轮无关新 PID 后停止，不因后续 churn 复扫或终止", { timeout: 10000 }, async () => {
  const { createCompletionCleanup } = await import("./rust-test-case-supervisor.mjs");
  const tokenKey = "STOCK_GAME_COMMAND_TOKEN_CHURN";
  const snapshots = [
    ["100:1"],
    ["100:1", "101:1"],
    ["100:1", "101:1", "102:1"],
    ["100:1", "101:1", "102:1", "103:1"],
  ];
  const checked = [];
  let terminateCalls = 0;
  let controller;
  const cleanup = createCompletionCleanup(100, {
    environmentKey: tokenKey,
    listProcesses: async () => {
      const identities = snapshots[checked.length];
      assert.ok(identities !== undefined, "无关 churn 不应触发第三轮扫描");
      const candidates = controller.selectCandidates(identities);
      checked.push(candidates);
      return candidates.map((identity) => identity.split(":")[0]);
    },
    readEnvironment: async () => {
      const environment = Buffer.alloc(0);
      controller.markEnvironment(environment, tokenKey);
      return environment;
    },
    terminate: async () => { terminateCalls += 1; },
  });
  controller = createTokenScanController({ cleanup });
  await controller.run({ token: "owned", pid: 100, total: Number(process.hrtime.bigint()) / 1e6 + 1_000 });
  assert.deepEqual(checked, [["100:1"], ["100:1", "101:1"]]);
  assert.equal(terminateCalls, 0);
});

it("token cleanup 仅检查第三轮起新增身份，并因新增 token 身份继续复扫", { timeout: 10000 }, async () => {
  const tokenKey = "STOCK_GAME_COMMAND_TOKEN_TEST";
  const snapshots = [
    ["100:1", "101:1"],
    ["100:1", "101:1", "102:1"],
    ["100:1", "101:1", "102:1", "103:1"],
    ["100:1", "101:1", "102:1", "103:1", "104:1"],
    ["100:1", "101:1", "102:1", "103:1", "104:1", "105:1"],
  ];
  const tokenPids = new Set(["101", "102", "103", "104"]);
  const checked = [];
  const controller = createTokenScanController({
    cleanup: async () => {
      const identities = snapshots[checked.length];
      assert.ok(identities !== undefined, "最后一轮无关身份必须终止循环");
      const candidates = controller.selectCandidates(identities);
      checked.push(candidates);
      for (const identity of candidates) {
        const pid = identity.split(":")[0];
        if (tokenPids.has(pid)) controller.markEnvironment(Buffer.from(`${tokenKey}=owned\0`), tokenKey);
      }
    },
  });
  await controller.run({ token: "owned", pid: 100, total: Date.now() + 1_000 });
  assert.deepEqual(checked, [
    ["100:1", "101:1"],
    ["100:1", "101:1", "102:1"],
    ["103:1"],
    ["104:1"],
    ["105:1"],
  ]);
});

it("token cleanup 只把精确环境项视为匹配", { timeout: 10000 }, async () => {
  const tokenKey = "STOCK_GAME_COMMAND_TOKEN_EXACT";
  let rounds = 0;
  const controller = createTokenScanController({
    cleanup: async () => {
      rounds += 1;
      controller.selectCandidates([`${100 + rounds}:1`]);
      controller.markEnvironment(Buffer.from(`PREFIX_${tokenKey}=owned\0${tokenKey}=owned-extra\0${tokenKey}=other\0`), tokenKey);
      if (rounds === 2) controller.markEnvironment(Buffer.from(`${tokenKey}=owned\0`), tokenKey);
    },
  });
  await controller.run({ token: "owned", pid: 100, total: Date.now() + 1_000 });
  assert.equal(rounds, 3);
});

for (const code of ["ENOENT", "ESRCH"]) {
  it(`processIdentity 在 ${code} 后越过 deadline 时拒绝返回 undefined`, { timeout: 10000 }, async () => {
    let now = 0;
    await assert.rejects(
      readProcessIdentity(123, 10, () => now, async () => {
        now = 11;
        throw Object.assign(new Error(code), { code });
      }),
      /owned process tree exit was not confirmed within the cleanup deadline/,
    );
  });
}

it("processIdentity 在预算内遇到 ENOENT 或 ESRCH 仍返回 undefined", { timeout: 10000 }, async () => {
  for (const code of ["ENOENT", "ESRCH"]) {
    const identity = await readProcessIdentity(123, 10, () => 1, async () => {
      throw Object.assign(new Error(code), { code });
    });
    assert.equal(identity, undefined);
  }
});
