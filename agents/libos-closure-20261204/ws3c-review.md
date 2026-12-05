# WS3c 独立复核（2026-12-04）

## 结论

**通过，可合并。** 本次未发现必须修问题。WS3c 已关闭 WS3b 遗留的 M3：workflow 在唯一共享 300000ms 截止时间后拒绝启动后续 `run:` 和 `uses:` 步骤，job 同时设置 5 分钟最外层硬上限；普通测试、摘要和判定使用 `min(remaining, 10000ms)`；artifact 上传受最终 guard 控制。M1、M2、M4 未回退，摘要与判定合同保持一致。

复核者为未参与实施的独立 agent。除本报告外，未修改主仓或工作树的实现、测试、配置或制品；未执行 commit、push、stash、checkout。

## 必须修

无。

## 建议修

1. **正式采样前落实固定 runner 身份。** 当前专用 label 和 `RUNNER_NAME` 记录是有效审计信息，但 label 将来可绑定多台机器。建议在运行前置检查中增加机器身份 allowlist，或在运维配置中保证该 label 只注册一台获批 runner。此项是正式性能采样的前提，不阻塞本次 workflow 代码合并。
2. **明确 self-hosted runner 的 Node 前置条件。** Checkout 后的预算冻结、Node setup 前的 guard，以及 artifact 最终 guard 都调用仓库内 Node helper。建议在 README 或 runner 就绪检查中明确 runner 必须已有可执行的 Node；否则这些 guard 会在 Setup Node 之前因缺少 `node` 而失败。当前未取得 runner 缺少 Node 的证据，因此不列为合并阻塞。

## 可接受

### 1. 共享 deadline、`run:`/`uses:` 与 job 硬上限

- `.github/workflows/libos-performance.yml:23-28` 只创建一次 `$RUNNER_TEMP/libos-performance/deadline-epoch`，值为初始化时刻加 300 秒，并通过 `GITHUB_ENV` 共享。
- Checkout 前无法使用尚未检出的 helper，workflow 直接用 `date +%s` 读取并比较同一 deadline 文件，超期非零退出（`:30-37`）。
- 初始化后的其余 `run:` 步骤均在启动实际工作前调用 `libos-remaining-budget.mjs`；长命令再把剩余值交给 `run-long-validation.mjs`，没有重新获得独立的 300000ms 预算。
- 6 个 `uses:` 步骤均有紧邻前置 guard：Checkout、Node、Rust、pnpm、wasm-pack、artifact upload。
- `timeout-minutes: 5` 位于 job 级（`:16`），覆盖 Checkout、安装、采集、摘要、判定和上传，并作为共享 guard 之外的最外层硬终止。
- 这里的保证是“deadline 检查通过后才启动步骤”，不是原子锁；guard 与实际 action 启动之间的极小调度窗口由 job 5 分钟硬上限兜底。未发现绕过共享 deadline 的步骤。

### 2. 普通命令 min deadline 与 artifact guard

- 普通测试（`:140-145`）、摘要（`:178-183`）、判定（`:203-208`）均先把 `remaining` 截到 10000ms，再调用 `run-with-deadline.mjs`。
- artifact 最终 guard 使用 `if: always()`，有预算时写 `allowed=true`，无预算时写 `allowed=false`（`:210-219`）。
- upload 自身也是 `if: always()`，但额外要求 `steps.artifact-deadline.outputs.allowed == 'true'`（`:221-229`），因此超期不会开始上传。
- 上传路径覆盖外部预算副本、预算摘要、逐次 evidence、最终收据、summary、comparison 和构建/采集日志；`if-no-files-found: error` 避免静默丢失 artifact。

### 3. workflow 测试覆盖

`libos-performance-workflow.test.mjs` 的 10 项测试覆盖：

