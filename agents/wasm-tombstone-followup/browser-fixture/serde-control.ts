import { createEngineControlOwner } from '../../../apps/web/src/host/engine-control-owner.ts';
const observations = new BroadcastChannel('wasm-serde-control');
function owned(url: URL, name: string): Worker {
  const worker = new Worker(url, { type: 'module', name });
  worker.addEventListener('error', event => observations.postMessage({ type: 'nativeError', name,
    message: event.message, filename: event.filename, lineno: event.lineno, colno: event.colno }));
  worker.addEventListener('messageerror', () => observations.postMessage({ type: 'nativeMessageError', name }));
  return worker;
}
createEngineControlOwner({
  createEngineWorker: name => owned(new URL('./serde-engine.ts', import.meta.url), name),
  createChildWorker: name => owned(new URL('./child.ts', import.meta.url), name),
  createPublisherWorker() { throw new Error('serde fixture 不创建 publisher'); },
  createIngressWorker() { throw new Error('serde fixture 不创建 ingress'); },
  createChannel: () => new MessageChannel(),
  postMessage(value, transfer) { observations.postMessage(value); self.postMessage(value, { transfer }); },
  addMessageListener: listener => self.addEventListener('message', listener),
  reportError(error) { self.reportError(error); },
});
