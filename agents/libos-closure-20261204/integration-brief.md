# native-wrapper 与 WS3 集成 brief

## 当前基线
- 主工作区：`dev`，HEAD `fa76235b`。
- native-wrapper 工作树：`.worktree/libos-native-wrapper-fixture-20261204`，分支 `fix/libos-native-wrapper-fixture-20261204`。
- WS3 工作树：`.worktree/libos-ws3-perf-actions-20261204`，分支 `feat/libos-ws3-perf-actions-20261204`。
- 两条分支均基于 `388f7f8b`，已通过独立复核。

## 目标
将 native-wrapper 修复与 WS3 性能工作流分别提交并合回 `dev`，保留全部证据，不覆盖主工作区无关改动。

## 精确步骤
1. native-wrapper：
   - 将主仓 `agents/libos-closure-20261204/native-wrapper/README.md` 移入分支同名目录；
   - 将主仓 `agents/libos-closure-20261204/native-wrapper-review.md`、`native-wrapper-brief.md` 移入分支 `agents/libos-closure-20261204/`；
   - 暂存 `scripts/wasm-panic/native-wrapper.test.mjs` 与 `agents/libos-closure-20261204/native-wrapper*`；
   - 提交：`test(engine): 修正原生 wrapper sysroot fixture 路径断言`。
2. WS3：
   - 将主仓所有 `agents/libos-closure-20261204/ws3*` 文件/目录移入 WS3 工作树同名路径；
   - 将主仓三个旧版未提交性能文件备份到 `.tmp/ws3-main-old-files-20261204/` 后移出工作树：
     `scripts/performance/libos-collect-performance.mjs`、`libos-collect-end-to-end.mjs`、`libos-collect-end-to-end.test.mjs`；
   - 暂存 WS3 工作树 `.github/workflows/libos-performance.yml`、`scripts/performance/**`、`agents/libos-closure-20261204/ws3*`；
   - 提交：`feat(test): 补齐 LibOS 端到端性能采集与门禁工作流`。
3. 合并：
   - 在主仓 `dev` 执行 `git merge --no-ff fix/libos-native-wrapper-fixture-20261204`；
   - 再执行 `git merge --no-ff feat/libos-ws3-perf-actions-20261204`；
   - 不 push、不 stash、不 checkout、不 reset。
4. 验证：
   - 记录两个 merge commit SHA；
   - `git status --short --branch`；
   - 对比备份旧版与合并后 WS3 版本，确认无独有改动丢失；
   - 在 `dev` 运行：
     - `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/wasm-panic/*.test.mjs`（当前实际 8/8；6/6 是旧基线，46/46 是失效预期，不再作为验收条件）；
     - WS3 全部单测（预期 73/73，case 10000ms，批次 300000ms）；
     - `git diff --check`。

## 中断点恢复（2026-12-04）
- native-wrapper 工作树已暂存 11 个目标文件，但 `git diff --cached --check` 因 `native-wrapper-review.md` 的 Markdown 行尾空格和 `native-wrapper/final.diff` 的原始 diff 空白停止；尚未提交或合并。
- 恢复时先规范化 `native-wrapper-review.md` 行尾空格，并把 `dev` 的 `.gitattributes` 证据 diff 空白规则同步到 native-wrapper 分支；重新暂存并检查后继续。
- WS3 尚未迁移证据、备份旧文件、提交或合并。

## 禁止
- 不修改 AGENTS/ROLE/memory、engine、交易规则、WS2 文件。
- 不删除备份，不覆盖无关未跟踪文件。
- 不 push。
