import assert from 'node:assert/strict';

export function assertWatchdogEpochContract(result, mode) {
  assert.equal(result.observation.length, 32, 'watchdog-contract 必须读取完整 32 words');
  const [reportedMode, stage, , , , , , , , , , , , , , , epochAddress, , before, after, kind, value, elapsedUs, waiters, epochAtWaiter, deadlineUs] = result.observation;
  assert.equal(reportedMode, mode);
  assert.equal(stage, 60);
  assert.ok(epochAddress > 0 && epochAddress % 4 === 0, 'epoch 必须是共享内存中的 4B 对齐地址');
  assert.equal(before, 0);
  assert.equal(after, 1);
  assert.ok(waiters > 0, '必须观测到共享 epoch 上的真实 waiter');
  assert.equal(epochAtWaiter, before, 'word24 必须记录 waiter 观测时的 epoch，而非 epoch 地址');
  assert.equal(deadlineUs, 5_000_000);
  assert.ok(elapsedUs > 0 && elapsedUs < 5_000_000, 'send/Drop 必须在 5s 相位限前唤醒');
  if (mode === 12) {
    assert.equal(kind, 1);
    assert.equal(value, 112);
  } else {
    assert.equal(mode, 13);
    assert.equal(kind, 2);
    assert.equal(value, 0);
  }
  assert.equal(result.children, 0);
  assert.equal(result.protocolEntries, 0);
  assert.equal(result.pendingRecovery, 0);
}
