import assert from 'node:assert/strict';
import { test } from 'node:test';

let fixtureId = 0;
async function detached(t, data, panicked = true, dispatch = true) {
  const messages = [];
  let executor;
  class Executor {
    postMessage(message) { if (message.settings) queueMicrotask(() => this.onmessage({ data: { ready: true } })); }
    terminate() {}
  }
  globalThis.self = { postMessage: message => messages.push(message), close() {} };
  globalThis.Worker = class extends Executor { constructor() { super(); executor = this; } };
  globalThis.controlDiagnosticCalls = [];
  globalThis.controlDiagnosticPanicked = panicked;
  t.after(() => {
    delete globalThis.self; delete globalThis.Worker;
    delete globalThis.controlDiagnosticCalls; delete globalThis.controlDiagnosticPanicked;
  });
  await import(`../../../packages/libos/browser/pal-control.mjs?diagnostic-${++fixtureId}`);
  const { port1 } = new MessageChannel();
  const settings = { width: 1, lifecycle: new Int32Array(new SharedArrayBuffer(4)), adapter: new URL('./control-diagnostic-adapter.mjs', import.meta.url).href };
  await self.onmessage({ data: { settings, port: port1 } });
  for (let attempt = 0; !messages.some(message => message.ready) && attempt < 20; attempt++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(messages.some(message => message.ready));
  if (dispatch) port1.dispatchEvent(new MessageEvent('message', { data: { type: 'spawn', token: 17, name: 'probe' } }));
  if (dispatch) executor.onmessage({ data: { sequence: 1, token: 17, ...data } });
  else executor.onerror({ message: 'idle executor failed' });
  return messages.at(-1);
}

test('无人接收 done panic 保留身份、sentinel 和 payload', { timeout: 10000 }, async t => {
  const result = await detached(t, { done: true, panicMessage: '真实 Worker panic 消息', panicMessageTruncated: false });
  assert.match(result.fatal, /WASM_POOL_FATAL/);
  assert.match(result.fatal, /executor worker=1 slot=0 gen=1 token=17/);
  assert.match(result.fatal, /真实 Worker panic 消息/);
  assert.equal(result.signalDeath, true);
});

test('无人接收 abort panic 的 error 回执保留身份和 payload', { timeout: 10000 }, async t => {
  const result = await detached(t, { error: 'RuntimeError: unreachable', stage: 'entry', panicMessage: '真实 Worker panic 消息' });
  assert.match(result.fatal, /executor worker=1 slot=0 gen=1 token=17/);
  assert.match(result.fatal, /真实 Worker panic 消息/);
  assert.equal(result.signalDeath, true);
});

test('空闲 executor 故障保持原 fatal，不伪造 detached 身份', { timeout: 10000 }, async t => {
  const result = await detached(t, {}, false, false);
  assert.deepEqual(result, { fatal: 'idle executor failed' });
});

test('无人接收 hard trap 明确分类且不伪造 panic', { timeout: 10000 }, async t => {
  const result = await detached(t, { error: 'RuntimeError: unreachable', stage: 'entry' }, false);
  assert.match(result.fatal, /hard trap/);
  assert.doesNotMatch(result.fatal, /真实 Worker panic 消息|panic tombstone/);
  assert.equal(result.signalDeath, undefined);
});
