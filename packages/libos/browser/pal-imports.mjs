// adapter.instantiate 每次创建独立实例及 JS 导入环境，使用同一个 module 和共享内存。
// 每个执行实例独占一个 wasm-bindgen 栈和 TLS。Control Worker 只处理消息，不等待 futex。
// 主线程关闭提交入口后，已认领的提交仍由 Control Worker 处理完毕。
export const CLOSED = 1 << 30;
export function accepting(settings) { return (Atomics.load(settings.lifecycle, 0) & CLOSED) === 0; }
export function pending(settings) { return Atomics.load(settings.lifecycle, 0) & (CLOSED - 1); }
export function settled(settings) { Atomics.sub(settings.lifecycle, 0, 1); }

export function requireTimeOrigin() {
  const origin = globalThis.performance?.timeOrigin;
  if (!Number.isFinite(origin)) {
    throw new Error("[host-clock] 无法启动 WASM 共享时钟：需要有限的 performance.timeOrigin (hostClockDegradation=no-time-origin)");
  }
  return origin;
}

export function palImports(settings, blocking, submit) {
  const offset = requireTimeOrigin() - settings.origin;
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

