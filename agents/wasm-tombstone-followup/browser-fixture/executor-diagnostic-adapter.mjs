export async function instantiate(settings) {
  const message = settings.panicMessage;
  const bytes = message === undefined ? null : new TextEncoder().encode(message);
  if (bytes) new Uint8Array(settings.memory.buffer, 4, bytes.length).set(bytes);
  return {
    libos_pal_enter() { if (settings.trap) throw new Error('RuntimeError: unreachable'); },
    libos_pal_teardown() {},
    libos_pal_stamp() {},
    __wbindgen_thread_destroy() {},
    libos_pal_panic_message() { return bytes ? 4 : 0; },
    libos_pal_panic_message_len() { return bytes?.length ?? 0; },
    libos_pal_panic_message_truncated() { return Number(settings.truncated ?? false); },
  };
}
