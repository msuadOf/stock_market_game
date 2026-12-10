import { DEFAULT_SETUP } from '../../../apps/web/src/config/defaults.ts';

const params = new URLSearchParams(location.search);
const command = params.get('command');
const index = params.get('index');
if (command !== 'discover' && command !== 'run') throw new Error('serde 页面 command 必须为 discover 或 run');
if (command === 'run' && (index === null || !/^(0|[1-9][0-9]*)$/.test(index))) throw new Error('serde 页面 run index 无效');
const instanceId = 1;
const events: unknown[] = [];
let result: unknown;
let failure: unknown;
let configured = false;
let commandSent = false;
let shuttingDown = false;
let resolveDone: (value: unknown) => void;
let rejectDone: (reason: unknown) => void;
const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
Object.assign(window, { serdeFixture: { events, get result() { return result; }, get failure() { return failure; } }, serdeFixtureDone: done });
const status = document.querySelector<HTMLPreElement>('#status');
const errorOutput = document.querySelector<HTMLOutputElement>('#error');
if (status === null || errorOutput === null) throw new Error('serde 页面缺少状态节点');
const statusElement = status;
const errorElement = errorOutput;
function display(error: unknown): void {
  failure = error;
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  errorElement.hidden = false;
  errorElement.textContent = message;
  statusElement.textContent = `失败：${message}`;
}
function record(value: unknown): void { events.push(value); }

const control = new Worker(new URL('./serde-control.ts', import.meta.url), { type: 'module', name: `serde:${instanceId}:control` });
const data = new MessageChannel();
const channel = new BroadcastChannel('wasm-serde-fixture');
function beginShutdown(): void {
  if (shuttingDown) return;
  if (!configured) throw new Error('serde 页面在 configured 前关停');
  shuttingDown = true;
  control.postMessage({ type: 'beginShutdown', instanceId, deadline: performance.timeOrigin + performance.now() + 6000 });
  data.port1.postMessage({ type: 'shutdown', instanceId });
}
function reject(error: unknown): void {
  if (failure !== undefined) return;
  display(error);
  rejectDone(error);
}
control.addEventListener('error', event => {
  record({ type: 'controlError', message: event.message, filename: event.filename, lineno: event.lineno, colno: event.colno });
  reject(new Error(`serde control Worker 错误：${event.message}`));
});
control.addEventListener('messageerror', () => reject(new Error('serde control Worker messageerror')));
control.addEventListener('message', event => {
  const message = event.data;
  record(message);
  if (message.type === 'configured' && message.instanceId === instanceId) {
    if (configured) { reject(new Error('serde configured 重复')); return; }
    configured = true;
    if (!commandSent) {
      commandSent = true;
      channel.postMessage(command === 'discover'
        ? { type: 'discover', instanceId }
        : { type: 'run', instanceId, index: Number(index) });
    }
    return;
  }
  if (message.type === 'failure' || message.type === 'failurePending' || message.type === 'spawnFailure') {
    reject(new Error(`serde control 故障：${JSON.stringify(message)}`));
    return;
  }
  if (message.type === 'terminal' && message.instanceId === instanceId) {
    const release = message.release;
    if (release?.kind !== 'released' || release.growthStopped !== true || release.referencesDropped !== true
      || !Number.isSafeInteger(release.finalBytes) || release.finalBytes <= 0) {
      reject(new Error(`serde 未取得正常 final release：${JSON.stringify(release)}`));
      return;
    }
    if (result === undefined) { reject(new Error('serde 在测试结果前 terminal')); return; }
    result = { ...(result as object), release };
    statusElement.textContent = `通过：${command === 'discover' ? '发现测试' : String(index)}；finalBytes=${release.finalBytes}`;
    resolveDone(result);
    channel.close();
    data.port1.close();
    control.terminate();
  }
});
channel.addEventListener('message', event => {
  const message = event.data;
  if (message?.instanceId !== instanceId) return;
  record(message);
  try {
    if (message.type === 'fixtureError') { reject(new Error(`serde primary 故障：${JSON.stringify(message.error)}`)); return; }
    if (message.type === 'inventory' && command === 'discover') result = { count: message.count, names: message.names };
    else if (message.type === 'start' && command === 'run' && message.index === Number(index)) result = { index: message.index, name: message.name };
    else if (message.type === 'pass' && command === 'run' && message.index === Number(index) && message.name === (result as { name?: unknown })?.name) {
      result = { ...(result as object), status: 'pass' };
    } else if (message.type === 'fail' && command === 'run' && message.index === Number(index)) {
      result = { index: message.index, name: message.name, status: 'fail', error: message.error };
    } else { reject(new Error(`serde primary 返回未知或不匹配消息：${JSON.stringify(message)}`)); return; }
    if (message.type === 'inventory' || message.type === 'pass' || message.type === 'fail') beginShutdown();
  } catch (error) { reject(error); }
});
channel.addEventListener('messageerror', () => reject(new Error('serde fixture BroadcastChannel messageerror')));
control.postMessage({ type: 'start', instanceId, runtimeOverride: true, dataPort: data.port2 }, [data.port2]);
data.port1.postMessage({ type: 'init', instanceId, setup: DEFAULT_SETUP });
