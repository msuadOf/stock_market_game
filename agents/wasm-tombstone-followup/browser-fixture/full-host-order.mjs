import assert from 'node:assert/strict';

export function validateFullHostFailureOrder(events) {
  assert.ok(Array.isArray(events), 'full-host 事件必须是数组');
  const indices = ['failurePending', 'failure', 'terminal'].map(type => {
    const index = events.findIndex(event => event?.type === type);
    assert.notEqual(index, -1, `full-host 事件序列缺失 ${type}`);
    return index;
  });
  const [failurePendingIndex, failureIndex, terminalIndex] = indices;
  assert.ok(failurePendingIndex < failureIndex && failureIndex < terminalIndex,
    `full-host 事件顺序错误：failurePending(${failurePendingIndex}) < failure(${failureIndex}) < terminal(${terminalIndex})`);
  assert.equal(events[terminalIndex].release?.kind, 'unknown',
    `full-host terminal(${terminalIndex}) 的 release.kind 必须是 unknown`);
  return { failurePendingIndex, failureIndex, terminalIndex };
}
