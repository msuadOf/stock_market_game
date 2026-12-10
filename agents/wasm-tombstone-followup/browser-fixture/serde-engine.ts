import * as glue from './pkg/web_wasm.js';
import { bindFacadeThreadEnvironment, installFacadeSlotLayout } from '../../../apps/web/src/host/engine-clock-env.ts';
import { createFacadeSharedMemory, instantiateFacadeModule } from '../../../apps/web/src/host/facade-wasm-module.ts';
import { createFacadePrimaryHandshake } from '../../../apps/web/src/host/facade-engine-handshake.ts';
import { parseWasmWaitAbortLayout } from '../../../apps/web/src/host/wasm-wait-abort.ts';
import { parseWasmWaitDeathLayout } from '../../../apps/web/src/host/wasm-wait-death.ts';

type SerdeGlue = typeof glue & {
  js_serde_wasm_test_count(): number;
  js_serde_wasm_test_name(index: number): string;
  run_js_serde_wasm_test(index: number): void;
};
const serde = glue as SerdeGlue;
const channel = new BroadcastChannel('wasm-serde-fixture');
let instanceId = 0;
let dataPort: MessagePort | undefined;
let handshake: ReturnType<typeof createFacadePrimaryHandshake> | undefined;
let configured = false;
let initialized = false;
let commandReceived = false;
let quiescent = false;

function report(error: unknown): void {
  const detail = error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack }
    : { name: 'NonError', message: String(error) };
  channel.postMessage({ type: 'fixtureError', instanceId, error: detail });
  self.reportError(error);
}
function describe(error: unknown): unknown {
  return error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack }
    : { type: 'JsValue', message: String(error) };
}
self.addEventListener('unhandledrejection', event => report(event.reason));

async function initialize(data: unknown): Promise<void> {
  if (initialized) throw new Error('serde primary init 只允许一次');
  initialized = true;
  if (data === null || typeof data !== 'object' || Array.isArray(data)
    || !Object.hasOwn(data, 'type') || !Object.hasOwn(data, 'instanceId') || !Object.hasOwn(data, 'setup')) {
    throw new Error('serde primary init 字段无效');
  }
  const init = data as Record<string, unknown>;
  if (init.type !== 'init' || init.instanceId !== instanceId) throw new Error('serde primary init 身份无效');
  const port = dataPort;
  if (port === undefined || handshake === undefined) throw new Error('serde primary transport 尚未绑定');
  const memory = createFacadeSharedMemory({ isolated: self.crossOriginIsolated });
  await handshake.registerMemory(memory);
  bindFacadeThreadEnvironment({ memory, role: 'primary', postControl: message => handshake!.postControl(message) });
  const module = await WebAssembly.compileStreaming(fetch(new URL('./pkg/web_wasm_bg.wasm', import.meta.url)));
  instantiateFacadeModule(glue,module,memory);
  const primary = glue.wasm_tombstone_init_primary();
  await handshake.registerDeath(primary);
  if (glue.world_runtime_abi_version() !== 1) throw new Error('不支持的 World ABI 版本');
  glue.init_wasm_wait(0, 0, 100, 1000);
  const waitAbort = parseWasmWaitAbortLayout(glue.wasm_wait_abort_layout(), memory);
  const waitDeath = parseWasmWaitDeathLayout(glue.wasm_wait_death_layout(), memory);
  glue.facade_slot_init_for_setup(init.setup);
  const layout = glue.facade_slot_layout();
  installFacadeSlotLayout(layout);
  await handshake.configure({ module, memory, layout, diagnostics: false }, waitAbort, waitDeath);
  handshake.assertPoolConfigured();
  configured = true;
}
function execute(message: unknown): void {
  if (!configured || handshake === undefined) throw new Error('serde primary 尚未 configured');
  if (commandReceived) throw new Error('serde primary 每个实例只允许一个页面命令');
  if (message === null || typeof message !== 'object' || Array.isArray(message)) throw new Error('serde 页面命令无效');
  const command = message as Record<string, unknown>;
  if (command.instanceId !== instanceId || typeof command.type !== 'string') throw new Error('serde 页面命令身份或字段无效');
  const index = command.index;
  if (command.type === 'discover') {
    if (Object.keys(command).sort().join(',') !== 'instanceId,type') throw new Error('serde discover 不得携带额外字段');
    commandReceived = true;
    const count = serde.js_serde_wasm_test_count();
    const names = Array.from({ length: count }, (_, position) => serde.js_serde_wasm_test_name(position));
    channel.postMessage({ type: 'inventory', instanceId, count, names });
    return;
  }
  if (command.type !== 'run' || Object.keys(command).sort().join(',') !== 'index,instanceId,type'
    || !Number.isSafeInteger(index) || Number(index) < 0) throw new Error('serde run index 或字段无效');
  commandReceived = true;
  const testIndex = Number(index);
  const name = serde.js_serde_wasm_test_name(testIndex);
  channel.postMessage({ type: 'start', instanceId, index: testIndex, name });
  try {
    serde.run_js_serde_wasm_test(testIndex);
    channel.postMessage({ type: 'pass', instanceId, index: testIndex, name });
  } catch (error) {
    channel.postMessage({ type: 'fail', instanceId, index: testIndex, name, error: describe(error) });
  }
}
channel.addEventListener('message', event => {
  try { execute(event.data); } catch (error) { report(error); }
});

self.onmessage = ({ data }) => {
  try {
    if (dataPort !== undefined) throw new Error('serde primary transport 只允许绑定一次');
    if (data === null || typeof data !== 'object' || Array.isArray(data)
      || Object.keys(data).sort().join(',') !== 'controlPort,dataPort,instanceId,type'
      || data.type !== 'bindPrimaryTransport' || !Number.isSafeInteger(data.instanceId) || data.instanceId < 1
      || !(data.controlPort instanceof MessagePort) || !(data.dataPort instanceof MessagePort)) throw new Error('serde primary transport 字段无效');
    instanceId = data.instanceId;
    const boundDataPort = data.dataPort;
    const boundHandshake = createFacadePrimaryHandshake({ port: data.controlPort, onFailure: report });
    dataPort = boundDataPort;
    handshake = boundHandshake;
    boundDataPort.addEventListener('message', (event: MessageEvent<unknown>) => {
      const message = event.data as Record<string, unknown> | null;
      try {
        if (message === null || typeof message !== 'object' || Array.isArray(message)
          || message.instanceId !== instanceId) throw new Error('serde primary 页面消息无效');
        if (message.type === 'init') { void initialize(message).catch(report); return; }
        if (message.type !== 'shutdown' || !configured || quiescent
          || Object.keys(message).sort().join(',') !== 'instanceId,type') throw new Error('serde primary shutdown 阶段无效');
        quiescent = true;
        self.postMessage({ type: 'engineLifecycle', instanceId, state: 'quiescent' });
        boundHandshake.dispose();
        channel.close();
      } catch (error) { report(error); }
    });
    boundDataPort.addEventListener('messageerror', () => report(new Error('serde primary dataPort messageerror')));
    boundDataPort.start();
  } catch (error) { report(error); }
};
