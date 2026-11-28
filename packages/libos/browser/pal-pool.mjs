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
  let worker, channel, cancel, released = false;
  const abort = () => cancel(signal.reason);
  function release() {
    if (released) return;
    released = true;
    signal?.removeEventListener("abort", abort);
    try {
      channel?.port2.close();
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
    await ready;
    let fail, closeReply, closeError;
    const terminated = new Promise((_, reject) => { fail = reject; });
    terminated.catch(() => {});
    const report = (error) => {
      if (closeError) return;
      Atomics.or(settings.lifecycle, 0, CLOSED);
      closeError = error;
      try { owner?.libos_pal_pool_failed(); }
      catch (cause) { closeError = new AggregateError([closeError, cause], error.message); }
      try { release(); }
      catch (cause) { closeError = new AggregateError([closeError, cause], error.message); }
      fail(closeError);
      closeReply?.reject(closeError);
    };
    cancel = report;
    // error 和 fatal 都不能依赖出错的 Control Worker 再进一次 WASM。
    worker.onerror = (event) => report(new Error(event.message));
    worker.onmessage = ({ data }) => {
      if (data.lifecycle) { observe?.(data.lifecycle); return; }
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
