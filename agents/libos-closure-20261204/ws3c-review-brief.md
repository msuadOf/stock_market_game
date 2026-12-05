# WS3c 独立复核

- 复核者：`step/step-5`，未参与 WS3c 实施。
- 工作树：`.worktree/libos-ws3-perf-actions-20261204`
- 只读，不修改文件；可运行验证。
- 输入：主仓 `agents/libos-closure-20261204/ws3c/report.md` 与当前 workflow/test diff。

## 必答问题
1. 所有 `run:` 与 `uses:` 步骤是否都在共享 300000ms 截止时间后无法启动；job 5 分钟硬上限是否覆盖安装/Checkout。
2. 普通测试、摘要、判定是否使用 min(remaining,10000ms)，artifact 上传是否受最终 guard 控制。
3. workflow 测试是否覆盖超期 guard、uses 前置 guard、job timeout=5。
4. Actionlint v1.7.7 是否有非空可审计输出且 0 诊断。
5. M1/M2/M4 是否保持关闭，摘要与判定合同是否回退。
6. 大 A 语义、最小范围、失败保留。
7. 是否仍有合并阻塞。

## 输出
主仓 `agents/libos-closure-20261204/ws3c-review.md`：先结论，分必须修/建议修/可接受，最后给可否合并。
