import assert from 'node:assert/strict';

export function assertOwnerContract(result) {
  const events = result?.events;
  assert.ok(Array.isArray(events), 'owner 必须记录事件');
  assert.ok(events.some(event => event?.type === 'fixtureNativeError' && event.name === 'stock-game:1:engine'),
    '必须观察 primary Worker 的真实 ErrorEvent，不要求 message 非空');
  assert.ok(events.some(event => event?.type === 'failurePending'), 'primary 死亡必须先通知 failurePending');
  assert.ok(events.some(event => event?.type === 'fixtureTermination' && event.name === 'stock-game:1:engine'),
    'owner 必须终止 primary Worker');
  const failure = events.find(event => event?.type === 'failure');
  assert.ok(failure, 'owner 必须向 host 交付最终故障');
  const detail = failure.failure;
  const workerFailure = detail?.code === 'WASM_WORKER_DEATH' ? detail :
    detail?.code === 'WASM_WORKER_SCRIPT' ? detail : undefined;
  assert.ok(workerFailure, '必须是 primary Worker 死亡或脚本/执行失败的真实故障类型');
  assert.equal(workerFailure.where, workerFailure.code === 'WASM_WORKER_DEATH' ? 'primary-supervisor.death' : 'worker-host',
    '最终故障必须来自对应的宿主 death 或 Worker error 处理路径');
  assert.ok(workerFailure.cause === undefined || workerFailure.cause && typeof workerFailure.cause === 'object',
    '结构化 cause 不得降级为标量');
  if (workerFailure.code === 'WASM_WORKER_SCRIPT') {
    assert.ok(workerFailure.cause && typeof workerFailure.cause === 'object', '脚本失败必须保留结构化 cause');
  } else {
    const scriptFailure = detail.context?.subsequentFailures?.find(entry => entry.code === 'WASM_WORKER_SCRIPT');
    assert.equal(scriptFailure?.where, 'worker-host', 'DEAD 先到时必须保留真实 Worker error 结构化 failure');
    assert.ok(scriptFailure.cause && typeof scriptFailure.cause === 'object', 'Worker error 必须保留结构化 cause');
  }
  const record = detail.context?.records?.find(entry => entry.identity?.workerId === 0);
  assert.equal(record?.identity.role, 'primary');
  assert.deepEqual(record.tombstone, {
    state: 'live', kind: 'panic', phase: 0,
    message: 'WASM_PRIMARY_TOMBSTONE_PROBE', truncated: false,
  }, '故障记录必须保留 primary live tombstone 与 sentinel');
  assert.ok(events.some(event => event?.type === 'terminal' && event.release?.kind === 'unknown'),
    '未证明静止时必须报告 unknown');
}
