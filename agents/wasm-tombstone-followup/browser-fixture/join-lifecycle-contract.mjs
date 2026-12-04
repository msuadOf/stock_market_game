import assert from "node:assert/strict";

const terminalTypes = new Set(["childExit", "childrenDrained", "finalRelease", "releaseUnknown"]);
const terminalEvents = (events) => events.filter(({ type }) => terminalTypes.has(type));

export function assertJoinLifecycleContract(result, mode) {
  assert.equal(result.mode, mode);
  const { identity, beforeCleanup, joined, gate, events, counts, failures } = result;
  assert.equal(identity.runtimeName, "verification-owned-worker-handle");
  assert.equal(identity.name, "libos-executor");
  assert.equal(beforeCleanup.joinSettled, false, "真实 cleanup 被闸门阻塞时 join 不得提前完成");
  assert.deepEqual(beforeCleanup.gate, [0, 1, 0, 0]);
  assert.equal(beforeCleanup.counts.children, 0, "R+C 执行器不能登记为旧槽位 child");
  assert.equal(result.engineTerminations, 1);
  for (const field of ["children", "workers", "ports", "protocolEntries", "pendingRecovery", "timers"]) {
    assert.equal(counts[field], 0, `${field} 必须归零`);
  }
  assert.deepEqual(result.anomalies, []);

  assert.equal(result.joinSettled, true, "join 必须已收敛，不能留下 pending");
  if (mode === "normal") {
    assert.equal(result.joinOutcome.ok, true);
    assert.deepEqual(result.joinOutcome.value, joined);
    const input = 0xA701;
    assert.equal(joined.value, input ^ 0x5A5A, "必须保留本 case 真实 WorkerHandle 子闭包的结果");
    assert.match(joined.duplicate, /无在途句柄/);
    assert.deepEqual(gate, [1, 1, 1, 1], "真实 raw destroy 已精确调用并成功返回一次");
    assert.equal(result.drainState, "drained");
    const exits = events.filter(({ type }) => type === "childExit");
    assert.equal(exits.length, 1);
    assert.deepEqual([exits[0].workerId, exits[0].slot, exits[0].gen], [identity.workerId, identity.slot, identity.gen]);
    assert.deepEqual(events.filter(({ type }) => type === "childrenDrained"), [
      { type: "childrenDrained", activeChildren: 0, manifestEntries: 0, pendingRecovery: 0 },
    ]);
    assert.ok(events.some(({ type }) => type === "quiescent"));
    assert.ok(Number.isSafeInteger(result.sampledBytes) && result.sampledBytes > 0);
    assert.deepEqual(result.receipt, { kind: "released", finalBytes: result.sampledBytes, growthStopped: true, referencesDropped: true });
    assert.equal(events.at(-1)?.type, "finalRelease");
    assert.deepEqual(events.filter(({ type }) => type === "finalRelease"), [
      { type: "finalRelease", kind: "released", finalBytes: result.sampledBytes },
    ]);
    assert.equal(events.some(({ type }) => type === "releaseUnknown"), false);
    assert.deepEqual(failures, []);
  } else {
    assert.equal(result.joinOutcome.ok, false, "故障模式 join 必须明确失败，不得返回成功 value");
    assert.equal(result.joinOutcome.value, undefined);
    assert.match(result.joinOutcome.error, /\S/);
    assert.equal(joined, undefined, "故障模式不得伪造 join 成功");
    assert.equal(result.drainState, "not-requested", "故障域未进入正常 drain，不得伪造 drain 拒绝");
    assert.equal(result.receipt.kind, "unknown");
    assert.match(result.receipt.message, /真实 child exit|停止 grow/);
    assert.deepEqual(terminalEvents(events).map(({ type }) => type), ["releaseUnknown"]);
    assert.deepEqual(failures.map(({ code }) => code), ["WASM_POOL_FATAL"]);
    assert.equal(failures[0].context.incomplete, true);
    if (mode === "forced") {
      assert.deepEqual(gate, [0, 1, 0, 0], "被强制终止的执行器始终未释放测试闸门");
      assert.equal(result.executorEvidence.observedBefore, true);
      assert.ok(result.executorEvidence.destroyed.length >= 1, "CDP 必须观察到 pal-executor.mjs 的 Target.targetDestroyed");
      assert.ok(result.executorEvidence.destroyed.every((url) => url.includes("pal-executor.mjs")));
      assert.equal(result.executorEvidence.remaining, 0, "故障域不得残留活动 executor target");
    } else {
      assert.deepEqual(gate, [2, 1, 0, 0], "在已进入的真实 cleanup 控制路径抛错，不伪造 raw 已执行");
      assert.equal(failures[0].code, "WASM_POOL_FATAL");
      assert.match(failures[0].message, /JOIN_LIFECYCLE_CLEANUP_FAILURE_PROBE/);
    }
  }
}