- 剩余预算封顶与超期显式失败；
- 唯一共享 deadline 与所有长命令使用剩余预算；
- 采样前冻结批准预算、判定只读外部副本、失败也上传；
- job `timeout-minutes: 5`；
- 除初始化外每个 `run:` 的前置预算检查；
- 每个 `uses:` 的紧邻前置 guard；
- 已过期 deadline 下 guard 退出码为 1，且后续 marker 命令不执行；
- artifact 最终 guard 和 `allowed` 输出合同。

测试是源码结构断言与真实 bash 超期负控的结合，不是仅检查 workflow 中出现了 `300000` 字符串。

### 4. M1/M2/M4 与跨层合同未回退

- **M1 关闭：** 判定器跨 Native/Browser 共享 `measurementIds` Set，并校验 UUID v4 `batchId/measurementId`、同侧批次一致性和跨侧批次一致性；同侧重复、跨侧复用、batchId 混配均有负控。
- **M2 关闭：** 摘要跨侧共享 measurementId Set，校验 toolchain、按目标锁定的 features、不同 artifactSha256、逐对完整 authority 深等；所有守卫均在 `summarizeSide` 和 `browserRelativePct` 之前。CLI 负控确认不可比较时退出码 2 且 stdout 为空。
- **M4 关闭：** workflow 在采样前校验批准预算 SHA-256，复制到 `$RUNNER_TEMP`，再次校验副本并生成 `budget.sha256`；判定只使用外部副本，artifact 包含副本和摘要。复核实测源码预算 SHA-256 与固定值 `ecdd66dd66ade92378f89e7522b476d968b375088662e551bd41124099833631` 一致。
- 大 A 语义未变化：本批只涉及性能 workflow、采集/构建/摘要/判定脚本及测试，未修改 engine、交易规则、PAL、WS1 夹具或业务入口；真实产品场景仍从沪深双 Desk 的受理、成交和日结事实提取 authority。

### 5. 最小范围与失败保留

- 完整 diff 限定在 `.github/workflows/libos-performance.yml` 和 `scripts/performance/**`，未混入无关功能或交易语义修改。
- 失败路径没有 `continue-on-error` 或静默 fallback。采集器每次成功运行后立即写 evidence，失败即停止且不发布最终收据；workflow 在预算允许时上传已保留的 evidence 和日志。尚未产生的 witness 无法保留，但未发现删除或覆盖失败证据的路径。

## 验证

所有验证均在 `.worktree/libos-ws3-perf-actions-20261204` 执行；测试并发 4、单 case 10000ms、整批进程树 deadline 300000ms。

| 验证 | 实际结果 |
|---|---|
| 73 项 WS3 单测 | **73/73 通过，0 失败，0 跳过**；duration 1192.946005ms |
| Actionlint | v1.7.7；使用 `agents/libos-closure-20261204/ws3c/actionlint.yaml` 检查目标 workflow，**exit 0，0 诊断** |
| `git diff --check` | 通过 |
| 15 个变更/新增 Node 文件 `node --check` | 全部通过 |
| Ruby YAML 解析 | 通过 |
| workflow/test 摘要绑定 | workflow `ab0cd9110d1a786e6839b2473d9b56306b4530d66b0262352e1bae781112215e`；workflow test `922072d92c3494eebbc326a1bf864f8ccb10871e7e6a5cfaed933853c25a35d7`，与实施证据一致 |

Actionlint 在 0 诊断时本身不输出诊断行；独立复跑保留了版本输出和 `actionlint_exit=0`，可与实施证据 `04-actionlint.log` 对照审计。首次复跑因从 worktree 使用主仓相对配置路径而报配置路径不存在，改为绝对路径后成功；这是复核命令路径问题，不是 workflow 诊断。

未运行真实 cargo/wasm-pack 构建、真实 Browser/Native 采集或 GitHub Actions，因此本次结论仅覆盖代码、测试和 workflow 约束，不构成 5% 边界成本或 30% 端到端性能达标证据。

## 可否合并

**可合并。** 无合并阻塞；建议修属于正式采样前的运维/runner 就绪事项。
