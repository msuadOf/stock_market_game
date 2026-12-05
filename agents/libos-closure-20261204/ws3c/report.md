# WS3c 实施报告（2026-12-04）

## 范围

- 工作树：`.worktree/libos-ws3-perf-actions-20261204`
- 本批修改：
  - `.github/workflows/libos-performance.yml`
  - `scripts/performance/libos-performance-workflow.test.mjs`
- 证据目录：主仓 `agents/libos-closure-20261204/ws3c/`
- 未修改 WS1/PAL、夹具、engine、AGENTS/ROLE/memory。
- 未执行 commit、push、stash、checkout。

## M3 根因与修复

**根因**

WS3b 只为构建、采集等长命令计算共享剩余预算；Checkout、Node/Rust/pnpm/wasm-pack 安装、环境记录、普通测试、摘要和判定仍可在 300000ms 截止时间之后启动。job timeout 为 10 分钟，也无法替代批次 deadline。

**修复**

1. job `timeout-minutes` 从 10 收紧为 5，作为最外层硬上限。
2. 保留唯一共享截止时间文件 `$RUNNER_TEMP/libos-performance/deadline-epoch`，仍只创建一次。
3. 初始化后的所有 `run:` 步骤在启动子进程前检查共享预算：
   - Checkout 前无法使用尚未检出的 Node helper，直接读取唯一 deadline 文件并显式失败；
   - 其余步骤调用 `libos-remaining-budget.mjs "$LIBOS_PERF_DEADLINE"`；
   - guard 失败时步骤非零退出，GitHub Actions 默认失败即跳过后续步骤。
4. 普通测试、摘要和判定使用 `min(剩余预算, 10000ms)` 启动 `run-with-deadline.mjs`，同时保留普通命令 10 秒上限和共享批次 deadline。
5. 6 个 `uses:` 步骤均有紧邻前置 guard：Checkout、Node、Rust、pnpm、wasm-pack、artifact upload。
6. artifact 上传前增加 `if: always()` 最终 guard；只有 `allowed=true` 才上传，截止时间耗尽时输出 `allowed=false` 并跳过上传。

## Guard 覆盖表

| 步骤 | 前置约束 | 超期行为 |
|---|---|---|
| Initialize shared performance deadline | 创建唯一截止时间文件，作为 guard 数据源 | 不适用 |
| Checkout | 直接比较 `date +%s` 与 `deadline-epoch` | 非零退出，跳过 Checkout |
| Freeze approved end-to-end budget | `libos-remaining-budget.mjs` | 非零退出，跳过冻结 |
| Setup Node | `libos-remaining-budget.mjs` | 非零退出，跳过安装 |
| Install pinned nightly-2026-09-05 | `libos-remaining-budget.mjs` | 非零退出，跳过安装 |
| Setup pinned pnpm | `libos-remaining-budget.mjs` | 非零退出，跳过安装 |
| Install pinned wasm-pack | `libos-remaining-budget.mjs` | 非零退出，跳过安装 |
| Install locked Node dependencies | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Verify locked tool versions | `libos-remaining-budget.mjs` | 非零退出，跳过校验 |
| Install Playwright Chromium | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Record runner and CPU contract | `libos-remaining-budget.mjs` | 非零退出，跳过记录 |
| Test collectors and adjudicators | `min(剩余预算, 10000ms)` + `run-with-deadline.mjs` | 不启动或由进程树 deadline 终止 |
| Build Native performance artifact | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Build Browser product WASM | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Build Native boundary probe | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Build Browser boundary probe | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Collect product Native and Browser receipts | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Summarize product receipts | `min(剩余预算, 10000ms)` + `run-with-deadline.mjs` | 不启动或由进程树 deadline 终止 |
| Collect Native boundary costs | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Collect Browser boundary costs | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Verify Browser boundary contracts | 剩余预算 + `run-long-validation.mjs` | 不启动或由进程树 deadline 终止 |
| Judge product end-to-end budget | `min(剩余预算, 10000ms)` + `run-with-deadline.mjs` | 不启动或由进程树 deadline 终止 |
| Upload performance receipts and logs | `if: always()` 最终 guard，输出 `allowed` | 无预算时 `allowed=false`，跳过上传 |

