import assert from "node:assert/strict";

const test = (name, test, caseId, mode = "R", owner = "M", busyMs = 0) =>
  ({ name, test, caseId, mode, owner, busyMs });
export const cases = [
  test("A6", "A6", 0), test("A8", "A8", 8), test("A7-S", "A7", 7, "S"),
  test("A1-R-serial", "A1", 1), test("A1-R-parallel", "A1", 2),
  test("A1-S-serial", "A1", 1, "S"), test("A1-S-parallel", "A1", 2, "S"),
  test("A2-R-M", "A2", 3), test("A2-S-M", "A2", 3, "S"), test("A2-R-C", "A2", 3, "R", "C"),
  test("A3-M-50", "A3", 4, "R", "M", 50), test("A3-M-200", "A3", 4, "R", "M", 200),
  test("A3-C-50", "A3", 4, "R", "C", 50), test("A3-C-200", "A3", 4, "R", "C", 200),
  test("A4-R", "A4", 5), test("A4-S", "A4", 5, "S"),
  test("A5", "A5", 6), test("A7-R", "A7", 7), test("A9", "A9", 0),
];

export const wakeCases = [
  test("P3-reuse", "A1", 2, "R", "C"),
  test("P3-two", "P3", 9, "R", "C"), test("P3-hundred", "P3", 10, "R", "C"),
];

