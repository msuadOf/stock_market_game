import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertWatchdogEpochContract } from './watchdog-epoch-contract.mjs';

function result(mode, overrides = {}) {
  const words = Array(32).fill(0);
  Object.assign(words, {0:mode, 1:60, 2:0, 16:64, 18:0, 19:1, 20:mode === 12 ? 1 : 2, 21:mode === 12 ? 112 : 0, 22:100, 23:1, 24:0, 25:5000000});
  for (const [index, value] of Object.entries(overrides)) words[Number(index)] = value;
  return {observation:words, children:0, protocolEntries:0, pendingRecovery:0};
}

test('mode12/13 接受真实 epoch send/Drop 证据', {timeout:10000}, () => {
  assertWatchdogEpochContract(result(12), 12);
  assertWatchdogEpochContract(result(13), 13);
});

test('mode12/13 拒绝未 park、未推进 epoch、超时和错误结果', {timeout:10000}, () => {
  for (const mode of [12, 13]) {
    for (const overrides of [{23:0}, {19:0}, {22:5000000}, {16:63}, {18:1,24:1}, {24:64}, {1:50}]) {
      assert.throws(() => assertWatchdogEpochContract(result(mode, overrides), mode));
    }
  }
  assert.throws(() => assertWatchdogEpochContract(result(12, {20:2}), 12));
  assert.throws(() => assertWatchdogEpochContract(result(13, {20:1,21:112}), 13));
  assert.throws(() => assertWatchdogEpochContract({...result(12), children:1}, 12));
});

test('旧布局负控：地址写 word2 且 word24 复制地址必须拒绝', {timeout:10000}, () => {
  for (const mode of [12, 13]) {
    assert.throws(
      () => assertWatchdogEpochContract(result(mode, {2:64, 16:0, 24:64}), mode),
      /epoch 必须是共享内存中的 4B 对齐地址/,
    );
  }
});