## Actionlint v1.7.7

配置：`agents/libos-closure-20261204/ws3c/actionlint.yaml`

```text
self-hosted-runner:
  labels:
    - libos-performance
```

首次运行发现 4 个 `SC2034`（仅 guard 的步骤给 `remaining` 赋值但未使用），原始输出保存在 `04-actionlint-initial.log`，退出码 1。已改为直接调用 helper 后复跑。

最终原始输出（`04-actionlint.log`）：

```text
$ actionlint -version
1.7.7
installed by downloading from release page
built with go1.23.4 compiler for linux/amd64
$ actionlint -config-file agents/libos-closure-20261204/ws3c/actionlint.yaml .github/workflows/libos-performance.yml
exit_code=0
```

## 测试结果

| 验证 | 结果 | 证据 |
|---|---|---|
| 新覆盖红态 | 5/10 通过，5/10 失败 | `01-red.log`、`01-red.exit` |
| 聚焦 workflow 测试 | 10/10 通过 | `02-green-focused.log`、`02-green-focused.exit` |
| 全部 WS3 单测回归 | 73/73 通过 | `03-ws3-regression.log`、`03-ws3-regression.exit` |
| Actionlint v1.7.7 | 退出码 0，0 诊断；补录实施者已独立复跑 | `04-actionlint.log`、`04-actionlint.exit`、`06-actionlint-rerun.log` |
| 静态检查 | `git diff --check`、Node `--check`、Ruby YAML 解析通过 | `05-static-checks.log`、`05-static-checks.exit` |

WS3 回归使用 9 个 `libos-*.test.mjs` 文件并发、单 case 10000ms、整批进程树 300000ms deadline：workflow 本身为 7 个文件、69/69；加入 `libos-performance-window.test.mjs` 与 `libos-collect-performance.test.mjs` 后为 73/73，不是 4 个文件。全目录 `scripts/performance/*.test.mjs` 为 109/109；其中 `market-ui-report.test.mjs` 的 5 个 suite 已包含在其 13 个 tests 中，不重复计入 tests 总数。

| 计数口径 | 文件范围 | 结果 | 复跑证据 |
|---|---|---|---|
| workflow 回归 | 7 个 workflow 相关测试文件 | 69/69 | `06-counts-69.tap.log` |
| WS3 回归（不含 collect-performance） | workflow 7 文件 + `libos-performance-window.test.mjs` | 72/72 | `06-counts-72.tap.log` |
| WS3 全回归 | workflow 7 文件 + `libos-performance-window.test.mjs` + `libos-collect-performance.test.mjs` | 73/73 | `06-counts-73.tap.log`、`03-ws3-regression.log` |
| performance 全目录 | `scripts/performance/*.test.mjs` | 109/109；5 suites 不重复计入 tests | `06-counts-109.tap.log` |

未运行真实 cargo/wasm-pack 构建、真实 Browser/Native 采集或 GitHub Actions。

## 未决问题

1. **独立复核尚未执行**：本会话没有可用的非实施者 subagent 工具；按项目门禁，仍需未实施改动的 agent 对完整 diff 复核大 A 语义、必要性、边界测试和跨层一致性。
2. **固定 runner 仍是运维前提**：workflow 使用专用 label 并记录 `RUNNER_NAME`，但 label 可绑定多台机器；正式采样前仍需确认唯一 runner 或增加机器身份 allowlist。
3. **真实性能证据未产生**：本轮只验证 workflow 约束和单测，不能宣称 5% 边界成本或 30% 端到端性能达标。
