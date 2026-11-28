import { instantiate } from "./adapter.mjs";
import { palImports } from "../../browser/pal-pool.mjs";
self.onmessage = ({ data: { settings, port, test } }) => {
  try {
    let rejectFirst = test === 39;
    const wasm = instantiate(settings, palImports(settings, true, (job) => {
      if (rejectFirst) { rejectFirst = false; throw new Error("注入：同步提交被拒绝"); }
      port.postMessage(job);
    }));
    let result;
    if (test === 52) {
      wasm.init_channel_bench();
      result = {};
      for (const [op, name] of ["clock-now","buffered-recv","idle-deadline","spawn-join","message-handoff","shutdown-parked","shutdown-unparked"].entries()) {
        const count = [65536, 8192, 64, 16, 256, 16, 16][op];
        const before = wasm.checkedStops();
        const stops = [];
        const sample = (facade) => {
          if (op >= 5) {
            const ns = Array.from({ length: count }, () => wasm.channel_batch(op, facade, 1));
            stops.push({ facade, ns });
            return ns.reduce((a, b) => a + b, 0) / count;
          }
          if (op < 3) return wasm.libos_benchmark_batch([0,1,3][op], facade, count) / count;
          if (op === 3) {
            const start = performance.now();
            if (wasm.boundary(6, facade, count) !== BigInt(count)) throw new Error("spawn/join 次数不符");
            return (performance.now() - start) * 1e6 / count;
          }
          return wasm.channel_batch(op, facade, count) / count;
        };
        sample(0); sample(1);
        const rows = [];
        for (let pair = 0; pair < 31; pair++) {
          let direct, facade;
          if (pair % 2) { facade = sample(1); direct = sample(0); }
          else { direct = sample(0); facade = sample(1); }
          rows.push({ direct, facade });
        }
        if (op >= 5 && wasm.checkedStops() - before !== (rows.length + 1) * 2 * count) throw new Error("missing verified stop");
        result[name] = { count, rows, ...(op >= 5 && { stops }) };
      }
    } else if (test === 41) {
      wasm.receipt_fault_with_peer();
    } else if (test === 7) {
      result = {};
      for (const [op, name] of ["wait-mismatch", "wake-all-empty", "clock", "fault-poll", "spawn-join", "fault-flag"].entries()) {
        const rows = [];
        let count = op === 4 ? 8 : 4096;
        const time = (facade) => {
          const start = performance.now();
          const value = wasm.boundary(op, facade, count);
          const elapsed = performance.now() - start;
          if ((op === 0 || op === 4) && value !== BigInt(count) || (op === 1 || op === 3 || op === 5) && value !== 0n || op === 2 && value === 0n)
            throw new Error("边界探针返回值错误");
          return elapsed * 1e6 / count;
        };
        while (Math.min(time(0), time(1)) * count < 3e6) count *= 2;
        for (let pair = 0; pair < 31; ++pair) {
          let direct, facade;
          if (pair % 2) { facade = time(1); direct = time(0); }
          else { direct = time(0); facade = time(1); }
          rows.push({ direct, facade });
        }
        result[name] = { count, rows };
      }
    } else if (test === 8 || test === 9) {
      const address = wasm.wake(test === 8 ? 1 : 101);
      result = Array.from(new Uint32Array(settings.memory.buffer, address, 65));
    } else {
      result = wasm.pal_case(test);
    }
    self.postMessage({ result });
  } catch (e) { self.postMessage({ error: String(e) }); }
};
