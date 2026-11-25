// adapter.instantiate 每次创建独立实例及 JS 导入环境，使用同一个 module 和共享内存。
// 每个执行实例独占一个 wasm-bindgen 栈和 TLS。Control Worker 只处理消息，不等待 futex。
// 主线程关闭提交入口后，已认领的提交仍由 Control Worker 处理完毕。
const CLOSED = 1 << 30;
export function accepting(settings) { return (Atomics.load(settings.lifecycle, 0) & CLOSED) === 0; }
export function pending(settings) { return Atomics.load(settings.lifecycle, 0) & (CLOSED - 1); }
export function settled(settings) { Atomics.sub(settings.lifecycle, 0, 1); }

export function palImports(settings, blocking, submit) {
  const offset = performance.timeOrigin - settings.origin;
  return {
    pal_blocking_worker: () => Number(blocking),
    pal_parallelism: () => submit && accepting(settings) ? settings.width : 0,
    pal_clock_ns: () => (offset + performance.now()) * 1e6,
    pal_submit(token, stack, namePtr, nameLen) {
      if (!submit) return 0;
      let n = Atomics.load(settings.lifecycle, 0);
      while (n < CLOSED - 1) {
        const old = Atomics.compareExchange(settings.lifecycle, 0, n, n + 1);
        if (old === n) {
          try {
            const name = nameLen ? new TextDecoder().decode(new Uint8Array(settings.memory.buffer, namePtr, nameLen).slice()) : "";
            submit({ type: "spawn", token, stack, name });
            return 1;
          }
          catch { settled(settings); return 0; }
        }
        n = old;
      }
      return 0;
    },
  };
}

export async function startPool(settings, owner) {
  settings = { ...settings, width: settings.width ?? navigator.hardwareConcurrency,
    lifecycle: new Int32Array(new SharedArrayBuffer(4)) };
  if (!Number.isSafeInteger(settings.width) || settings.width < 1) throw new RangeError("预热数必须为正整数");
  if (typeof owner.libos_pal_teardown !== "function") throw new Error("宿主缺少锁定的 TLS 析构入口");
  const worker = new Worker(new URL("./pal-control.mjs", import.meta.url), { type: "module", name: "libos-control" });
  const channel = new MessageChannel();
  try {
    const ready = new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.ready ? resolve() : reject(new Error(data.fatal ?? data.error));
      worker.onerror = (event) => reject(new Error(event.message));
    });
    worker.postMessage({ settings, port: channel.port1 }, [channel.port1]);
    await ready;
    let fail, closeReply, closeError;
    const terminated = new Promise((_, reject) => { fail = reject; });
    terminated.catch(() => {});
    const report = (error) => {
      Atomics.or(settings.lifecycle, 0, CLOSED);
      owner.libos_pal_pool_failed();
      closeError = error;
      fail(error);
      closeReply?.reject(error);
      worker.terminate();
    };
    // error 和 fatal 都不能依赖出错的 Control Worker 再进一次 WASM。
    worker.onerror = (event) => report(new Error(event.message));
    worker.onmessage = ({ data }) => {
      if (data.closed) closeReply?.resolve(data.stats);
      else report(new Error(data.fatal ?? data.error ?? "未知 Control 消息"));
    };
    let closed;
    return { settings, port: channel.port2, terminated, close() {
      if (closeError) return Promise.reject(closeError);
      if (!closed) {
        closed = new Promise((resolve, reject) => {
          closeReply = { resolve, reject };
          Atomics.or(settings.lifecycle, 0, CLOSED);
          worker.postMessage({ close: true });
        }).finally(() => worker.terminate());
      }
      return closed;
    } };
  } catch (error) {
    channel.port2.close();
    worker.terminate();
    throw error;
  }
}
