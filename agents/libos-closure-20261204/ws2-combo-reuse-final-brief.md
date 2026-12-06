# WS2 combo/reuse 最终验收修复

日期：2026-12-06

## 背景

WS2 分支 `feat/libos-ws2-final-20261204` 的产品事实对照、关停/free-restart、deferred/lifecycle 均已通过；唯一未通过项是指定 `combo/reuse`。

原始失败证据：

- `.worktree/libos-ws2-final-20261204/agents/libos-closure-20261204/ws2-remaining-acceptance/99-report.json`
- `03-combo.log`
- `00-context.txt`

## 已确认根因

- 初始有效 frontend receipt 由 `jobs=8` 构建；
- combo 使用 `jobs=32` 调用 `verifyReusableFrontendDist`；
- `frontend-build-identity.mjs` 将 `jobs` 纳入 identity，导致 `FRONTEND_DIST_REUSE_MISS`；
- 回退 `frontend-build` 后 dist 缺 glue，最终 `FRONTEND_DIST_GATE_RED`。

此前“`WASM_PKG` 泄漏到产品回退构建”的结论不被日志支持：产品路径使用 `process.env`，internal worker 的 `work.env` 只传给 verification fixture。不要再围绕该误判增加防御逻辑。

## 目标

- 让 combo 复用已绑定当前源码的产品 dist 时，按 receipt 自身记录的 `jobs` 校验 identity，而不是强制使用 combo 的 `jobs=32`；
- 若确实需要回退构建，回退与 post-build 校验必须使用相同 jobs；
- 保持产品 dist/provenance/glue/shared-memory 门禁；
- 保留原始失败证据，不覆盖；
- 使用外部 `300000ms` supervisor、`jobs=32` 重跑指定 combo；
- 通过标准：exit 0、`frontend_dist_reuse=true`、无 `FRONTEND_DIST_GATE_RED`、dist 含匹配 glue、无残留进程。

## 文件范围

- `scripts/verify-wasm-thread-combo.mjs`
- `scripts/frontend-build-identity.mjs`
- `scripts/verify-wasm-thread-combo.test.mjs`
- `scripts/frontend-dist-reuse.test.mjs`
- 必要文档

## TDD 与验收

1. 先写失败测试：receipt jobs=8、combo jobs=32 时应命中 reuse，不得 MISS。
2. 最小实现：复用校验默认采用 receipt 的 buildArgs.jobs；显式传 jobs 时仍严格校验。
3. 运行相关短测、全目录 performance 测试、`node --check`、`git diff --check`、actionlint。
4. 重跑指定 combo，保存完整命令、wall-clock、退出码、资源采样和新证据；不覆盖原始 03 证据。
5. 提交分支，不 push、不 merge。提交后由未实施者独立复核。
