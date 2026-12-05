# WS3b 实施报告（2026-12-04）

## 范围与结果

- 工作树：`.worktree/libos-ws3-perf-actions-20261204`
- 仅修改 `scripts/performance/**` 与 `.github/workflows/libos-performance.yml`；未修改 WS1/PAL、夹具、engine、AGENTS/ROLE/memory。
- 未执行 commit、push、stash、checkout。
- brief 验收：**58/58 通过**。
- 含新增构建收据测试的扩展验收：**64/64 通过**。
- Actionlint v1.7.7（配置自定义 self-hosted label 后）：**通过，0 诊断**。
- `git diff --check`、变更 Node 文件 `node --check`、Ruby YAML 解析、剩余预算 CLI、批准预算外部冻结 smoke：**通过**。
- 未运行真实 cargo/wasm-pack 构建、真实 Browser/Native 采集或 GitHub Actions；本报告不形成 5% 或 30% 性能达标结论。

## M1 · measurementId 跨侧复用

**根因**

`libos-end-to-end-performance.mjs` 对 Native/Browser 分别调用 `validateLibosReceipt`，每次隐式创建新的 `Set`，因此同一 `measurementId` 可跨侧复用；端到端入口也未解析 `batchId`，无法拒绝批次混配。

**修复**

- `libos-paired-performance.mjs` 的 `validateLibosReceipt` 接受调用方提供的共享 `measurementIds` Set。
- 新增 UUID v4 `batchId/measurementId` 解析与同侧批次一致性校验。
- 端到端判定器跨两侧共享同一个 Set，并比较两侧批次标识。
- 摘要层同样跨两侧共享 Set。
- 新增同侧重复、跨侧复用、批次混配负控测试。

## M2 · 摘要层合同漂移

**根因**

摘要仅比较部分 context 与 authority 窗口字段，未锁定 toolchain、目标 features、制品身份和完整 authority；因此不可比较样本仍会计算并输出 `browserRelativePct`。

**修复**

- 摘要共享 context 增加 `toolchain`。
- 按目标锁定 Native `["host-parity"]`、Browser `[]`。
- 拒绝两侧相同 `artifactSha256`。
- 逐对要求完整 `authority` 深等，并在诊断中给出首个漂移字段。
- 跨侧共享 `measurementId` Set，保留批次一致性校验。
- 所有可比性守卫均在 `summarizeSide` 与 `browserRelativePct` 计算前执行；CLI 负控确认不可比较时 stdout 为空。
- 新增 toolchain、features、artifact、完整 authority、measurementId 复用与 CLI 无差值输出测试。

## M3 · 整批共享 300000ms deadline

**根因**

workflow 每个长命令独立启动 `run-long-validation.mjs 300000`，没有批次级截止时间，整批最坏耗时可超过 300000ms。

**修复**

- workflow 第一步创建 `$RUNNER_TEMP/libos-performance/deadline-epoch`，值为 `date +%s + 300`。
- 新增 `libos-remaining-budget.mjs`：读取共享截止时间，计算剩余毫秒，封顶 300000ms，耗尽时显式失败。
- 所有长命令先计算 `remaining`，再交给 `run-long-validation.mjs "$remaining"` 监督。
- job timeout 收紧为 10 分钟，给进程树终止与清理保留余量。
- workflow 测试断言只创建一个共享截止时间，且所有长命令使用剩余预算，而非仅出现多个 `300000`。

## M4 · 正式预算外部副本

**根因**

正式 workflow 直接把源码树内的 `libos-end-to-end-budget-v1.json` 传给判定器，无法证明判定使用采样前固定的外部预算。

**修复**

- 在 workflow env 固定批准预算 SHA-256：`ecdd66dd66ade92378f89e7522b476d968b375088662e551bd41124099833631`。
- 采样前校验源码预算摘要，复制到 `$RUNNER_TEMP/libos-performance/budget.json`，再次校验副本并生成 `budget.sha256`。
- 判定器只读取外部 `budget.json`。
- artifact 上传目录包含预算副本、预算摘要、summary 与 comparison。
- 预算未批准（哈希不匹配）时 workflow 在采样前明确失败，不回退源码树预算。

## 建议修

- **Actionlint**：使用 v1.7.7 验证 workflow。首次运行因 actionlint 不认识自定义 label `libos-performance` 而失败；使用证据目录中的 `actionlint.yaml` 声明该 self-hosted label 后通过，0 诊断。
- **workerCount 语义**：采集器注释、`parameters.concurrency.workerCountNote` 与 README 明确 `workerCount: 3` 是业务 runtime topology（1 Group + 2 Desk），不是进程或 Worker 总数。
- **构建收据负控**：新增 `libos-build-end-to-end.test.mjs`，覆盖参数、源码、Native 制品、工具链、既有输出/收据、构建期间源码变化、Browser provenance/glue/制品清单漂移；构建与采集器复用同一组收据校验函数。

## 红绿证据

| 阶段 | 证据 | 结果 |
|---|---|---|
| 原始基线 | `00-baseline.log` | 51/51 通过 |
| 新负控红态 | `01-red.log` | 49/57，8 失败 |
| 构建测试红态 | `01-red-build.log` | 缺少收据校验导出，失败 |
| 既有 Native 输出红态 | `01-red-existing-output.log` | 缺少拒绝，失败 |
| 聚焦绿态 | `02-green-focused.log` | 63/63 通过 |
| brief 最终验收 | `04-brief-acceptance.log` | 58/58 通过 |
| 扩展最终验收 | `05-extended-acceptance.log` | 64/64 通过 |
| Actionlint 配置后 | `03-actionlint-configured.log` | 通过，0 诊断；源日志为空（Actionlint 无输出），此处明确记录；完整复跑见 `../ws3c/06-actionlint-rerun.log` |
| 静态检查 | `06-static-checks.log` | 全部通过 |

## 未决问题

1. **独立复核未执行**：本会话没有可用的非实施者 subagent；按项目门禁，仍需未实施改动的 agent 对完整 diff 做独立复核。
2. **固定 runner 前提仍需落实**：workflow 使用专用 label 并记录 `RUNNER_NAME`，但 label 将来可绑定多台机器；正式采样前仍需唯一 runner 注册确认或机器身份 allowlist。
3. **真实性能证据未产生**：未运行真实构建、Browser/Native 采集或 Actions，不能宣称 5% 边界成本或 30% 端到端性能达标。
