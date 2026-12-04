# WS3c 派工：关闭 WS3b M3 整批 deadline

## 目标
让性能 workflow 的任意步骤都不得在共享 300000ms 截止时间之后启动，并保留 artifact 上传清理余量。

## 修复要求
1. job `timeout-minutes` 收紧为 5，作为最外层硬上限。
2. 保留唯一共享截止时间文件。
3. 每个可能启动子进程的 `run:` 步骤（包括预算冻结、工具版本校验、环境记录、普通测试、摘要、判定）开头调用 `libos-remaining-budget.mjs`；耗尽即失败并跳过后续步骤。
4. 每个 `uses:` 步骤前增加轻量 deadline guard（Checkout、Node/Rust/pnpm/wasm-pack 安装均覆盖）。
5. artifact 上传前加最终 guard；仅当仍有预算时上传，避免超期后继续清理。可保留 `if: always()` 结合 guard output。
6. workflow 测试覆盖：截止时间后 guard 失败、后续步骤不启动、uses 步骤均有前置 guard、job timeout=5。
7. 补一份非空 Actionlint v1.7.7 输出（配置自定义 label），保存退出码。

## 文件范围
- `.github/workflows/libos-performance.yml`
- `scripts/performance/libos-performance-workflow.test.mjs`
- 必要 helper/测试
- 证据写主仓 `agents/libos-closure-20261204/ws3c/`

## 验收
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 scripts/performance/libos-performance-workflow.test.mjs
# Actionlint v1.7.7 + 全部 WS3 单测回归
```

## 回传
- M3 根因与修复、deadline guard 覆盖表、Actionlint 原始输出、测试结果、未决问题。
