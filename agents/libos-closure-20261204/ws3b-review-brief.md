# WS3b 独立复核

- 复核者：`step/step-5`，未参与 WS3b 实施。
- 工作树：`.worktree/libos-ws3-perf-actions-20261204`
- 只读，不修改文件；可运行验证。
- 输入：主仓 `agents/libos-closure-20261204/ws3/review.md`、`ws3b/report.md` 与当前工作树 diff。

## 必答问题
1. M1：端到端判定与摘要是否跨侧共享 measurementId Set，拒绝同侧重复、跨侧复用、batchId 混配。
2. M2：摘要是否拒绝 toolchain、目标 features、相同制品、完整 authority、measurementId/batchId 漂移，且不可比较时不输出差值。
3. M3：workflow 是否建立整批共享 300000ms deadline，后续命令只使用剩余预算，job timeout 是否留清理余量。
4. M4：正式预算是否采样前固定 SHA、复制到 RUNNER_TEMP、判定只用外部副本并上传。
5. Actionlint、构建收据负控、workerCount 语义是否落实。
6. 大 A 语义、最小范围、失败保留与跨层合同。
7. 是否仍有合并阻塞。

## 输出
主仓 `agents/libos-closure-20261204/ws3b-review.md`：先结论，分必须修/建议修/可接受，最后给可否合并。
