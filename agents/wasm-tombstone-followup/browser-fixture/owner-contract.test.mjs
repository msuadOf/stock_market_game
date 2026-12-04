import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertOwnerContract } from './owner-contract.mjs';

function evidence() {
  return { events: [
    { type: 'fixtureNativeError', name: 'stock-game:1:engine', message: '', filename: '', lineno: 0, colno: 0 },
    { type: 'failurePending' },
    { type: 'fixtureTermination', name: 'stock-game:1:engine' },
    { type: 'failure', failure: {
      code: 'WASM_WORKER_SCRIPT', where: 'worker-host', message: 'WASM Worker 脚本加载或执行失败：Worker error',
      cause: { message: 'Worker error', name: 'Error' },
      context: { records: [{ identity: { workerId: 0, role: 'primary' }, tombstone: {
        state: 'live', kind: 'panic', phase: 0, message: 'WASM_PRIMARY_TOMBSTONE_PROBE', truncated: false,
      } }] },
    } },
    { type: 'terminal', release: { kind: 'unknown' } },
  ] };
}

test('owner 接受无 message 的真实 ErrorEvent 与结构化 primary 脚本失败', { timeout: 10000 }, () => {
  assert.doesNotThrow(() => assertOwnerContract(evidence()));
});

test('owner 接受 DEAD 先到且 subsequentFailures 保留真实脚本失败的竞态', { timeout: 10000 }, () => {
  const value = evidence();
  const failure = value.events.find(event => event.type === 'failure').failure;
  const script = { code: 'WASM_WORKER_SCRIPT', where: 'worker-host', cause: { name: 'Error', message: 'Uncaught PanicError' } };
  failure.context.subsequentFailures = [script];
  failure.code = 'WASM_WORKER_DEATH';
  failure.where = 'primary-supervisor.death';
  delete failure.cause;
  assert.doesNotThrow(() => assertOwnerContract(value));
  delete failure.context.subsequentFailures;
  assert.throws(() => assertOwnerContract(value));
});

test('owner 拒绝缺失错误、错误类型、缺失 live tombstone 或终态证据', { timeout: 10000 }, () => {
  for (const mutate of [
    value => { value.events = value.events.filter(event => event.type !== 'fixtureNativeError'); },
    value => { value.events.find(event => event.type === 'failure').failure.code = 'WASM_POOL_FATAL'; },
    value => { value.events.find(event => event.type === 'failure').failure.context.records = []; },
    value => { value.events = value.events.filter(event => event.type !== 'failurePending'); },
    value => { value.events = value.events.filter(event => event.type !== 'fixtureTermination'); },
    value => { value.events = value.events.filter(event => event.type !== 'terminal'); },
  ]) {
    const value = evidence();
    mutate(value);
    assert.throws(() => assertOwnerContract(value));
  }
});
