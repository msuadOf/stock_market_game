# WS3 派工：关键性能 Actions 化

## 身份与工具
- 实施 subagent：`step/step-5`
- 不得修改 WS1 夹具文件、AGENTS.md、ROLE.md、memory、engine 业务或交易规则。
- 不得 commit/push；创建工作流文件不等于运行 Actions，运行前必须由 L0 确认推送权限。

## 目标
1. 评估 `perf/libos-collector-v2` 与当前未提交采集器，选择最小可维护集合。
2. 只保留关键性能测试：
   - 产品端到端 Native Server API/WS vs Browser shared-memory WASM：吞吐、tick p50/p95、CPU/tick。
   - LibOS 关键边界成本：clock、buffered recv、spawn/join、shutdown wake（只保留有判定价值的项）。
3. 新增手动 GitHub Actions workflow，在固定 Linux runner 上构建并采集，上传 JSON 收据与摘要。
4. 本地只跑小样本冒烟和全部采集器/判定器单测，不做正式性能结论。
5. 保持预算先于采样，不为通过而改阈值；features/toolchain/authority/制品不一致必须拒绝判定。

## 文件范围
- `scripts/performance/**`
- `scripts/fixtures/libos-product-scenario*`
- `scripts/libos-product-parity.mjs`（仅在采集必需时）
- `.github/workflows/libos-performance.yml`（新）
- `agents/libos-closure-20261204/ws3/**`

## 实施步骤
1. 阅读 `perf/libos-collector-v2` 的 17 个未合入提交，列出保留/舍弃/重写清单及理由。
2. 先写 workflow 与采集器最小用例的失败测试，再实现。
3. workflow 使用 `workflow_dispatch`，固定 runner、工具链、CPU 集和构建参数；每个长命令由 `run-long-validation.mjs 300000` 监督。
4. 上传 artifact：`native.json`、`browser.json`、`comparison.json`、`parameters.json`、构建日志与负载记录。
5. 本地 smoke 使用短窗口，明确标注“非正式”。

## 验收
```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 --test-concurrency=4 \
  scripts/performance/libos-collect-end-to-end.test.mjs \
  scripts/performance/libos-end-to-end-performance.test.mjs \
  scripts/performance/libos-paired-performance.test.mjs \
  scripts/performance/libos-boundary-cost.test.mjs

node scripts/run-long-validation.mjs 300000 -- \
  node scripts/performance/libos-build-end-to-end.mjs native 8
node scripts/run-long-validation.mjs 300000 -- \
  node scripts/performance/libos-build-end-to-end.mjs browser 8
```

工作流语法使用 Actionlint 或仓库现有检查验证；未推送前不得声称 Actions 已运行。

## 回传
- 保留/舍弃/重写清单。
- 改动文件与 workflow 路径。
- 本地单测与 smoke 结果。
- 需要在 Actions 中确认的输入、secrets、runner 与预算文件。
- 未决问题。
