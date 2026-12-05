# WS3b 独立只读复核（2026-12-04）

## 结论

**暂不可合并。** M1、M2、M4 已关闭；M3 只实现了“长命令共享剩余预算”，尚未实现整批硬 wall-clock deadline。Checkout、工具链安装、普通测试、摘要和判定步骤不受共享截止时间约束，整批仍可能超过 300000ms，与项目长验收硬上限不一致。

本次仅生成本报告；未修改工作树源码、测试、配置或制品。未运行真实 cargo/wasm-pack 构建、真实 Browser/Native 采集或 GitHub Actions，因此不形成 5% 或 30% 性能达标结论。

## 必须修

### M3（部分关闭）· 共享 deadline 不是整批硬上限

- workflow 确实只创建一个截止时间，且构建、采集、边界测量等长命令改为读取剩余预算：`.github/workflows/libos-performance.yml:23-28、69-70、85-86、110-158`；`job timeout` 收紧为 10 分钟（`:16`），给清理留有余量。
- 但截止时间之后仍有不受它约束的步骤：Checkout（`:30-33`）、Node/Rust/pnpm/wasm-pack 安装（`:45-65`）、环境记录（`:88-102`）、普通测试（`:104-105`）、摘要（`:138-140`）和判定（`:160-163`）。其中测试、摘要、判定使用固定 10000ms，并不检查共享 deadline；`uses:` 步骤也没有批次级外部监督。
- 因此，如果安装或 Checkout 消耗超过 300 秒，workflow 不会在共享截止时间终止；只有后续第一个长命令才会因剩余预算耗尽而失败。此时整批已经越过 300000ms，job 的 600 秒上限不能替代批次 deadline。
- 现有 workflow 测试只筛选部分长命令（`scripts/performance/libos-performance-workflow.test.mjs:27-38`），没有覆盖“任意后续步骤都不得越过共享截止时间”或“超期后不得继续启动测试/摘要/判定”。
- 修复要求：为完整批次建立真正的外部硬截止监督，或使每个可能运行子进程的步骤都先检查并受剩余预算约束，且确保超期后不再启动任何后续验收步骤；测试应覆盖安装/短命令超期路径。10 分钟 job timeout 可继续作为清理和 artifact 上传余量，但不能充当批次 deadline。

## 建议修

### S1 · 独立复跑 Actionlint 的证据仍不足

- 实施报告记录了 Actionlint v1.7.7 在自定义 label 配置后退出码为 0（主仓 `agents/libos-closure-20261204/ws3b/03-actionlint-configured.exit`），配置为 `self-hosted-runner.labels: [libos-performance]`。
- 本次复核环境没有可执行的 `actionlint`，未能独立复跑；该证据日志为空。建议合并前补一份可审计的 Actionlint 输出，或由具备二进制的 CI 直接执行。Ruby YAML 解析和正则式 workflow 测试不能完全替代 Actions 语义检查。

### S2 · 固定 runner 仍是运行前提，不是代码保证

- `.github/workflows/libos-performance.yml:15` 使用专用 label，并记录 `RUNNER_NAME`（`:92`），但 label 可绑定多台机器。正式采样前仍应确认唯一 runner，或增加机器身份 allowlist；否则“同机器”只能依赖运维前提。

## 可接受

- **M1 已关闭。** 端到端判定器跨 Native/Browser 共享同一个 `measurementId` Set（`scripts/performance/libos-end-to-end-performance.mjs:97-102`），底层同侧重复和跨侧复用均拒绝（`scripts/performance/libos-paired-performance.mjs:117-119`）。UUID v4 `batchId/measurementId` 解析、同侧批次一致性及跨侧批次一致性均已实现（`:207-224`），并有同侧重复、跨侧复用、batchId 混配负控测试。
- **M2 已关闭。** 摘要跨侧共享 measurementId Set，并校验同侧与跨侧 batchId（`scripts/performance/libos-summarize-end-to-end.mjs:82-88`）；共享 context 包含 toolchain（`:15-16、89-90`），按目标锁定 features（`:91-96`），拒绝相同制品（`:97-100`），逐对完整 authority 深等（`:101-110`）。所有守卫均在 `summarizeSide` 和 `browserRelativePct` 之前；CLI 负控确认不可比较时退出码 2 且 stdout 为空（测试 `:186-215`）。未发现不可比较样本仍输出差值的路径。
- **M4 已关闭。** workflow 在采样前校验批准预算 SHA-256，复制到 `$RUNNER_TEMP/libos-performance/budget.json`，再次校验并生成 `budget.sha256`（`.github/workflows/libos-performance.yml:35-43`）；判定只读取外部副本（`:163`），artifact 上传整个外部目录（`:165-174`）。本次实测源码预算摘要与固定值 `ecdd66dd66ade92378f89e7522b476d968b375088662e551bd41124099833631` 一致；剩余预算 CLI 在截止时间耗尽时退出码为 1。
- **构建收据负控已补齐。** `scripts/performance/libos-build-end-to-end.test.mjs` 覆盖参数、源码、Native 制品、工具链、既有输出/收据、构建期间源码变化、Browser provenance/glue/制品清单漂移；采集器复用同一组校验函数。
- **workerCount 语义已明确。** `scripts/performance/libos-collect-end-to-end.mjs:175、296-299` 与 README 明确 `workerCount: 3` 是业务 runtime topology（1 Group + 2 Desk），不是进程或 Worker 总数。
- **大 A 语义未被改变。** 改动限于性能脚本、测试、README 和 workflow；未修改 engine、交易规则、沪深双 Desk 产品场景或 WS1/PAL 合同。测量 authority 仍来自真实产品运行事实。
- **失败保留方向正确。** 采集器每次成功运行后立即写 evidence，失败即停止且不发布最终收据（`scripts/performance/libos-collect-end-to-end.mjs:187-283`）；workflow 使用 `if: always()` 上传外部收据目录和日志（`.github/workflows/libos-performance.yml:165-174`）。
- **独立验证通过。** 本次运行 64/64 单测通过；`git diff --check`、全部 `scripts/performance/libos-*.mjs` 的 `node --check`、workflow Ruby YAML 解析均通过。未执行 Actionlint、真实构建、真实采集或 Actions。

## 可否合并

**当前不可合并。** 必须先修复 M3 的整批硬 deadline 缺口并由未实施改动的 agent 复核。M1、M2、M4 无需重复修改。代码合并与性能达标是两件事：真实 Actions 数据产生前，仍不得宣称 5% 边界成本或 30% 端到端性能达标。
