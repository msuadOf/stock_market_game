# WS3b 派工：修复性能复核 M1–M4

## 前置
- 工作树：`.worktree/libos-ws3-perf-actions-20261204`
- 复核报告：主仓 `agents/libos-closure-20261204/ws3/review.md`
- 实施 subagent：`step/step-5`
- 不得修改 WS1/PAL/夹具、engine、AGENTS/ROLE/memory；不得 commit/push/stash/checkout。

## M1 · measurementId 跨侧复用
- 端到端判定器跨 Native/Browser 共享同一个 `measurementId` Set。
- 增加同侧重复、跨侧复用、批次混配拒绝测试。

## M2 · 摘要层合同漂移
- 摘要拒绝 toolchain、目标 features、artifactSha256、完整 authority、measurementId、batchId 不一致。
- 不可比较样本不得计算/输出 `browserRelativePct`。
- 补对应负控测试。

## M3 · 整批共享 300000ms deadline
- workflow 建立进程外共享 deadline；后续长命令只使用剩余预算。
- 可用 `date +%s` 记录截止时间，并用统一 wrapper/脚本计算 remaining；每个子命令仍由 `run-long-validation.mjs` 监督。
- workflow 测试断言共享截止时间，而非仅出现多个 `300000`。

## M4 · 正式预算外部副本
- 运行前把经批准的 `libos-end-to-end-budget-v1.json` 复制到 `$RUNNER_TEMP`，记录 SHA-256，判定只使用外部副本。
- 上传预算副本与摘要。
- 若预算未批准，明确失败或标记 not-asserted，不得静默使用源码树预算。

## 建议修
- 补 Actionlint（或等价仓库校验）证据。
- 明确 `workerCount:3` 是业务 runtime topology，不是进程/Worker 总数。
- 补构建收据负控测试（参数不匹配、源码变化、输出已存在、provenance/glue 漂移）。

## 验收
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 --test-concurrency=4 \
  scripts/performance/libos-collect-end-to-end.test.mjs \
  scripts/performance/libos-end-to-end-performance.test.mjs \
  scripts/performance/libos-paired-performance.test.mjs \
  scripts/performance/libos-boundary-cost.test.mjs \
  scripts/performance/libos-summarize-end-to-end.test.mjs \
  scripts/performance/libos-performance-workflow.test.mjs
```

## 回传
- M1–M4 根因与修复、红绿日志、Actionlint/静态检查、未决问题。
- 证据写主仓 `agents/libos-closure-20261204/ws3b/`。
