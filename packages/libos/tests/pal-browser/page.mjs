import { instantiate } from "./adapter.mjs";
import { startPool, startProductPool, palImports } from "../../browser/pal-pool.mjs";

export async function run(test, sink) {
  const settings = {
    test, sink, diagnostic: new Int32Array(new SharedArrayBuffer(20)), module: await WebAssembly.compileStreaming(fetch("/pal.wasm")),
    memory: new WebAssembly.Memory({ initial: 256, maximum: 32768, shared: true }),
    origin: performance.timeOrigin, width: 2, adapter: new URL("./adapter.mjs", import.meta.url).href,
  };
  // 主实例先完成静态初始化；所有其它实例共享此线性内存。
  const main = instantiate(settings, palImports(settings, false, null));
  if (test === 5 || test === 40) return main.pal_case(test);
  let faultNotifications = 0;
  const controlGap = test === 61 || test === 64;
  const pool = controlGap ? await startProductPool(settings, { signal: new AbortController().signal }) : await startPool(settings, { ...main, libos_pal_pool_failed() {
    faultNotifications++;
    main.libos_pal_pool_failed();
  } });
  const worker = new Worker(new URL("./client.mjs", import.meta.url), { type: "module" });
  try {
    const result = new Promise((resolve, reject) => {
      worker.onerror = (e) => reject(new Error(e.message));
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
    });
    worker.postMessage({ settings: pool.settings, port: pool.port, test }, [pool.port]);
    if (controlGap || test === 63) {
      const [receipt] = await Promise.all([result, pool.terminated.then(() => {
        throw new Error("执行域故障必须终止整池");
      }, error => {
        if (error instanceof AggregateError || (controlGap && !error.message.includes("无法解码池控制消息"))) throw error;
      })]);
      return receipt;
    }
    if (test === 48 || test === 49) {
      await pool.terminated.then(() => { throw new Error("错误回执未终止故障域"); }, () => {});
      if (Atomics.load(settings.diagnostic, 0) !== Number(test === 49)) throw new Error("错误回执消费了执行引用");
      return 1;
    }
    if ([41, 42, 43, 44].includes(test)) {
      await pool.terminated.then(() => { throw new Error("错误：故障池正常返回"); }, () => {});
      main.verify_failure_root(test === 41 ? 2 : test - 40, test === 41 ? 2n : 1n);
      if (faultNotifications !== 1 || (test === 41 && Atomics.load(settings.diagnostic, 1) !== 1)) throw new Error("missing domain termination or blocked peer");
      if (Atomics.load(settings.diagnostic, 0)) throw new Error("致命路径依赖诊断输出");
      return 1;
    }
    const receipt = await Promise.race([result, pool.terminated]);
    const stats = await pool.close();
    if (test === 50 && Atomics.load(settings.diagnostic, 1) !== 7) throw new Error("缺少逻辑线程名");
    if (sink && Atomics.load(settings.diagnostic, 0)) throw new Error("恢复路径依赖诊断输出");
    if (test === 6 && (stats.completed !== 1000 || stats.peak < 16 || stats.mostOnOneWorker <= 1)) {
      throw new Error("缺少并行执行或物理 Worker 跨任务复用的证据");
    }
    return { receipt, stats };
  } finally {
    worker.terminate();
    if (controlGap || [41, 42, 43, 44, 48, 49, 63].includes(test)) await pool.close().catch(() => {}); else await pool.close();
  }
}
