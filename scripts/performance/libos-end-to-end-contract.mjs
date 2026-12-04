// 端到端对照的锁定构建合同：工具链相同，显式 features 按目标分别核对。
export const TOOLCHAIN = "nightly-2026-09-05";
export const TARGET_FEATURES = Object.freeze({
  native: Object.freeze(["host-parity"]),
  browser: Object.freeze([]),
});
