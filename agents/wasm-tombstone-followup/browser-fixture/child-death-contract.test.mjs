import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertChildDeathContract } from './child-death-contract.mjs';

function evidence(mode) {
  const message = mode === 2
    ? 'WASM_POOL_FATAL: executor worker=3 slot=2 gen=1 token=9001；hard trap: RuntimeError: unreachable'
    : `WASM_POOL_FATAL: executor worker=3 slot=2 gen=1 token=9001；panic: ${mode === 0 ? '真实 Worker panic 消息' : '动态 payload'}`;
  const events = [
    { type: 'ready' },
    { type: 'failure-pending', failure: { code: 'WASM_POOL_FATAL', context: { incomplete: true }, message } },
    { type: 'join-failed', message: mode === 2 ? 'FACADE_DEAD_HARDTRAP' : 'FACADE_DEAD_PANIC' },
  ];
  if (mode !== 2) events.push({ type: 'death-wake', value: 'ok', word: 1 });
  return { failure: { context: { incomplete: true } }, events };
}

test('detached panic 接受真实 payload 与 executor 身份', { timeout: 10000 }, () => {
  for (const mode of [0, 1]) assert.doesNotThrow(() => assertChildDeathContract(evidence(mode), mode));
});

test('hard trap 明确分类且不携带 panic 消息', { timeout: 10000 }, () => {
  assert.doesNotThrow(() => assertChildDeathContract(evidence(2), 2));
});

test('消息丢失或被通用 pool fatal 替换时拒绝通过', { timeout: 10000 }, () => {
  for (const mode of [0, 1, 2]) {
    const missing = evidence(mode);
    missing.events[1].failure.message = 'WASM_POOL_FATAL';
    assert.throws(() => assertChildDeathContract(missing, mode), /真实 executor|executor worker|hard trap/);
    const replaced = evidence(mode);
    replaced.events[1].failure.message = mode === 2 ? replaced.events[1].failure.message.replace('hard trap', 'panic: 真实 Worker panic 消息') : replaced.events[1].failure.message.replace(/真实 Worker panic 消息|动态 payload/, '别的错误');
    assert.throws(() => assertChildDeathContract(replaced, mode), /panic|hard trap/);
  }
});

test('detached fatal 的 token 缺失或替换时拒绝通过', { timeout: 10000 }, () => {
  for (const mode of [0, 1, 2]) {
    const missing = evidence(mode);
    missing.events[1].failure.message = missing.events[1].failure.message.replace(' token=9001', '');
    assert.throws(() => assertChildDeathContract(missing, mode), /真实 token/);
    const replaced = evidence(mode);
    replaced.events[1].failure.message = replaced.events[1].failure.message.replace('token=9001', 'token=replaced');
    assert.throws(() => assertChildDeathContract(replaced, mode), /真实 token/);
  }
});

test('伪造 hard trap panic tombstone 不能通过负控', { timeout: 10000 }, () => {
  const fake = evidence(2);
  fake.events[1].failure.message += '；panic tombstone: 真实 Worker panic 消息';
  assert.throws(() => assertChildDeathContract(fake, 2), /不得伪造 panic 消息或 tombstone/);
});
