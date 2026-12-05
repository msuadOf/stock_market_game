import assert from 'node:assert/strict';
import { test } from 'node:test';

let fixtureId = 0;
async function receipt(t, overrides = {}) {
  const messages = [];
  globalThis.self = { postMessage: message => messages.push(message), close() {} };
  t.after(() => { delete globalThis.self; });
  await import(`../../../packages/libos/browser/pal-executor.mjs?diagnostic-${++fixtureId}`);
  const settings = {
    adapter: new URL('./executor-diagnostic-adapter.mjs', import.meta.url).href,
    memory: new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }),
    panicMessage: '真实 Worker panic 消息', ...overrides,
  };
  await self.onmessage({ data: { settings } });
  await self.onmessage({ data: { job: { token: 17, stack: 65536, name: 'probe' }, sequence: 9 } });
  return messages.at(-1);
}

test('executor 将 panic payload 随最终成功回执传给 Control', { timeout: 10000 }, async t => {
  assert.deepEqual(await receipt(t), {
    done: true, token: 17, sequence: 9, panicMessage: '真实 Worker panic 消息', panicMessageTruncated: false,
  });
});

test('executor 的 error 回执也保留 panic payload', { timeout: 10000 }, async t => {
  const result = await receipt(t, { trap: true });
  assert.equal(result.error, 'Error: RuntimeError: unreachable');
  assert.equal(result.panicMessage, '真实 Worker panic 消息');
});

test('hard trap 不伪造 panic 诊断', { timeout: 10000 }, async t => {
  const result = await receipt(t, { trap: true, panicMessage: undefined });
  assert.equal(result.panicMessage, undefined);
  assert.equal(result.panicMessageTruncated, undefined);
});
