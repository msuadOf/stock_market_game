import { CLOSED, palImports, requireTimeOrigin } from "./pal-imports.mjs";
export { palImports } from "./pal-imports.mjs";

export async function startProductPool(settings, options) {
  // 模块加载阶段尚无 owner，取消后无需等待网络或模块顶层 await。
  const { signal } = options;
  signal.throwIfAborted();
  let cancel;
  const cancelled = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
  });
  const { instantiate } = await Promise.race([import(/* @vite-ignore */ settings.adapter), cancelled])
    .finally(() => signal.removeEventListener("abort", cancel));
  signal.throwIfAborted();
  const owner = await instantiate(settings, palImports(settings, false, null));
  return startPool(settings, owner, {
    ...options,
    releaseOwner() {
      const errors = [];
      try { owner.libos_pal_teardown(); } catch (error) { errors.push(error); }
      try { owner.__wbindgen_thread_destroy(); } catch (error) { errors.push(error); }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "池 owner 的 TLS 和实例清理失败");
    },
  });
}

export async function startPool(settings, owner, { signal, observe, releaseOwner } = {}) {
  settings = { ...settings, width: settings.width ?? navigator.hardwareConcurrency,
    lifecycle: new Int32Array(new SharedArrayBuffer(4)) };
  let worker, channel, cancel, releasePromise, initialized = false, workerClosed = false, controlFailed = false, finishing;
  const abort = () => cancel(signal.reason);
  function release() {
    // 所有路径共享同一次清理；后到调用方也必须等待同一结果。
    if (!releasePromise) releasePromise = cleanup();
    return releasePromise;
  }
  async function cleanup() {
    signal?.removeEventListener("abort", abort);
    const errors = [];
    try { channel?.port2.close(); } catch (cause) { errors.push(cause); }
    // 父 Worker 被终止不会自动终止其子 Worker；先由 Control 终止自己创建的整组执行器。
    if (worker && initialized && !workerClosed && !controlFailed) {
      let timer;
      try {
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
        worker.postMessage({ abort: true });
        await acknowledged;
      } catch (cause) { errors.push(cause); }
      finally { clearTimeout(timer); }
    }
    // ack 超时或 Control 已不可信也必须尝试物理终止父 Worker。
    try { worker?.terminate(); } catch (cause) { errors.push(cause); }
    owner = undefined;
    const disposeOwner = releaseOwner;
    releaseOwner = undefined;
    try { disposeOwner?.(); } catch (cause) { errors.push(cause); }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "池清理失败");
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
      worker.onmessage = ({ data }) => {
        if (data.ready) resolve();
        else { controlFailed = true; reject(new Error(data.fatal ?? data.error)); }
      };
      worker.onerror = (event) => { controlFailed = true; reject(new Error(event.message)); };
    });
    worker.onmessageerror = () => { controlFailed = true; cancel(new Error("无法解码 Control Worker 消息")); };
    worker.postMessage({ settings, port: channel.port1 }, [channel.port1]);
    initialized = true;
    await ready;
    let fail, closeReply, closeError;
    const terminated = new Promise((_, reject) => { fail = reject; });
    terminated.catch(() => {});
    const report = (error, signalDeath = false) => {
      if (finishing) return finishing;
      Atomics.or(settings.lifecycle, 0, CLOSED);
      closeError = error;
      const message = error instanceof Error ? error.message : String(error);
      try { owner?.libos_pal_pool_failed(); }
      catch (cause) { closeError = new AggregateError([closeError, cause], message); }
      // 先排队池故障，再发布 DEAD，保证 supervisor 的首个根因是 WASM_POOL_FATAL。
      if (signalDeath) {
        try { owner?.libos_pal_signal_death(); }
        catch (cause) { closeError = new AggregateError([closeError, cause], message); }
      }
      finishing = (async () => {
        try { await release(); }
        catch (cause) { closeError = new AggregateError([closeError, cause], message); }
        fail(closeError);
        closeReply?.reject(closeError);
      })();
      return finishing;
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
    return { settings, port: channel.port2, terminated,
      // 故障通知只在异常时拒绝，关闭途中的调用方应直接等待同一份清理结果。
      abort(reason) {
        if (!releasePromise) report(reason);
        return release();
      },
      close() {
        if (finishing) return finishing.then(() => { throw closeError; });
        if (closeError) return Promise.reject(closeError);
        if (!closed) {
          closed = new Promise((resolve, reject) => {
            closeReply = { resolve, reject };
            Atomics.or(settings.lifecycle, 0, CLOSED);
            worker.postMessage({ close: true });
          });
          closed = closed.then(async stats => { await release(); return stats; }, async error => {
            try { await release(); }
            catch (cause) { throw new AggregateError([error, cause], error.message); }
            throw error;
          });
        }
        return closed;
      },
    };
  } catch (error) {
    try { await release(); }
    catch (cause) { throw new AggregateError([error, cause], "池启动失败且清理失败"); }
    throw error;
  }
}
