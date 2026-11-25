import assert from "node:assert/strict";
import test from "node:test";
import { cases, verify } from "./assertions.mjs";

const check = (name, data) => verify(cases.find((entry) => entry.name === name), data);
const expansion = {
  arrived: 102, joined: 102, peakWorkers: 103, spawn17Ms: 11, allArrivedMs: 450,
  busyMs: 200, busyStarted: 10, busyEnded: 210,
};
const grow = (atMs) => [{ receivedMs: atMs - 1, atMs, from: 16, to: 17, requested: 17 }];
const ttl = {
  ttlMs: 300, afterShrink: 16, finalWorkers: 16, ttlJoined: 1000, ttlExecuted: 1000, ttlPeakWorkers: 33,
  races: 1000, joined: 1000, lost: 0, duplicateExecutions: 0, activeOrPending: 0,
  assignmentWins: 600, assignmentLosses: 400, retirementWins: 400, retirementLosses: 600,
  raceShards: Array.from({ length: 8 }, () =>
    ({ trials: 125, assignmentWins: 75, assignmentLosses: 50, retirementWins: 50, retirementLosses: 75 })),
};

test("A3-C 拒绝忙循环结束后才登记的扩池事件", () => {
  assert.throws(() => check("A3-C-200", { ...expansion, growEvents: grow(211) }), /C 首次扩池/);
});
test("A3-M 和 A3-C 都要求扩池事件", () => {
  for (const owner of ["M", "C"]) {
    for (const fields of [{}, { growEvents: [] }]) {
      assert.throws(() => check(`A3-${owner}-200`, { ...expansion, grewDuringBusy: false, ...fields }), /growEvents/);
    }
  }
});
test("A3 比较首个登记事件与忙循环区间", () => {
  check("A3-C-200", { ...expansion, growEvents: grow(12) });
  check("A3-M-200", { ...expansion, growEvents: grow(211) });
  assert.throws(() => check("A3-M-200", { ...expansion, growEvents: grow(210) }), /M 首次扩池/);
});
test("A8 拒绝只有批次计数和 slot ID 推算的旧凭据", () => {
  assert.throws(() => check("A8", {
    ttlMs: 300, afterShrink: 16, finalWorkers: 16, activeOrPending: 0,
    races: 1000, joined: 1000, expiryCasAttempts: 1000, assignmentWins: 995, retirementWins: 5, lost: 0,
  }), /raceShards/);
});
test("A8 要求每个分片的双方 CAS 结果和恰好一次执行", () => {
  check("A8", ttl);
  const raceShards = [{ ...ttl.raceShards[0], retirementLosses: 74 }, ...ttl.raceShards.slice(1)];
  assert.throws(() => check("A8", { ...ttl, raceShards }), /分片 CAS/);
  assert.throws(() => check("A8", { ...ttl, duplicateExecutions: 1 }), /重复执行/);
});
