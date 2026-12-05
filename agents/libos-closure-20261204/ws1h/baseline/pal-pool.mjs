import { CLOSED, palImports, requireTimeOrigin } from "./pal-imports.mjs";
export { palImports } from "./pal-imports.mjs";

export async function startProductPool(settings, options) {
  const { instantiate } = await import(/* @vite-ignore */ settings.adapter);
  options.signal.throwIfAborted();
  const owner = await instantiate(settings, palImports(settings, false, null));
  return startPool(settings, owner, {
    ...options,
    releaseOwner() {
      try { owner.libos_pal_teardown(); } finally { owner.__wbindgen_thread_destroy(); }
    },
  });
}

export async function startPool(settings, owner, { signal, observe, releaseOwner } = {}) {
  settings = { ...settings, width: settings.width ?? navigator.hardwareConcurrency,
    lifecycle: new Int32Array(new SharedArrayBuffer(4)) };
  let worker, channel, cancel, released = false, initialized = false, workerClosed = false, controlFailed = false;
  const abort = () => cancel(signal.reason);
  async function release() {
    if (released) return;
    released = true;
    signal?.removeEventListener("abort", abort);
    try {
      channel?.port2.close();
      // 父 Worker 被终止不会自动终止其子 Worker；先由 Control 终止自己创建的整组执行器。
      if (worker && initialized && !workerClosed && !controlFailed) {
        let timer;
        const acknowledged = new Promise((resolve, reject) => {
          const receive = ({ data }) => {
            if (data?.aborted !== true) return;
            worker.removeEventListener("message", receive);
            clearTimeout(timer);
            resolve();
          };
          worker.addEventListener("message", receive);
          timer = setTimeout(() => {
            worker.removeEventListener("message", receive);
            reject(new Error("Control Worker 未确认 executor 终止"));
          }, 1000);
        });
        try {
          worker.postMessage({ abort: true });
          await acknowledged;
        } finally { clearTimeout(timer); }
      }
      worker?.terminate();
    } finally {
      owner = undefined;
      const disposeOwner = releaseOwner;
      releaseOwner = undefined;
      disposeOwner?.();
    }
  }
  try {
    signal?.throwIfAborted();
    requireTimeOrigin();
    if (!Number.isSafeInteger(settings.width) || settings.width < 1) throw new RangeError("预热数必须为正整数");
    if (owner && typeof owner.libos_pal_teardown !== "function") throw new Error("宿主缺少锁定的 TLS 析构入口");
    worker = new Worker(new URL("./pal-control.mjs", import.meta.url), { type: "module", name: "libos-control" });
    channel = new MessageChannel();
    const ready = new Promise((resolve, reject) => {
      cancel = reject;
      signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }) => data.ready ? resolve() : reject(new Error(data.fatal ?? data.error));
      worker.onerror = (event) => reject(new Error(event.message));
    });
    worker.onmessageerror = () => cancel(new Error("无法解码 Control Worker 消息"));
    worker.postMessage({ settings, port: channel.port1 }, [channel.port1]);
    initialized = true;
    await ready;
    let fail, closeReply, closeError;
    const terminated = new Promise((_, reject) => { fail = reject; });
    terminated.catch(() => {});
    const report = (error, signalDeath = false) => {
      if (closeError) return;
      Atomics.or(settings.lifecycle, 0, CLOSED);
      closeError = error;
      try { owner?.libos_pal_pool_failed(); }
      catch (cause) { closeError = new AggregateError([closeError, cause], error.message); }
      // 先排队池故障，再发布 DEAD，保证 supervisor 的首个根因是 WASM_POOL_FATAL。
      fail(closeError);
      if (signalDeath) {
        try { owner?.libos_pal_signal_death(); }
        catch (cause) { closeError = new AggregateError([closeError, cause], error.message); }
      }
      void release().catch((cause) => {
        closeError = new AggregateError([closeError, cause], error.message);
        closeReply?.reject(closeError);
      });
      closeReply?.reject(closeError);
    };
    cancel = report;
    // error 和 fatal 都不能依赖出错的 Control Worker 再进一次 WASM。
    worker.onerror = (event) => { controlFailed = true; report(new Error(event.message)); };
    worker.onmessage = ({ data }) => {
      if (data.lifecycle) { observe?.(data.lifecycle); return; }
      if (data.closed) { workerClosed = true; closeReply?.resolve(data.stats); }
      else { controlFailed = true; report(new Error(data.fatal ?? data.error ?? "未知 Control 消息"), data.signalDeath === true); }
    };
    let closed;
    return { settings, port: channel.port2, terminated, close() {
      if (closeError) return Promise.reject(closeError);
      if (!closed) {
        closed = new Promise((resolve, reject) => {
          closeReply = { resolve, reject };
          Atomics.or(settings.lifecycle, 0, CLOSED);
          worker.postMessage({ close: true });
        }).finally(release);
      }
      return closed;
    } };
  } catch (error) {
    try { release(); }
    catch (cause) { throw new AggregateError([error, cause], "池启动失败且清理失败"); }
    throw error;
  }
}
