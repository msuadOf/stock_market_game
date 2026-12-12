// host 时钟门面的 JS bootstrap。
//
// 设计锚：设计输入 §7.3.2（唯一时间 import 白名单）/ §8.3（timeOrigin 映射）。
//
// wasm-bindgen 0.2.93 对裸 extern `#[link(wasm_import_module = "env")]` 生成
// `import * as __wbg_star0 from 'env'` 并整体挂到 `imports['env']`（探针
// 实证，agents/wasm-thread-r4a/ 台账）——本文件经 vite resolve.alias 的
// 精确匹配 `/^env$/` 成为该 ES 模块，`host_clock_now` 即 wasm import 表
// 中的 `env.host_clock_now`（名字稳定，产物门按"恰 1 次"白名单断言）。
//
// 返回 A_w = performance.timeOrigin + performance.now()（绝对 ms，§8.3：
// 每 Worker 的 timeOrigin=其真实创建时刻，跨 Worker 同源单调钟可比）。
// Rust 侧（libos::clock）减共享内存中的协调者 timeOrigin 得统一时间线。
//
// 缺少可比较的原点时，模块初始化直接报告能力错误，避免把局部读数送入共享锚。
import { palImports, requireTimeOrigin, type Submission } from "./pal-imports.mjs";

const origin = requireTimeOrigin();
export const hostClockDegradation = "none";

export function host_clock_now(): number {
  return origin + performance.now();
}

// 共享 memory 先绑定，实际 facade_slot_layout() 后装入；模块加载阶段无 memory 访问。
import { createFacadeThreadBinding } from "./facade-thread-binding.ts";

const threadBinding = createFacadeThreadBinding();
export const {
  bindFacadeThreadEnvironment,
  installFacadeSlotLayout,
  getArenaView,
  requireExitIntent,
  facade_futex_wait,
  facade_futex_notify,
  facade_spawn_notify,
  facade_spawn_notify_v2,
  facade_worker_exit_notify,
  facade_terminate_child,
} = threadBinding;

/** 浏览器 UI、ServiceWorker 和 PAL 控制 Worker 均不能进入阻塞等待。 */
export function pal_blocking_worker(): number {
  return Number(typeof self !== "undefined" && self.constructor.name === "DedicatedWorkerGlobalScope" &&
    Reflect.get(self, "name") !== "libos-control");
}


let submission: ReturnType<typeof palImports> | undefined;
export function bindProductPool(settings: Submission, port: MessagePort): void {
  if (submission) throw new Error("重复绑定 R+C 提交端");
  submission = palImports(settings, true, job => port.postMessage(job));
}
export function pal_parallelism(): number { return submission?.pal_parallelism() ?? 0; }
export function pal_submit(token: number, stack: number, ptr: number, length: number, errorPtr: number, capacity: number): number {
  return submission?.pal_submit(token, stack, ptr, length, errorPtr, capacity) ?? 0;
}
