# LIBOS Quickfix 独立复核

- 日期：2026-12-06
- 角色：未参与本批修改的独立只读复核者
- 工作树：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-final-gate-quickfix-20261206`
- HEAD：`6f668d504a4c824c00f76e7f36fea104591045e4`
- 基准：`82c49e1083f83170bd52580b4771a0c85d199da2`
- 范围：上述两提交间完整 diff，共 29 个文件；已读 quickfix brief 与 final-gate preaudit。未修改代码、未执行 Git 变更。

## 结论

**通过本次 Quickfix 独立复核，可合并该 quickfix 提交；这不等于整个 LibOS 最终门禁或完整回归已通过。**

六项指定检查均满足：6 个生成绑定的差异仅为 Rust 源注释同步（无类型/字段/联合成员漂移），`types:check` exit 0；fixture 满足精确 wasm-bindgen 0.2.122 合同且三项强断言未弱化，11/11 通过；Web lint 两条 warning 均修复且 exit 0；相关 Clippy exit 0；未发现本批无关重构或 allow/默认值掩盖；未发现交易语义或大 A 语义变化。

## 必须修

无。

## 建议修

1. 全仓 `cargo fmt --all --check` 仍为 exit 1，涉及约 60 处既有格式差异（例如 `packages/engine/examples/driver_semantics_probe.rs`、`packages/libos/src/pal/native.rs`、`packages/libos/tests/terminology_guard.rs`）。这些文件均不在本批 diff 中，不是本提交引入；本提交修改的 Rust 文件单独 `rustfmt --check` 已全部通过。若最终验收要求完整 `pnpm lint` 全绿，应另开最小范围格式修复，不能把当前全仓格式门误报为已通过。
2. `types:check` 的 `cargo test -p engine export_bindings` 仍输出 5 个 engine warning（unused import/dead code），但绑定生成及最终 stale 校验通过。这不阻断本 quickfix；完整门禁状态应如实保留这些 warning。

## 可接受

- 格式与 Clippy 修正仅落在 brief 允许的 29 个相关文件内；移动既有实现/测试模块、类型别名提取、`Box` 化大错误/大 enum、`is_multiple_of` 替换均直接对应预审 lint，无无关重构。
- `usePausePreferences` 将 `options.storage` 固定为挂载时生命周期所用值并补齐依赖；未引入默认 storage 或静默回退。
- checkpoint Worker 将 TLS teardown 的存在性检查移出 `finally`，避免覆盖原始异常；未删除 teardown，也未吞错。
- Desktop/server 的 `Box<HostFailure>`、`Box<SessionError>` 等仅调整错误表示尺寸，未改变错误码、首错顺序或已提交前缀交接逻辑；测试仍检查原错误载荷。
- 生成绑定仅有注释更新，准确同步既有历史数据只保留日 K、旧 `bars` 字段兼容的合同，没有改变 wire 字段、存档兼容、金额、价格、回购、T+1、税费或撮合规则。
- 未新增 `allow(...)`，未用 `unwrap_or_default` 或默认值掩盖错误；唯一新增 `unwrap_or_else` 保持原 panic 语义。
- fixture 的新增导出清单是强化能力检查，不是放宽断言；copy/symlink/LICENSE 原断言逐字保留。

## 验证与原始结果

| 检查 | 命令 | 原始结果 |
|---|---|---|
| 提交与工作树 | `git rev-parse HEAD`；`git status --short` | HEAD 为 6f668d50；工作树干净 |
| 类型 | `PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- env PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH CARGO_BUILD_JOBS=32 bash scripts/corepack-pnpm.sh types:check` | exit 0；185 个 export_bindings 用例通过；最终 stale 校验无输出。日志 `/tmp/step-bash-7aa6cdd6bd58b04f.log`；上述 5 个 engine warning 保留 |
| frontend fixture | `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 --test-isolation=none scripts/frontend-build.test.mjs` | exit 0；tests 11 / pass 11 / fail 0 / cancelled 0 / skipped 0，duration_ms 581.498317；copy、symlink、LICENSE 三个目标用例均具名通过 |
| Web lint | `node scripts/run-with-deadline.mjs 10000 -- env PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH bash scripts/corepack-pnpm.sh --filter web lint` | exit 0；原始输出 `$ oxlint --deny-warnings`，无 warning/error |
| Clippy | `CARGO_BUILD_JOBS=32 node scripts/run-long-validation.mjs 300000 -- cargo clippy --locked --workspace --all-targets -- -D warnings` | exit 0；原始输出 `Finished dev profile ... in 0.55s`，无剩余诊断 |
| 本批 Rust 格式 | `rustfmt --edition 2021 --check <本批修改的全部 .rs>` | exit 0 |
| 全仓 Rust 格式（附加） | `cargo fmt --all --check` | exit 1；仅本批之外既有文件差异，日志 `/tmp/step-bash-57b740b8d631c954.log` |
| diff 空白 | `git diff --check 82c49e1083f83170bd52580b4771a0c85d199da2 6f668d50` | exit 0；无输出 |
| 绑定类型漂移 | 对 6 个生成 TS 的完整 diff 过滤文档/空行 | 无剩余类型、字段或联合成员变更 |
| allow/默认值审查 | 本批新增行匹配 `allow(`、`unwrap_or*`、`#[default]`、`unimplemented!`、`todo!` | 仅新增 panic 型 `unwrap_or_else`，无问题 |
