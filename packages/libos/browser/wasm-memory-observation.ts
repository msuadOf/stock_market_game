export const captureMemoryBufferGetter = () => typeof WebAssembly === "object" && typeof WebAssembly.Memory === "function"
  ? Object.getOwnPropertyDescriptor(WebAssembly.Memory.prototype, "buffer")?.get : undefined;
export const captureSharedByteLengthGetter = () => typeof SharedArrayBuffer === "function"
  ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")?.get : undefined;
