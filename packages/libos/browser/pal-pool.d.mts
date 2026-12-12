import type { WasmLifecycleObservation } from "./wasm-lifecycle-observation.ts";
export type PoolEvent = Extract<WasmLifecycleObservation, { type: "childSpawn" }> | { type: "childExit"; slot: number; gen: number; workerId: number };
import type { Submission } from "./pal-imports.mjs";
export function startProductPool(settings: Omit<Submission, "lifecycle"> & { module: WebAssembly.Module; adapter: string; observe: boolean },
  options: { signal: AbortSignal; observe: (event: PoolEvent) => void }): Promise<{
  settings: Submission; port: MessagePort; terminated: Promise<never>; abort(reason: unknown): Promise<void>; close(): Promise<unknown>;
}>;
