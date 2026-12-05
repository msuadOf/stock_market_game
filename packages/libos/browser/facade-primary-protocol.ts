import type { FacadeSlotLayout } from "./facade-thread-binding.ts";
import { GEN_BITS_DEFAULT, HEADER_WORDS, JOIN_STRIDE, SLOT_STRIDE } from "./facade-slot-protocol.ts";

export interface FacadePrimarySubstrateMessage {
  readonly type: "facadePrimarySubstrate";
  readonly module: WebAssembly.Module;
  readonly memory: WebAssembly.Memory;
  readonly layout: FacadeSlotLayout;
  readonly diagnostics: boolean;
}
/** 同一专用控制端只分配一个 Memory；配置阶段不再重复 structured clone Memory。 */
export interface FacadePrimaryMemoryMessage {
  readonly type: "facadePrimaryMemory";
  readonly allocationId: number;
  readonly memory: WebAssembly.Memory;
}
export interface FacadePrimaryDeathMessage {
  readonly type: "facadePrimaryDeath";
  readonly allocationId: 1;
  readonly primary: unknown;
}
export function parseFacadePrimaryDeath(value: unknown): FacadePrimaryDeathMessage {
  const source = record(value);
  if (source.type !== "facadePrimaryDeath" || source.allocationId !== 1
    || Object.keys(source).sort().join(",") !== "allocationId,primary,type") throw new Error("facadePrimaryDeath 形状非法");
  return { type: "facadePrimaryDeath", allocationId: 1, primary: source.primary };
}
export interface FacadePrimaryConfigurationMessage {
  readonly type: "facadePrimaryConfiguration";
  readonly allocationId: number;
  readonly module: WebAssembly.Module;
  readonly layout: FacadeSlotLayout;
  readonly diagnostics: boolean;
  readonly waitAbort?: unknown;
  readonly waitDeath?: unknown;
}
export function parseFacadePrimaryMemory(value: unknown): FacadePrimaryMemoryMessage {
  const source = record(value);
  if (source.type !== "facadePrimaryMemory" || Object.keys(source).sort().join(",") !== "allocationId,memory,type"
    || source.allocationId !== 1 || !(source.memory instanceof WebAssembly.Memory) || !(source.memory.buffer instanceof SharedArrayBuffer)) {
    throw new Error("facadePrimaryMemory 必须为本控制端首次分配的 shared Memory");
  }
  return { type: "facadePrimaryMemory", allocationId: 1, memory: source.memory };
}
export function parseFacadePrimaryConfiguration(value: unknown): FacadePrimaryConfigurationMessage {
  const source = record(value);
  if (source.type !== "facadePrimaryConfiguration" || source.allocationId !== 1
    || Object.keys(source).some((key) => !["type", "allocationId", "module", "layout", "diagnostics", "waitAbort", "waitDeath"].includes(key))
    || !(source.module instanceof WebAssembly.Module) || typeof source.diagnostics !== "boolean") throw new Error("facadePrimaryConfiguration 形状非法");
  // layout 的完整 header/bounds 在 supervisor 关联唯一已登记 Memory 后校验。
  if (source.layout === null || typeof source.layout !== "object" || Array.isArray(source.layout)) throw new Error("facade primary layout 必须为对象");
  return { type: "facadePrimaryConfiguration", allocationId: 1, module: source.module, layout: source.layout as unknown as FacadeSlotLayout,
    diagnostics: source.diagnostics, ...(Object.hasOwn(source, "waitAbort") ? { waitAbort: source.waitAbort } : {}),
    ...(Object.hasOwn(source, "waitDeath") ? { waitDeath: source.waitDeath } : {}) };
}
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("facade primary 控制消息必须为对象");
  return value as Record<string, unknown>;
}
interface PoolSubmission { port: MessagePort; width: number; lifecycle: Int32Array }
export function parseFacadePrimaryConfigured(value: unknown): { type: "facadePrimaryConfigured"; pool?: PoolSubmission } {
  const source = record(value);
  if (source.type !== "facadePrimaryConfigured") throw new Error("facadePrimaryConfigured 形状非法");
  if (Object.keys(source).length === 1) return { type: "facadePrimaryConfigured" };
  if (Object.keys(source).length !== 2) throw new Error("facadePrimaryConfigured 形状非法");
  const pool = record(source.pool);
  if (!(pool.port instanceof MessagePort) || !(pool.lifecycle instanceof Int32Array) ||
      !(pool.lifecycle.buffer instanceof SharedArrayBuffer) || pool.lifecycle.length !== 1 ||
      typeof pool.width !== "number" || !Number.isSafeInteger(pool.width) || pool.width < 1) throw new Error("R+C 提交端非法");
  return { type: "facadePrimaryConfigured", pool: { port: pool.port, width: pool.width, lifecycle: pool.lifecycle } };
}
export function parseFacadePrimarySubstrate(value: unknown): FacadePrimarySubstrateMessage {
  const source = record(value);
  if (source.type !== "facadePrimarySubstrate" || Object.keys(source).some((key) => !["type", "module", "memory", "layout", "diagnostics"].includes(key))) throw new Error("facadePrimarySubstrate 形状非法");
  const { module, memory, diagnostics } = source;
  if (!(module instanceof WebAssembly.Module) || !(memory instanceof WebAssembly.Memory) || typeof SharedArrayBuffer !== "function" || !(memory.buffer instanceof SharedArrayBuffer) || typeof diagnostics !== "boolean") throw new Error("facadePrimarySubstrate 必须为真实 module/shared memory/diagnostics");
  const input = record(source.layout);
  const keys = ["baseAddr", "headerWords", "slotStride", "joinStride", "capacity", "genBits"] as const;
  if (Object.keys(input).length !== keys.length || Object.keys(input).some((key) => !(keys as readonly string[]).includes(key))) throw new Error("facade primary layout 形状非法");
  const values = keys.map((key) => {
    const result = input[key];
    if (typeof result !== "number" || !Number.isInteger(result) || result < 0 || result > 0xffffffff) throw new Error(`facade layout.${key} 必须为 u32`);
    return result;
  });
  const [baseAddr, headerWords, slotStride, joinStride, capacity, genBits] = values;
  if (baseAddr % 4 !== 0 || headerWords !== HEADER_WORDS || slotStride !== SLOT_STRIDE || joinStride !== JOIN_STRIDE || capacity === 0 || genBits < 1 || genBits > GEN_BITS_DEFAULT) throw new Error("facade primary layout 与槽协议不一致");
  return { type: "facadePrimarySubstrate", module, memory, diagnostics, layout: Object.freeze({ baseAddr, headerWords, slotStride, joinStride, capacity, genBits }) };
}
