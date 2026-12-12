import { createPrimarySupervisor } from '../../../packages/libos/browser/primary-supervisor.ts';
import { parseHostFailure } from '../../../apps/web/src/host/protocol-failure.ts';
const params = new URLSearchParams(location.search);
const mode = Number(params.get('mode'));
const pending = params.get('pending') === '1';
const fixture = params.get('fixture') ?? 'child-death';
const results = { events: [] as unknown[], failure: undefined as unknown };
Object.assign(window, { results });
const engine = new Worker(new URL('./engine.ts', import.meta.url), {type:'module'});
engine.addEventListener('error', event => console.error('primary Worker 加载失败', event.message, event.filename, event.lineno, event.error));
const supervisor = createPrimarySupervisor({
  parseHostFailure,
  workerNamePrefix: 'stock-game',
  poolWidth: () => Math.min(4, navigator.hardwareConcurrency),
  poolAdapter: () => new URL(`/assets/libos-pool.mjs?mode=${mode}&fixture=${encodeURIComponent(fixture)}`, self.location.origin).href,
  primary: engine,
  createChildWorker: () => {
    if (fixture === 'deferred-lifecycle' && mode === 4) throw new Error('LIBOS_RECLAIMER_SPAWN_DENIED_PROBE');
    return new Worker(new URL('./child.ts', import.meta.url), {type:'module'});
  },
  onFatalFailure(failure) { results.failure = failure; },
  onFailurePending(failure) { results.events.push({type:'failure-pending', failure}); supervisor.beginShutdown(performance.now() + 300); },
  onSpawnFailure(failure) { results.events.push({spawnFailure:failure}); },
  onLifecycleObservation(event) {
    if (fixture === 'deferred-drop' || fixture === 'deferred-lifecycle') results.events.push(event);
  },
  reportError(error) { results.events.push({reportError:String(error)}); },
});
engine.addEventListener('message', event => {
  if (event.data.type === 'ready') {
    if (event.data.poolReady !== true) throw new Error('primary 在 R+C 池 ready 前发送了 ready');
    const {memory,waitDeath} = supervisor.getSubstrate();
    if (waitDeath === undefined) throw new Error('primary ready 缺少 DEAD 布局');
    if (fixture !== 'child-death') {
      results.events.push({type:'ready',poolReady:true});
      engine.postMessage({type:'go'});
      return;
    }
    const word = new Int32Array(memory.buffer, waitDeath.address, 1);
    const waiting = Atomics.waitAsync(word, 0, 0, 5000);
    if (!waiting.async) throw new Error('必须先进入 death futex 等待');
    void waiting.value.then(value => results.events.push({type:'death-wake', value, word:Atomics.load(word, 0)}));
    results.events.push({type:'ready',waitDeath});
    engine.postMessage({type:'go'});
  } else if (fixture === 'watchdog-contract' && (mode === 12 || mode === 13) && event.data.type === 'watchdog-wait-prepared') {
    const {memory} = supervisor.getSubstrate();
    const words = new Uint32Array(memory.buffer, event.data.address, 32);
    const waiterCount = new Function('view','index','return %AtomicsNumWaitersForTesting(view,index)') as (view:Int32Array,index:number)=>number;
    void (async () => {
      try {
        const deadline = performance.now() + 2000;
        while (Atomics.load(words, 1) !== 50) {
          if (performance.now() >= deadline) throw new Error('等待 coordinator epoch stage50 超时');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        const epochWords = new Int32Array(memory.buffer, Atomics.load(words, 16), 1);
        while (waiterCount(epochWords, 0) === 0) {
          if (performance.now() >= deadline) {
            console.error('watchdog epoch waiter 缺失', JSON.stringify({mode,address:event.data.address,epochAddress:Atomics.load(words,16),stage:Atomics.load(words,1),waiter:waiterCount(epochWords,0)}));
            throw new Error('CoordinatorReceiver 未在共享 epoch 上 park');
          }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        Atomics.store(words, 23, waiterCount(epochWords, 0));
        Atomics.store(words, 24, Atomics.load(epochWords, 0));
        Atomics.store(words, 17, 1);
      } catch (error) {
        Atomics.store(words, 23, 0);
        Atomics.store(words, 17, 2);
        results.events.push({type:'verification-error',message:String(error)});
      }
    })();
  } else if (fixture === 'deferred-lifecycle' && mode === 3 && event.data.type === 'deferred-fault-armed') {
    results.events.push(event.data, {type:'deferred-fault-trigger'});
    engine.postMessage({type:'deferred-fault-go'});
  } else if (event.data.type === 'verification-result') {
    void (async () => {
      try {
        // 合同已关闭提交端；先关闭 R+C 池，再等待执行器真实退出回执。
        supervisor.markQuiescent(engine);
        await supervisor.waitForChildrenExit(performance.now() + 2000);
        const {children, protocolEntries, pendingRecovery} = supervisor.snapshot();
        if (fixture === 'deferred-drop' || fixture === 'deferred-lifecycle') {
          results.events.push({...event.data, children, protocolEntries, pendingRecovery});
        } else {
          const {memory} = supervisor.getSubstrate();
          const length = fixture === 'world-stop' ? 16 : fixture === 'watchdog-contract' ? 32 : 4;
          const words = new Uint32Array(memory.buffer, event.data.address, length);
          const observation = Array.from(words, (_, index) => Atomics.load(words, index));
          results.events.push({...event.data, observation, children, protocolEntries, pendingRecovery});
        }
      } catch (error) {
        results.events.push({type:'verification-error',message:String(error)});
      }
    })();
  } else {
    if (fixture === 'watchdog-contract' && event.data.type === 'verification-error' && typeof event.data.address === 'number') {
      const {memory} = supervisor.getSubstrate();
      const words = new Uint32Array(memory.buffer, event.data.address, 32);
      results.events.push({...event.data, observation:Array.from(words, (_, index) => Atomics.load(words, index))});
    } else results.events.push(event.data);
  }
});
supervisor.bootstrapPrimary({type:'start',mode,fixture});
