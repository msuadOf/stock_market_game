export async function instantiate() {
  return {
    libos_pal_teardown() {},
    __wbindgen_thread_destroy() {},
    libos_pal_fatal_task(...args) { globalThis.controlAbortCalls.push(args); },
    libos_pal_task_panicked(token) {
      globalThis.controlAbortCalls.push(["panicked", token]);
      return Number(globalThis.controlAbortPanicked);
    },
    libos_pal_panic_message() { return globalThis.controlAbortDiagnostic.pointer; },
    libos_pal_panic_message_len() { return globalThis.controlAbortDiagnostic.length; },
    libos_pal_panic_message_truncated() { return Number(globalThis.controlAbortDiagnostic.truncated); },
  };
}
