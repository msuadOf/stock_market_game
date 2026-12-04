import { defineConfig } from '../../../apps/web/node_modules/vite/dist/node/index.js';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { productAdapter } from '../../../packages/libos/tools/pal-instance-glue.mjs';
export default defineConfig({
  plugins: [{
    name: 'verification-pool-adapter',
    configureServer(server) {
      server.middlewares.use('/assets/libos-pool.mjs', async (request, response) => {
        const query = new URL(request.url, 'http://fixture.invalid').searchParams;
        const mode = query.get('mode');
        const fixture = query.get('fixture');
        const deferredSpawnFailure = mode === '4' && fixture === 'deferred-lifecycle';
        try {
          const source = await readFile('agents/wasm-tombstone-followup/browser-fixture/pkg/web_wasm.js', 'utf8');
          response.setHeader('Content-Type', 'text/javascript');
          // 当前 bindings 额外导出内部 wasm；池 adapter 只需要锁定初始化入口。
          const bindings = source.replace(/export \{ wasm as __wasm \};?/, '');
          function replaceOnce(value, search, replacement, code) {
            const index = value.indexOf(search);
            if (index < 0 || index !== value.lastIndexOf(search)) throw new Error(code);
            return value.slice(0, index) + replacement + value.slice(index + search.length);
          }
          const product = replaceOnce(productAdapter(bindings),
            'export function instantiate({ module, memory }, imports, stack = 1024 * 1024) {',
            `let joinGateAddress = 0;
if (${JSON.stringify(mode?.startsWith("join-lifecycle-"))}) {
  const gateChannel = new BroadcastChannel(${JSON.stringify(mode)});
  const gateReady = new Promise((resolve, reject) => {
    gateChannel.onmessage = ({ data }) => {
      if (data?.type !== "gate-address-reply") return;
      if (!Number.isSafeInteger(data.address) || data.address <= 0) { reject(new Error("join cleanup 闸门地址非法")); return; }
      joinGateAddress = data.address;
      gateChannel.postMessage({ type: "gate-address-ack", address: data.address });
      resolve();
    };
  });
  gateReady.catch(() => {});
  gateChannel.postMessage({ type: "gate-address-request" });
  await gateReady;
}
export function instantiate(settings, imports, stack = 1024 * 1024, name = "") {
  const { module, memory } = settings;
  function retired() { throw new Error("slot protocol called from R+C executor"); }
  // 启动失败负控关闭真实 R+C 提交入口；不得回退旧槽位 Worker 工厂。
  if (globalThis.name === "libos-control" && ${JSON.stringify(deferredSpawnFailure)}) {
    Atomics.or(settings.lifecycle, 0, 1 << 30);
  }
  const instance = createInstance({ env: { ...imports, host_clock_now: () => performance.timeOrigin + performance.now(),
    facade_futex_wait: retired, facade_futex_notify: retired,
    facade_worker_exit_notify: retired, facade_spawn_notify_v2: retired } }, { module, memory, thread_stack_size: stack });
  // 只在真实 WorkerHandle 执行器的 TLS/stack cleanup 包装器内注入，不改 PAL/Rust。
  if (name === "verification-owned-worker-handle" && ${JSON.stringify(mode?.startsWith("join-lifecycle-"))}) {
    const address = joinGateAddress;
    if (!Number.isSafeInteger(address) || address <= 0 || address % 4 !== 0 || address + 16 > memory.buffer.byteLength) throw new Error("join cleanup 闸门地址非法");
    const gate = new Int32Array(memory.buffer, address, 4);
    return { ...instance,
      __wbindgen_thread_destroy(tls, stack, stackSize) {
      if (Atomics.add(gate, 1, 1) !== 0) throw new Error("join cleanup 闸门只能进入一次");
      while (Atomics.load(gate, 0) === 0) {
        if (Atomics.wait(gate, 0, 0, 15000) === "timed-out") throw new Error("等待 join cleanup 闸门超时");
      }
      if (Atomics.load(gate, 0) === 2) throw new Error("JOIN_LIFECYCLE_CLEANUP_FAILURE_PROBE");
      if (Atomics.load(gate, 0) !== 1) throw new Error("未知 join cleanup 闸门命令");
      Atomics.add(gate, 2, 1);
      instance.__wbindgen_thread_destroy(tls, stack, stackSize);
      Atomics.add(gate, 3, 1);
    } };
  }
  return instance;
}
`, 'VERIFICATION_ADAPTER_SIGNATURE_MISMATCH');
          const adapter = replaceOnce(product,
            '  function retired() { throw new Error("slot protocol called from R+C executor"); }\n  const env = { ...imports, host_clock_now: () => performance.timeOrigin + performance.now(),\n    facade_futex_wait: retired, facade_futex_notify: retired,\n    facade_worker_exit_notify: retired, facade_spawn_notify_v2: retired };\n  return createInstance({ env }, { module, memory, thread_stack_size: stack });\n}\n',
            '',
            'VERIFICATION_ADAPTER_FOOTER_MISMATCH');
          response.end(adapter);
        } catch (error) {
          response.statusCode = 500;
          response.end(error instanceof Error ? `${error.stack ?? error.message}` : String(error));
        }
      });
    },
  }],
  root: process.cwd(),
  resolve: {alias: [{find: /^env$/, replacement: path.resolve('apps/web/src/host/engine-clock-env.ts')}]},
  optimizeDeps: { noDiscovery: true, include: [] },
  server: {watch: null, hmr: false, host:'127.0.0.1', headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}},
});
