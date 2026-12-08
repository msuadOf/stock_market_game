import * as glue from './pkg/web_wasm.js';
import { bindFacadeThreadEnvironment, installFacadeSlotLayout } from '../../../apps/web/src/host/engine-clock-env.ts';
import { createFacadeSharedMemory, instantiateFacadeModule } from '../../../apps/web/src/host/facade-wasm-module.ts';
import { createFacadePrimaryHandshake } from '../../../apps/web/src/host/facade-engine-handshake.ts';
import { parseWasmWaitAbortLayout } from '../../../apps/web/src/host/wasm-wait-abort.ts';
import { parseWasmWaitDeathLayout } from '../../../apps/web/src/host/wasm-wait-death.ts';
const trace = new BroadcastChannel('wasm-full-host-fixture');
self.addEventListener('unhandledrejection', event => trace.postMessage({type:'unhandled',message:String(event.reason)}));
let initializedTransport = false;
let initialized = false;
async function initialize(data, controlPort) {
  if (initialized) throw new Error('dataPort init 只允许一次');
  if (data === null || typeof data !== 'object' || Array.isArray(data)
    || data.type !== 'init' || !Object.hasOwn(data, 'setup')) throw new Error('dataPort init 字段无效');
  initialized = true;
  const handshake = createFacadePrimaryHandshake({port:controlPort,onFailure(error) { throw error; }});
  const memory = createFacadeSharedMemory({isolated:self.crossOriginIsolated});
  await handshake.registerMemory(memory); trace.postMessage({type:"memoryAck"});
  bindFacadeThreadEnvironment({memory,role:'primary',postControl:message => handshake.postControl(message)});
  const module = await WebAssembly.compileStreaming(fetch(new URL('./pkg/web_wasm_bg.wasm', import.meta.url)));
  instantiateFacadeModule(glue,module,memory); trace.postMessage({type:"instantiated"});
  const primary = glue.wasm_tombstone_init_primary();
  await handshake.registerDeath(primary); trace.postMessage({type:"deathAck"});
  let waitAbort, waitDeath;
  if (data.runtimeOverride === true) {
    const wait = data.waitSettings;
    if (wait === null || typeof wait !== 'object' || Array.isArray(wait)
      || Object.keys(wait).sort().join(',') !== 'coarseUs,fineUs,quietUs,spinUs'
      || ![wait.spinUs, wait.quietUs, wait.fineUs, wait.coarseUs].every(value => Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff)
      || wait.fineUs === 0 || wait.coarseUs === 0) throw new Error('dataPort init waitSettings 无效');
    if (glue.world_runtime_abi_version() !== 1) throw new Error('不支持的 World ABI 版本');
    glue.init_wasm_wait(wait.spinUs, wait.quietUs, wait.fineUs, wait.coarseUs);
    waitAbort = parseWasmWaitAbortLayout(glue.wasm_wait_abort_layout(), memory);
    waitDeath = parseWasmWaitDeathLayout(glue.wasm_wait_death_layout(), memory);
  }
  glue.facade_slot_init_for_setup(data.setup);
  const layout = glue.facade_slot_layout();
  installFacadeSlotLayout(layout);
  await handshake.configure({module,memory,layout,diagnostics:false}, waitAbort, waitDeath);
  trace.postMessage({type:"configured"});
  setTimeout(() => glue.verification_tombstone_primary_panic(),0);
}
self.onmessage = ({data}) => {
  if (initializedTransport) throw new Error('primary transport 只允许绑定一次');
  if (data === null || typeof data !== 'object' || Array.isArray(data)
    || Object.keys(data).sort().join(',') !== 'controlPort,dataPort,instanceId,type'
    || data.type !== 'bindPrimaryTransport' || !Number.isSafeInteger(data.instanceId) || data.instanceId < 1
    || !(data.controlPort instanceof MessagePort) || !(data.dataPort instanceof MessagePort)) throw new Error('primary transport 字段无效');
  initializedTransport = true;
  data.dataPort.addEventListener('message', event => { void initialize(event.data, data.controlPort); });
  data.dataPort.addEventListener('messageerror', () => { throw new Error('dataPort messageerror'); });
  data.dataPort.start();
};
