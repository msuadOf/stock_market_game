import { instantiate as createInstance } from "./instance.mjs";
// 合同制品无其它应用 JS 导入。产品绑定层可独立提供相同 instantiate 签名。
export function instantiate({ module, memory, test, sink, diagnostic }, imports, stack = 1024 * 1024, name) {
  if (sink && typeof document === "undefined") {
    console.error = console.warn = () => {
      Atomics.add(diagnostic, 0, 1);
      if (sink === "blocked" || sink === "contended") Atomics.wait(diagnostic, 1, 0, 2000);
      if (sink !== "normal") throw new Error("诊断写入失败：" + sink);
    };
  }
  if (globalThis.name === "libos-executor") {
    if (test === 50) {
      const index = ["detached", "first-session", "second-session"].indexOf(name);
      if (index < 0) throw new Error("公共句柄的逻辑线程名在提交过程中丢失");
      Atomics.or(diagnostic, 1, 1 << index);
    }
    if (test === 48 || test === 49) {
      const send = self.postMessage.bind(self);
      self.postMessage = (msg) => {
        if (msg.done && test === 48) return send({ ...msg, token: msg.token + 4 });
        send(msg);
        if (msg.done && test === 49) send(msg);
      };
    }
    if (test === 43) throw new Error("注入：无法登记目标执行实例");
    if (test === 41 || test === 42) {
      const send = self.postMessage.bind(self);
      self.postMessage = (msg) => {
        if (msg.done || (msg.stage === "receipt" && test === 42)) throw new Error("注入：退出回执通道拒绝写入");
        send(msg);
      };
    }
  }
  let checkedStops = 0;
  function checkWaiters(first, second, parked) {
    if (!first || !second || first === second || (first | second) % 4 !== 0) throw new Error("invalid std parker words");
    const words = new Int32Array(memory.buffer);
    const deadline = performance.now() + 5000;
    for (;;) {
      if (waiters(words, first >>> 2) === Number(parked) && waiters(words, second >>> 2) === Number(parked)) break;
      if (!parked || performance.now() >= deadline) throw new Error("unexpected receiver waiter count");
    }
    checkedStops++;
  }
  // Chromium test intrinsic only in the loopback fixture. Unlike notify, this
  // observation leaves both actual mpsc wait queues undisturbed.
  const controlGap = test === 61 || test === 64;
  const waiters = test === 41 || test === 52 || test === 59 || controlGap ? new Function("view", "index", "return %AtomicsNumWaitersForTesting(view, index)") : null;
  if (controlGap && globalThis.name === "libos-control") {
    const deadline = performance.now() + 5000;
    function waitFor(predicate, next) {
      if (predicate()) next();
      else if (performance.now() >= deadline) throw new Error("Control 故障交错未建立");
      else setTimeout(() => waitFor(predicate, next), 1);
    }
    waitFor(() => {
      const root = Atomics.load(diagnostic, 4);
      return root !== 0 && waiters(new Int32Array(memory.buffer), Atomics.load(diagnostic, 2)) === 1;
    }, () => {
      const words = new Int32Array(memory.buffer);
      const gate = Atomics.load(diagnostic, 3);
      Atomics.store(words, gate, 1);
      Atomics.notify(words, gate);
      waitFor(() => Atomics.load(words, Atomics.load(diagnostic, 4)) === 1, () => {
        self.dispatchEvent(new MessageEvent("messageerror"));
      });
    });
  }
  let clockReads = 0;
  function hostClock() {
    const sample = clockReads++;
    if (test === 55) return [1000, 1010, 1009][sample] ?? 1011 + sample;
    if (test === 56) throw new Error("缓冲收件不应访问宿主时钟");
    if (test === 57) return sample < 3 ? 1000 : 1008; // 醒后经过 8 ms，公开诊断仍为 1 ms 预算。
    return performance.timeOrigin + performance.now();
  }
  const wasm = createInstance({ libos_pal: imports, env: { probe_check_waiters: checkWaiters,
    probe_release_ready() {
      Atomics.store(diagnostic, 0, 1);
      Atomics.notify(diagnostic, 0);
    },
    probe_control_gap(word, gate, root) {
      Atomics.store(diagnostic, 2, word >>> 2);
      Atomics.store(diagnostic, 3, gate >>> 2);
      Atomics.store(diagnostic, 4, root >>> 2);
    },
    probe_wait_for_peer(word) {
      const words = new Int32Array(memory.buffer), end = performance.now() + 5000;
      while (waiters(words, word >>> 2) !== 1) {
        if (performance.now() >= end) throw new Error("peer did not park");
      }
      Atomics.store(diagnostic, 1, 1);
    }, host_clock_now: hostClock, benchmark_relative_now: () => performance.now() } }, { module, memory, thread_stack_size: stack });
  if (test === 58 && globalThis.name === "libos-control") {
    wasm.check_control_sleep_forbidden();
    Atomics.store(diagnostic, 1, 1);
  }
  return { ...wasm, pal_case(caseId) {
    if (caseId === 58 && Atomics.load(diagnostic, 1) !== 1) {
      throw new Error("Control Worker 未验证禁止阻塞休眠");
    }
    const result = wasm.pal_case(caseId);
    if (caseId === 57 && clockReads !== 4) throw new Error(`一次分片应只花四次外层采样，实际 ${clockReads}`);
    return result;
  }, checkedStops: () => checkedStops,
    libos_pal_enter(token) {
      if ([62, 65, 66].includes(test) && name === "late-ready") {
        const result = Atomics.wait(diagnostic, 0, 0, 5000);
        if (test !== 62 && (result === "timed-out" || Atomics.load(diagnostic, 0) !== 1)) {
          throw new Error("启动门闩未收到放行信号");
        }
      }
      if ((test === 7 || test === 52) && token === 1) wasm.direct_run(); else wasm.libos_pal_enter(token);
    },
    libos_pal_stamp(token) {
      if ((test === 7 || test === 52) && token === 1) return;
      if (test !== 7 && test !== 52) wasm.exit_hook(1);
      wasm.libos_pal_stamp(token);
      if (test !== 7 && test !== 52) wasm.exit_hook(2);
    },
    libos_pal_complete(token, failed) {
      if ((test === 7 || test === 52) && token === 1) {
        if (failed) throw new Error("直连任务未成功退出");
        wasm.direct_complete();
        return;
      }
      if (test === 48 || test === 49) Atomics.add(diagnostic, 0, 1);
      const poolFatal = wasm.libos_pal_complete(token, failed);
      if (test !== 7 && test !== 52) wasm.physical_receipt();
      return poolFatal;
    },
  };
}
