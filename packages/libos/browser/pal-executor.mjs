import { palImports } from "./pal-imports.mjs";

self.onmessage = async ({ data: { settings } }) => {
  try {
    const adapter = await import(/* @vite-ignore */ settings.adapter);
    const imports = palImports(settings, true, (message) => self.postMessage(message));
    self.onmessage = async ({ data: { job, sequence } }) => {
      let stage = "registration";
      try {
        const wasm = await adapter.instantiate(settings, imports, job.stack, job.name);
        stage = "entry";
        wasm.libos_pal_enter(job.token);
        wasm.libos_pal_teardown();
        wasm.libos_pal_stamp(job.token);
        wasm.__wbindgen_thread_destroy();
        stage = "receipt";
        self.postMessage({ done: true, token: job.token, sequence });
      } catch (error) {
        // trap 后不再进入此实例的 Rust 栈。Control Worker 在独立实例公布故障并退役槽。
        try {
          self.postMessage({ error: String(error), stage, token: job.token, sequence });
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
