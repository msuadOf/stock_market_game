import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertJoinLifecycleContract } from './join-lifecycle-contract.mjs';

const identity = { type: 'childSpawn', workerId: 4, slot: 3, gen: 1, name: 'libos-executor', runtimeName: 'verification-owned-worker-handle' };
const counts = { disposed: true, children: 0, workers: 0, ports: 0, protocolEntries: 0, pendingRecovery: 0, timers: 0 };
const sampledBytes = 11796480;
const receipt = { kind: 'released', finalBytes: sampledBytes, growthStopped: true, referencesDropped: true };

function evidence(mode) {
  const events = [{ type: 'memoryRegistered' }, { type: 'allocationConfigured' }, structuredClone(identity)];
  if (mode === 'normal') {
    events.push(
      { type: 'childExit', workerId: identity.workerId, slot: identity.slot, gen: identity.gen, activeChildren: 0, manifestEntries: 0, pendingRecovery: 0 },
      { type: 'quiescent', role: 'primary', activeChildren: 0, manifestEntries: 0, pendingRecovery: 0 },
      { type: 'childrenDrained', activeChildren: 0, manifestEntries: 0, pendingRecovery: 0 },
      { type: 'finalRelease', kind: 'released', finalBytes: sampledBytes },
    );
  } else events.push({ type: 'releaseUnknown', message: '缺少 cooperative quiescence/真实 child exit 证据；terminate 返回不能证明 Memory 已停止 grow' });
  return {
    mode, identity: structuredClone(identity),
    beforeCleanup: { gate: [0, 1, 0, 0], counts: { ...counts, disposed: false, workers: 1, ports: 1, timers: 1 }, joinSettled: false },
    joined: mode === 'normal' ? { type: 'joined', value: 0xA701 ^ 0x5A5A, duplicate: 'WorkerHandle 合同探针无在途句柄' } : undefined,
    joinSettled: true,
    joinOutcome: mode === 'normal' ? { ok: true, value: { type: 'joined', value: 0xA701 ^ 0x5A5A, duplicate: 'WorkerHandle 合同探针无在途句柄' } } : { ok: false, error: 'WASM_POOL_FATAL: executor 已终止' },
    executorEvidence: mode === 'forced' ? { observedBefore: true, destroyed: ['http://127.0.0.1:4179/packages/libos/browser/pal-executor.mjs'], remaining: 0 } : undefined,
    gate: mode === 'normal' ? [1, 1, 1, 1] : mode === 'cleanup-failure' ? [2, 1, 0, 0] : [0, 1, 0, 0],
    drainState: mode === 'normal' ? 'drained' : 'not-requested', sampledBytes, events, counts: structuredClone(counts),
    receipt: mode === 'normal' ? receipt : { kind: 'unknown', message: '缺少 cooperative quiescence/真实 child exit 证据；terminate 返回不能证明 Memory 已停止 grow' },
    engineTerminations: 1,
    failures: mode === 'normal' ? [] : [{
      code: 'WASM_POOL_FATAL',
      message: mode === 'forced' ? '测试端要求强制停止仍被闸门阻塞的执行器' : 'Error: JOIN_LIFECYCLE_CLEANUP_FAILURE_PROBE',
      context: { incomplete: true },
    }],
    anomalies: [],
  };
}

test('R+C normal 只接受真实结果、同代 childExit、关闭与零资源', { timeout: 10000 }, () => {
  assert.doesNotThrow(() => assertJoinLifecycleContract(evidence('normal'), 'normal'));
  for (const mutate of [
    (value) => { value.identity.name = 'stock-game:child:4:3:1'; },
    (value) => { value.beforeCleanup.joinSettled = true; },
    (value) => { value.joinOutcome = { ok: false, error: '伪造失败' }; },
    (value) => { value.joinSettled = false; },
    (value) => { value.events = value.events.filter(event => event.type !== 'childExit'); },
    (value) => { value.counts.workers = 1; },
    (value) => { value.gate = [1, 1, 0, 0]; },
  ]) {
    const value = evidence('normal'); mutate(value);
    assert.throws(() => assertJoinLifecycleContract(value, 'normal'));
  }
});

test('cleanup-failure 必须是真实池 fatal、incomplete 且没有正常退出', { timeout: 10000 }, () => {
  assert.doesNotThrow(() => assertJoinLifecycleContract(evidence('cleanup-failure'), 'cleanup-failure'));
  for (const mutate of [
    (value) => { value.failures[0].code = 'FACADE_BOOTSTRAP_FAILURE'; },
    (value) => { value.failures[0].context.incomplete = false; },
    (value) => { value.events.push({ type: 'childExit', workerId: identity.workerId, slot: identity.slot, gen: identity.gen }); },
    (value) => { value.gate = [1, 1, 1, 1]; },
    (value) => { value.joinSettled = false; },
    (value) => { value.joinOutcome = { ok: true, value: evidence('normal').joined }; },
    (value) => { delete value.joinOutcome; },
  ]) {
    const value = evidence('cleanup-failure'); mutate(value);
    assert.throws(() => assertJoinLifecycleContract(value, 'cleanup-failure'));
  }
});

test('forced 必须保持闸门关闭、无 raw destroy 且不得伪造 join 成功', { timeout: 10000 }, () => {
  assert.doesNotThrow(() => assertJoinLifecycleContract(evidence('forced'), 'forced'));
  for (const mutate of [
    (value) => { value.gate = [1, 1, 1, 1]; },
    (value) => { value.joined = evidence('normal').joined; },
    (value) => { value.joinOutcome = { ok: true, value: evidence('normal').joined }; },
    (value) => { value.joinSettled = false; },
    (value) => { value.executorEvidence.destroyed = []; },
    (value) => { value.executorEvidence.remaining = 1; },
    (value) => { value.failures[0].code = 'JOIN_LIFECYCLE_FIXTURE_FORCED_STOP'; },
    (value) => { value.failures[0].context.incomplete = false; },
  ]) {
    const value = evidence('forced'); mutate(value);
    assert.throws(() => assertJoinLifecycleContract(value, 'forced'));
  }
});
