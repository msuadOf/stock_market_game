#!/bin/sh
# WS4：浏览器侧 deferred reclamation 严格合同（真实 Chromium + verification-harness wasm 制品）。
# 依据：agents/wasm-tombstone-followup/browser-fixture/README.md 的受控 sysroot 约定；
# 与 batch.sh 同链，唯一差别是本脚本只跑 --deferred-contract（WS4 目标），不跑整批。
# 外部 supervisor 必须把整批及进程树限制在 300 秒内。
set -eu
: "${WASM_PANIC_SYSROOT:?必须指定受控 sysroot}"
: "${CARGO_TARGET_DIR:?必须指定独立 Cargo target 目录}"
: "${WASM_PKG:?必须指定验证包目录}"
: "${CARGO_BUILD_JOBS:?必须显式指定 Cargo 并发数}"
if [ -n "${RUSTC_WRAPPER:-}" ] || [ -n "${RUSTC_WORKSPACE_WRAPPER:-}" ]; then
  printf '%s\n' '已有 rustc wrapper，拒绝覆盖' >&2
  exit 1
fi
if [ -e agents/wasm-tombstone-followup/browser-fixture/pkg ] || [ -L agents/wasm-tombstone-followup/browser-fixture/pkg ]; then
  printf '%s\n' 'fixture pkg 已存在，拒绝覆盖' >&2
  exit 1
fi
work_dir=$(mktemp -d "${TMPDIR:-/tmp}/stock-ws4-contract.XXXXXX")
cleanup() {
  if [ -L agents/wasm-tombstone-followup/browser-fixture/pkg ]; then rm agents/wasm-tombstone-followup/browser-fixture/pkg; fi
  rm -rf "$work_dir"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
export RUSTUP_TOOLCHAIN=nightly-2026-09-05
rustc scripts/wasm-panic/rustc-wrapper.rs -o "$work_dir/rustc-wrapper"
export RUSTC_WRAPPER="$work_dir/rustc-wrapper"
printf 'WS4 deferred-contract：CARGO_BUILD_JOBS=%s，共享 wall-clock deadline=300s\n' "$CARGO_BUILD_JOBS"
wasm-pack build apps/web-wasm --target web --dev --out-dir "$WASM_PKG" --features verification-harness
node scripts/run-long-validation.mjs 300000 -- \
  node agents/wasm-tombstone-followup/browser-fixture/run.mjs --deferred-contract
