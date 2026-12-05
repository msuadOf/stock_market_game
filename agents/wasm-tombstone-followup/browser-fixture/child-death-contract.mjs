import assert from 'node:assert/strict';

const panicMessages = Object.freeze({ 0: '真实 Worker panic 消息', 1: '动态 payload' });

function diagnostic(result) {
  const pending = result.events.find(event => event.type === 'failure-pending');
  assert.ok(pending, '无人接收的死亡必须先通知 failurePending');
  assert.equal(pending.failure?.code, 'WASM_POOL_FATAL');
  assert.equal(result.failure?.context?.incomplete, true);
  return pending.failure.message;
}

export function assertChildDeathContract(result, mode) {
  const message = diagnostic(result);
  const joinFailure = result.events.find(event => event.type === 'join-failed');
  assert.ok(joinFailure, '死亡观察必须返回明确 join 失败');
  assert.ok(result.events.some(event => event.type === 'ready'), '必须真实初始化共享 WASM');
  assert.match(message, /executor worker=\d+ slot=\d+ gen=\d+ token=\d+/,
    'detached fatal 必须保留真实 executor worker/slot/gen 身份与真实 token');
  if (mode === 2) {
    assert.match(message, /hard trap/, 'hard trap 必须在最终诊断中明确区分');
    for (const sentinel of [...Object.values(panicMessages), 'panic tombstone']) {
      assert.ok(!message.includes(sentinel), 'hard trap 不得伪造 panic 消息或 tombstone');
    }
    assert.match(joinFailure.message, /FACADE_DEAD_HARDTRAP/);
    assert.ok(!result.events.some(event => event.type === 'death-wake' && event.value === 'ok'),
      'hard trap 不得伪造 panic 唤醒');
    return;
  }
  assert.match(message, /panic/, 'detached panic 必须明确分类');
  assert.ok(message.includes(panicMessages[mode]), 'detached panic 必须保留真实 panic payload');
  assert.match(joinFailure.message, /FACADE_DEAD_PANIC/);
  const wake = result.events.find(event => event.type === 'death-wake' && event.value === 'ok' && event.word === 1);
  assert.ok(wake, 'panic 必须唤醒已入队的 death waiter');
  assert.ok(result.events.indexOf(result.events.find(event => event.type === 'failure-pending')) < result.events.indexOf(wake),
    'WASM_POOL_FATAL 必须先于 DEAD 唤醒');
}
