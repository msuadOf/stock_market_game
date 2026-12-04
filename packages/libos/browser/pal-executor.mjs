import { palImports } from "./pal-imports.mjs";

function panicDiagnostic(wasm, token, settings) {
  const pointer = wasm.libos_pal_panic_message(token);
  if (pointer === 0) return {};
  if (!Number.isSafeInteger(pointer) || pointer < 0) throw new Error("panic 诊断地址非法");
  const length = wasm.libos_pal_panic_message_len(token);
  if (!Number.isSafeInteger(length) || length < 0 || pointer + length > settings.memory.buffer.byteLength) {
    throw new Error("panic 诊断长度或地址越界");
  }
  const panicMessage = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(settings.memory.buffer, pointer, length).slice());
  return { panicMessage, panicMessageTruncated: wasm.libos_pal_panic_message_truncated(token) !== 0 };
}

self.onmessage = async ({ data: { settings } }) => {
  try {
    const adapter = await import(/* @vite-ignore */ settings.adapter);
    const imports = palImports(settings, true, (message) => self.postMessage(message));
    self.onmessage = async ({ data: { job, sequence } }) => {
      let stage = "registration";
      let wasm;
      try {
        wasm = await adapter.instantiate(settings, imports, job.stack, job.name);
        stage = "entry";
        wasm.libos_pal_enter(job.token);
        const diagnostic = panicDiagnostic(wasm, job.token, settings);
        wasm.libos_pal_teardown();
        wasm.libos_pal_stamp(job.token);
        wasm.__wbindgen_thread_destroy();
        stage = "receipt";
        self.postMessage({ done: true, token: job.token, sequence, ...diagnostic });
      } catch (error) {
        // trap 后不再进入此实例的 Rust 栈。Control Worker 在独立实例公布故障并退役槽。
        try {
          const diagnostic = wasm ? panicDiagnostic(wasm, job.token, settings) : {};
          self.postMessage({ error: String(error), stage, token: job.token, sequence, ...diagnostic });
          self.close();
        } catch (deliveryError) {
          // async 消息回调的 rejection 不会上报为 Worker.onerror，转成交由父级观察的异常。
          setTimeout(() => { throw deliveryError; }, 0);
        }
      }
    };
    self.postMessage({ ready: true });
  } catch (error) {
    self.postMessage({ error: String(error), stage: "registration" });
    self.close();
  }
};
