export async function instantiate() {
  return {
    libos_pal_teardown() {},
    __wbindgen_thread_destroy() {},
    libos_pal_task_panicked(token) { globalThis.controlDiagnosticCalls.push(['panicked', token]); return Number(globalThis.controlDiagnosticPanicked); },
    libos_pal_fatal_task(...args) { globalThis.controlDiagnosticCalls.push(args); },
    libos_pal_complete(token) { globalThis.controlDiagnosticCalls.push(['complete', token]); return 1; },
  };
}