export async function runJoinLifecycleContract(browser, baseUrl) {
  const cases = await Promise.allSettled(["normal", "cleanup-failure", "forced"].map(async (mode) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const cdp = await page.context().newCDPSession(page);
    const { targetInfo: pageTarget } = await cdp.send("Target.getTargetInfo");
    const executorTargets = new Set();
    const executorUrls = new Map();
    const destroyedExecutors = [];
    const isExecutor = (target) => target?.browserContextId === pageTarget.browserContextId && target.type === "worker" && target.url?.includes("pal-executor.mjs");
    cdp.on("Target.targetCreated", ({ targetInfo }) => { if (isExecutor(targetInfo)) { executorTargets.add(targetInfo.targetId); executorUrls.set(targetInfo.targetId, targetInfo.url); } });
    cdp.on("Target.targetInfoChanged", ({ targetInfo }) => { if (isExecutor(targetInfo)) { executorTargets.add(targetInfo.targetId); executorUrls.set(targetInfo.targetId, targetInfo.url); } });
    cdp.on("Target.targetDestroyed", ({ targetId }) => {
      if (!executorTargets.delete(targetId)) return;
      destroyedExecutors.push(executorUrls.get(targetId));
    });
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    page.on("pageerror", (error) => console.error("join 页面错误", error.message));
    page.on("console", (message) => { if (message.type() === "error") console.error("join 控制台", message.text()); });
    page.on("response", async (response) => { if (response.status() >= 400) console.error("join HTTP 错误", response.status(), response.url(), await response.text().catch(() => "响应正文不可用")); });
    try {
      await page.goto(new URL(`agents/wasm-tombstone-followup/browser-fixture/join-lifecycle.html?mode=${mode}`, baseUrl).href);
      try {
        await page.waitForFunction(() => window.joinLifecycle?.stage === "cleanup-gated", null, { timeout: 8000 });
      } catch (error) {
        throw new Error(`未进入 cleanup 闸门：${JSON.stringify(await page.evaluate(() => window.joinLifecycle))}`, { cause: error });
      }
      const { targetInfos } = await cdp.send("Target.getTargets");
      for (const targetInfo of targetInfos) {
        if (isExecutor(targetInfo)) { executorTargets.add(targetInfo.targetId); executorUrls.set(targetInfo.targetId, targetInfo.url); }
      }
      const observedBefore = executorTargets.size > 0 && destroyedExecutors.length === 0;
      try {
        await page.waitForFunction(() => window.joinLifecycle?.result !== undefined || window.joinLifecycle?.error !== undefined, null, { timeout: 8000 });
      } catch (error) {
        throw new Error(`join 生命周期等待超时：${JSON.stringify(await page.evaluate(() => window.joinLifecycle))}`, { cause: error });
      }
      const evidence = await page.evaluate(() => window.joinLifecycle);
      assert.equal(evidence.error, undefined);
      assert.ok(evidence.result);
      const executorDeadline = Date.now() + 2000;
      while (executorTargets.size > 0 && Date.now() < executorDeadline) await new Promise((resolve) => setTimeout(resolve, 5));
      evidence.result.executorEvidence = { observedBefore, destroyed: destroyedExecutors, remaining: executorTargets.size };
      console.log(JSON.stringify({ joinLifecycle: evidence.result }));
      assertJoinLifecycleContract(evidence.result, mode);
    } finally {
      await cdp.detach();
      await context.close();
    }
  }));
  const failed = cases.filter(({ status }) => status === "rejected").map(({ reason }) => reason);
  if (failed.length > 0) throw new AggregateError(failed, "真实 Browser join 生命周期验收失败");
}
