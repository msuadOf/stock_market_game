#!/bin/sh
# 在全新目录内构建，所有改动只在该目录的受控 std 副本中生效。
set -eu
out=$(realpath -m "${1:?需要新的构建目录}")
mkdir "$out"
cd "$(dirname "$0")"
repo=$(cd ../../../.. && pwd -P)
rustc_bin=$(rustup which --toolchain nightly-2026-09-05 rustc)
node ../../tools/prepare-pal-sysroot.mjs "$rustc_bin" "$out/sysroot"
# Only this probe's private std exposes the exact mpsc parker word. No hook in wait/unpark.
std_src="$out/sysroot/lib/rustlib/src/rust/library/std/src"
cat >> "$std_src/sys/sync/thread_parking/futex.rs" <<'RS'
#[cfg(target_arch = "wasm32")]
impl Parker {
    pub(crate) fn probe_wait_word(&self) -> usize { self.state.as_ptr() as usize }
}
RS
cat >> "$std_src/thread/thread.rs" <<'RS'
#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
extern "C" fn probe_current_wait_word() -> usize {
    crate::thread::current().inner.as_ref().parker().probe_wait_word()
}
RS
rustc +1.96.1 "$repo/scripts/wasm-panic/rustc-wrapper.rs" -o "$out/wrapper"
export RUSTC_WRAPPER="$out/wrapper" WASM_PANIC_SYSROOT="$out/sysroot" CARGO_TARGET_DIR="$out/target"
cargo +nightly-2026-09-05 --config "$repo/apps/web-wasm/.cargo/config.toml" build \
  --locked --release --target wasm32-unknown-unknown -j "${CARGO_BUILD_JOBS:-8}"
bindgen=${WASM_BINDGEN:-"$HOME/.cache/.wasm-pack/wasm-bindgen-cargo-install-0.2.122/wasm-bindgen"}
test "$("$bindgen" --version)" = "wasm-bindgen 0.2.122"
"$bindgen" --keep-lld-exports --target web --out-dir "$out/pkg" \
  "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/pal_browser_contract.wasm"
