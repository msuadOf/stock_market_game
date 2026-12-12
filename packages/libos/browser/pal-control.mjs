import { CLOSED, palImports, pending, settled } from "./pal-imports.mjs";

// The first transfer can fail before we have a submission port or a pool.
self.onmessageerror = () => {
  self.postMessage({ fatal: "无法解码池初始化消息" });
  self.close();
};
const slots = new Set();
function abortExecutors() {
  for (const slot of slots) { clearTimeout(slot.timer); slot.worker.terminate(); }
  slots.clear();
  self.postMessage({ aborted: true });
  self.close();
}
self.onmessage = ({ data }) => {
  if (data?.abort) { abortExecutors(); return; }
  if (data?.settings !== undefined) void initialize(data).catch((error) => {
    self.postMessage({ error: String(error) });
    self.close();
  });
};
async function initialize({ settings, port }) {
  const idle = new Set();
  let lastIdle;
  let control, closing = false, dead = false;
  const abort = () => { dead = true; port.close(); abortExecutors(); };
  self.onmessage = ({ data }) => { if (data?.abort) abort(); };
  const stats = { created: 0, peak: 0, completed: 0, mostOnOneWorker: 0 };
  function panicDiagnostic(token) {
    const pointer = control.libos_pal_panic_message(token);
    if (pointer === 0) return {};
    if (!Number.isSafeInteger(pointer) || pointer < 0) throw new Error("panic 诊断地址非法");
    const length = control.libos_pal_panic_message_len(token);
    if (!Number.isSafeInteger(length) || length < 0 || pointer + length > settings.memory.buffer.byteLength) {
      throw new Error("panic 诊断长度或地址越界");
    }
    const bytes = new Uint8Array(settings.memory.buffer, pointer, length).slice();
    const panicMessage = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { panicMessage, panicMessageTruncated: control.libos_pal_panic_message_truncated(token) !== 0 };
  }
  function fatal(error, signalDeath = false) {
    if (dead) return;
    dead = true;
    // 无最终回执的 token 仍可能被执行流借用。整域退场，保留它直到共享内存被释放。
    for (const slot of slots) { clearTimeout(slot.timer); slot.worker.terminate(); }
    port.close();
    self.postMessage({ fatal: String(error), ...(signalDeath ? { signalDeath: true } : {}) });
    self.close();
  }
  const detachedFatal = (slot, message, signalDeath, panicMessage, stage, panicMessageTruncated = false) => {
    const kind = signalDeath ? "panic" : stage === undefined || stage === "entry" ? "hard trap" : "executor failure";
    const identity = `executor worker=${slot.id} slot=${slot.id - 1} gen=${slot.sequence} token=${slot.job.token}`;
    let detail;
    if (signalDeath) {
      if (panicMessage !== undefined && typeof panicMessage !== "string") throw new Error("panic 诊断消息类型非法");
      detail = `panic=${panicMessage ?? "panic 诊断缺失"}${panicMessageTruncated ? "（诊断已截断）" : ""}`;
    } else {
      detail = `${kind}=${message}`;
    }
    fatal(`WASM_POOL_FATAL: 无人接收的任务 ${kind}；${identity}；${detail}`, signalDeath);
  };
  port.onmessageerror = () => fatal("无法解码提交端口消息");
  self.onmessageerror = () => fatal("无法解码池控制消息");
  const spawn = (job) => {

    // Reuse the already-running executor for serial tasks. Other idle workers
    // remain available immediately when the producer submits concurrent work.
    if (dead) return;
    const slot = lastIdle ?? idle.values().next().value;
    lastIdle = undefined;
    if (slot) {
      idle.delete(slot);
      clearTimeout(slot.timer);
      dispatch(slot, job);
    } else {
      try { create(job); }
      catch (error) {
        control.libos_pal_fatal_task(job.token, 3);
        fatal(error);
      }
    }
  };
  const remove = (slot) => {
    if (lastIdle === slot) lastIdle = undefined;
    clearTimeout(slot.timer);
    idle.delete(slot);
    slots.delete(slot);
    slot.worker.terminate();
    if (closing && slots.size === 0) finish();
  };
  // 没有执行器但仍有在途提交时，等待消息创建执行器或最后一次回滚。
  let waiting = false;
  const finish = () => {
    if (dead || slots.size !== 0 || waiting) return;
    const count = pending(settings);
    if (count) {
      waiting = true;
      const resume = () => { waiting = false; finish(); };
      if (!Atomics.waitAsync) { setTimeout(resume, 25); return; }
      const waiter = Atomics.waitAsync(settings.lifecycle, 0, CLOSED + count);
      if (waiter.async) void waiter.value.then(resume).catch(fatal);
      else queueMicrotask(resume);
      return;
    }
    control.libos_pal_teardown();
    control.__wbindgen_thread_destroy();
    port.close();
    self.postMessage({ closed: true, stats });
    dead = true;
    self.close();
  };
  const available = (slot) => {
    if (closing) { remove(slot); return; }
    idle.add(slot);
    lastIdle = slot;
    if (slots.size > settings.width) {
      slot.timer = setTimeout(() => {
        if (idle.has(slot) && slots.size > settings.width) remove(slot);
      }, 1000);
    }
  };
  const dispatch = (slot, job) => {
    slot.job = job;
    slot.sequence += 1;
    if (!Number.isSafeInteger(slot.sequence)) throw new Error("Worker 任务序号耗尽");
    slot.worker.postMessage({ job, sequence: slot.sequence });
    if (settings.observe) self.postMessage({ lifecycle: { type: "childSpawn", workerId: slot.id, slot: slot.id - 1, gen: slot.sequence, name: "libos-executor", runtimeName: job.name } });
  };
  function create(initialJob) {
    const worker = new Worker(new URL("./pal-executor.mjs", import.meta.url), { type: "module", name: "libos-executor" });
    const slot = { id: stats.created + 1, worker, job: initialJob, completed: 0, sequence: 0, ready: false };
    slots.add(slot);
    ++stats.created;
    stats.peak = Math.max(stats.peak, slots.size);
    let accept, reject;
    const ready = new Promise((ok, fail) => { accept = ok; reject = fail; });
    // 动态扩池故障经 TCB 回传；预热故障经 startPool 回传。
    ready.catch(() => {});
    const transportFailure = (message) => {
      if (dead || !slots.has(slot)) return;
      reject(new Error(message));
      let signalDeath = false;
      if (slot.job) {
        // fatal_task 会把任务字改成 ABORTED，必须先读取 early hook 的 panic 状态与诊断。
        // abort 不产生 done；hard trap 保持原合同，不能用统一 signalDeath 伪装成 panic。
        signalDeath = control.libos_pal_task_panicked(slot.job.token) !== 0;
        let diagnostic;
        if (signalDeath) {
          try { diagnostic = panicDiagnostic(slot.job.token); }
          catch (error) { fatal(String(error)); return; }
        }
        control.libos_pal_fatal_task(slot.job.token, signalDeath ? 1 : 2);
        detachedFatal(slot, message, signalDeath, diagnostic?.panicMessage, undefined, diagnostic?.panicMessageTruncated);
      } else {
        fatal(message);
      }
    };
    worker.onerror = (event) => transportFailure(event.message);
    worker.onmessageerror = () => transportFailure("无法解码执行 Worker 消息");
    const receive = (data) => {
      if (dead) return;
      if (!slots.has(slot)) { fatal("已退役 Worker 再次发送消息"); return; }
      const invalidReceipt = () => {
        if (slot.job) control.libos_pal_fatal_task(slot.job.token, 2);
        fatal("Worker 回执与在途任务不一致");
      };
      if (data.error) {
        if (!["registration", "entry", "receipt"].includes(data.stage)) { invalidReceipt(); return; }
        if (slot.ready && (!slot.job || data.sequence !== slot.sequence || data.token !== slot.job.token)) {
          invalidReceipt();
          return;
        }
        let signalDeath = false;
        if (slot.job) {
          // panic=abort 在 WASM 内表现为 RuntimeError，可能经 executor 的 error 回执返回，
          // 也可能经 Worker.onerror 到达；两条路径都必须在 fatal_task 覆盖任务字前读取状态。
          signalDeath = control.libos_pal_task_panicked(slot.job.token) !== 0;
          const code = { registration: 3, entry: 4, receipt: 2 }[data.stage];
          control.libos_pal_fatal_task(slot.job.token, signalDeath ? 1 : code);
        }
        reject(new Error(data.error));
        if (slot.job) detachedFatal(slot, data.error, signalDeath, data.panicMessage, data.stage, data.panicMessageTruncated);
        else fatal(data.error);
        return;
      }
      if (data.ready) {
        if (slot.ready) { invalidReceipt(); return; }
        slot.ready = true;
        accept();
        if (slot.job) dispatch(slot, slot.job); else available(slot);
      } else if (data.type === "spawn") {
        spawn(data);
      } else if (data.done && slot.job && slot.sequence === data.sequence && slot.job.token === data.token) {
        const poolFatal = control.libos_pal_complete(data.token, 0);
        settled(settings);
        if (poolFatal !== 0) {
          detachedFatal(slot, "无人接收的任务 panic", true, data.panicMessage, undefined, data.panicMessageTruncated);
          return;
        }
        if (settings.observe) self.postMessage({ lifecycle: { type: "childExit", workerId: slot.id, slot: slot.id - 1, gen: slot.sequence } });
        ++stats.completed;
        stats.mostOnOneWorker = Math.max(stats.mostOnOneWorker, ++slot.completed);
        slot.job = undefined;
        available(slot);
      } else {
        invalidReceipt();
      }
    };
    worker.onmessage = ({ data }) => {
      try { receive(data); } catch (error) { fatal(error); }
    };
    worker.postMessage({ settings });
    return ready;
  }
  try {
    const adapter = await import(/* @vite-ignore */ settings.adapter);
    control = await adapter.instantiate(settings, palImports(settings, false, spawn));
    if (dead) return;
    if (typeof control.libos_pal_teardown !== "function") throw new Error("锁定 sysroot 缺少 TLS 析构入口");
    const warming = Array.from({ length: settings.width }, () => create());
    await Promise.all(warming);
    if (dead) return;
    port.onmessage = ({ data }) => { try { spawn(data); } catch (error) { fatal(error); } };
    self.onmessage = ({ data }) => {
      if (data?.abort) { abort(); return; }
      closing = true;
      if (slots.size === 0) finish(); else for (const slot of [...idle]) remove(slot);
    };
    self.postMessage({ ready: true });
  } catch (error) {
    if (dead) return;
    for (const slot of slots) remove(slot);
    self.postMessage({ error: String(error) });
    self.close();
  }
};
