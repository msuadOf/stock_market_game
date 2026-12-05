export function requireTimeOrigin(): number;
export interface Submission {
  width: number;
  lifecycle: Int32Array;
  memory: WebAssembly.Memory;
  origin: number;
}
export function palImports(settings: Submission, blocking: boolean, submit: (message: unknown) => void): {
  pal_parallelism(): number;
  pal_submit(token: number, stack: number, ptr: number, length: number): number;
};