export function verify({ test, mode, owner, caseId, busyMs }, data) {
  switch (test) {
    case "P3": {
      const actors = caseId === 9 ? 3 : 101;
      assert.equal(data.joined, actors);
      assert.equal(data.controlWorkers, 1);
      assert.ok(data.peakWorkers >= actors + 1);
      assert.equal(data.samplesNs.length, actors * 128);
      assert.ok(data.samplesNs.every((n) => Number.isSafeInteger(n) && n >= 0));
      break;
    }
    case "A1":
      assert.equal(data.completed, 1000);
      assert.equal(data.released, 1000);
      assert.equal(data.canaryFaults, 0);
      assert.equal(data.arrivedTogether, caseId === 2 ? 16 : 1);
      assert.equal(data.samplesNs.length, 1000);
      assert.ok(data.samplesNs.every((value) => Number.isInteger(value) && value >= 0));
      assert.equal(data.peakWorkers, mode === "R" ? 16 : 17);
      if (mode === "R") {
        assert.equal(data.liveWorkers, 16);
        assert.equal(data.createdWorkers, 16);
        assert.equal(data.readyAfterSubmit, 0);
        assert.ok(data.distinctTaskWorkers <= 16);
        if (caseId === 2) assert.equal(data.distinctTaskWorkers, 16);
      } else {
        assert.equal(data.liveWorkers, 17);
        assert.equal(data.readyWorkers, 17);
        assert.equal(data.createdWorkers, 1017);
        assert.equal(data.retiredWorkers, 1000);
        assert.equal(data.distinctTaskWorkers, 1000);
      }
      break;
    case "A2":
    case "A3":
      assert.equal(data.arrived, 102);
      assert.equal(data.joined, 102);
      assert.ok(data.peakWorkers >= 103);
      assert.ok(data.allArrivedMs >= data.spawn17Ms);
      if (test === "A3") {
        assert.equal(data.busyMs, busyMs);
        assert.ok(data.busyEnded - data.busyStarted >= data.busyMs);
        assert.ok(data.spawn17Ms >= data.busyStarted);
        assert.ok(Array.isArray(data.growEvents) && data.growEvents.length > 0, "缺少 growEvents");
        const { receivedMs, atMs, from, to } = data.growEvents[0];
        assert.ok(Number.isFinite(receivedMs) && Number.isFinite(atMs)
          && receivedMs <= atMs && to > from, "首个 growEvents 必须登记新增 Worker");
        if (owner === "C") {
          assert.ok(atMs >= data.busyStarted && atMs < data.busyEnded, "C 首次扩池应在忙循环内完成登记");
        } else {
          assert.ok(atMs > data.busyEnded, "M 首次扩池应在忙循环结束后完成登记");
          assert.ok(data.allArrivedMs >= data.busyEnded);
        }
      }
      break;
    case "A4":
      assert.equal(data.sameWorker, mode === "R");
      assert.equal(data.cell.retained, mode === "R");
      assert.equal(data.current.retained, mode === "R");
      assert.equal(data.wasmBindgen.retained, mode === "R");
      assert.ok(data.wasmBindgen.heapAfter > data.wasmBindgen.heapBefore);
      assert.ok(typeof data.panicCount.unmeasurable === "string");
      if (mode === "S") {
        assert.equal(data.cell.value, 0);
        assert.equal(data.wasmBindgen.heapB, data.wasmBindgen.heapBefore);
      }
      break;
    case "A5":
      assert.equal(data.completed, 1000);
      assert.equal(data.destructors, 1000);
      assert.equal(data.orderChecks, 1000);
      assert.equal(data.detached, 1);
      break;
    case "A6":
      assert.equal(data.workers.length, 16);
      assert.equal(new Set(data.workers.map((w) => w.stackPointer)).size, 16);
      assert.equal(new Set(data.workers.map((w) => w.tlsBase)).size, 16);
      const byStack = [...data.workers].sort((a, b) => a.stackAllocation - b.stackAllocation);
      for (let index = 1; index < byStack.length; index++) {
        assert.ok(byStack[index - 1].stackPointer <= byStack[index].stackAllocation);
      }
      for (const w of data.workers) {
        assert.ok(byStack.every(({ stackAllocation, stackPointer }) => w.tlsBase < stackAllocation || w.tlsBase >= stackPointer));
        assert.ok(w.stackAllocation > 0);
        assert.ok(w.tlsBase > 0);
        assert.ok(w.patternAddress >= w.stackAllocation + 64);
        assert.ok(w.patternAddress + 1024 * 1024 <= w.stackPointer);
        assert.equal(w.verifiedBytes, 1024 * 1024);
        assert.equal(w.canaryIntact, true);
      }
      break;
    case "A7":
      assert.equal(data.arrived, 102);
      assert.equal(data.aborted, 102);
      assert.equal(data.coordinatorAborted, true);
      assert.equal(data.poisoned, 1);
      assert.equal(data.active, 0);
      assert.equal(data.pending, 0);
      assert.equal(data.released, 103);
      assert.equal(data.liveWorkers, mode === "R" ? 16 : 17);
      assert.equal(data.createdWorkers - data.retiredWorkers, data.liveWorkers);
      assert.equal(data.recoveries.length, 1);
      assert.equal(data.recoveries[0].slotState, 5);
      assert.ok(!data.liveIds.includes(data.recoveries[0].id));
      assert.ok(data.recoveryFrame >= data.stackLow && data.recoveryFrame < data.stackHigh);
      assert.ok(data.lastAbortMs >= data.trapMs);
      assert.ok(data.lastAbortMs - data.trapMs <= 100, JSON.stringify(data));
      break;
    case "A8": {
      assert.ok(Array.isArray(data.raceShards) && data.raceShards.length > 1, "缺少 raceShards");
      const keys = ["trials", "assignmentWins", "assignmentLosses", "retirementWins", "retirementLosses"];
      const totals = Object.fromEntries(keys.map((key) => [key, 0]));
      for (const shard of data.raceShards) {
        for (const key of keys) {
          assert.ok(Number.isSafeInteger(shard[key]) && shard[key] >= 0, `分片 CAS 计数无效 ${key}`);
          totals[key] += shard[key];
        }
        assert.ok(shard.trials > 0, "分片没有可竞争试验");
        assert.equal(shard.assignmentWins + shard.retirementWins, shard.trials, "分片 CAS 胜者数");
        assert.equal(shard.assignmentLosses, shard.retirementWins, "分片 CAS 分派败数");
        assert.equal(shard.retirementLosses, shard.assignmentWins, "分片 CAS 退休败数");
      }
      assert.ok(data.races >= 1000);
      assert.equal(data.races, totals.trials);
      for (const key of keys.slice(1)) assert.equal(data[key], totals[key]);
      assert.ok(data.assignmentWins > 0 && data.retirementWins > 0);
      assert.equal(data.ttlMs, 300);
      assert.ok(data.ttlPeakWorkers > 16);
      assert.equal(data.ttlJoined, 1000);
      assert.equal(data.ttlExecuted, 1000);
      assert.equal(data.afterShrink, 16);
      assert.equal(data.joined, data.races);
      assert.equal(data.lost, 0);
      assert.equal(data.duplicateExecutions, 0, "竞争任务出现重复执行");
      assert.equal(data.activeOrPending, 0);
      assert.equal(data.finalWorkers, 16);
      break;
    }
    case "A9":
      assert.deepEqual(data, {
        join: { kind: "BlockingForbiddenOnHostMainThread" },
        futex: { kind: "BlockingForbiddenOnHostMainThread" },
        atomicsWaitCalls: 0,
      });
      break;
    default:
      assert.fail(`未知用例 ${test}`);
  }
}
