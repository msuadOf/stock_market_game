# LibOS closure 集成独立复核

日期：2026-12-04  
复核范围：`fa76235b..9d9f269a` 完整合并 diff  
复核者：未参与实施的独立 agent  
工作目录：`/data1/baiyifan/workplace/stock_market_game`

## 结论

**代码实现可通过，但 WS3 证据门禁尚未关闭，暂不能认定本批完全验收完成。**

- native-wrapper 的 fixture 修复最小且未弱化断言；独立复跑通过。
- WS3 M1–M4 的实现与负控测试通过；共享 deadline、外部预算和摘要可比性均有实际代码与测试覆盖。
- 未发现大 A 交易语义变化，也未发现无关业务文件或旧版性能文件被误合入。
- 原必须修问题集中在证据完整性；R1/R2 已完成补录与口径修正，但尚待独立复核，现有结论不替代复核。
- **可以继续 WS2。** WS2 与上述性能证据补录无代码依赖；WS3 正式性能采样及闭环声明仍应等待独立复核和真实 Actions 数据。

## 补录状态（2026-12-04）

- R1 已修复：已从两个指定工作树补录 `native-wrapper/`、`ws3b/`、`ws3c/` 原始 `.log`，并使用 `/tmp/ws3c-actionlint.kyHgD4/actionlint` 独立复跑 Actionlint v1.7.7；版本、命令、配置、stdout/stderr 与退出码见 `ws3c/06-actionlint-rerun.log`。
- R2 已修复：wasm-panic 当前口径为 8/8，6/6 标记为旧基线、46/46 标记为失效预期；WS3 69/69、72/72、73/73 与 performance 全目录 109/109 已复跑并保存 TAP。
- 以上补录与文档修正**尚未经过未实施本次改动的独立 agent 复核**，不能据此关闭证据门禁。

## 原必须修（R1/R2 已修复，待独立复核）

### R1 · 红绿测试与 Actionlint 原始证据缺失（已修复，待独立复核）

`native-wrapper/` 与 `ws3b/`、`ws3c/` 提交的是 `.exit`、报告和少量 diff，但报告引用的 `.log` 均不在提交中，例如：

- `native-wrapper/red-test.log`、`fixture-created-assertion-failure.log`、`green-test.log`、`full-wasm-panic-test.log`；
- `ws3b/00-baseline.log`、`01-red*.log`、`05-extended-acceptance.log`、`03-actionlint-configured.log`；
- `ws3c/01-red.log`、`03-ws3-regression.log`、`04-actionlint*.log`、`05-static-checks.log`。

这使以下结论无法从合并后的仓库独立审计：

1. 红灯是否确因预期断言失败，而非 setup/import 错误；
2. 实际执行的测试数量与用例清单；
3. Actionlint 的版本、目标文件、配置和完整诊断输出；
4. 静态检查具体覆盖范围。

现有 `04-actionlint.exit=0` 与报告中的三行摘录不足以替代原始 Actionlint 输出；本复核环境也没有可执行的 `actionlint`，无法独立复跑。

**修复要求：** 补交对应原始日志或等价的可审计输出，包含命令、版本、完整 stdout/stderr、退出码；随后由独立复核者重新核对摘要与文件哈希。不得只补写结论性 Markdown。

### R2 · 既有测试数量证据不一致，需纠正记录（已修复，待独立复核）

同一 `scripts/wasm-panic/*.test.mjs` 集合在不同记录中分别为 6/6、8/8，集成 brief 还预期 46/46：

- `native-wrapper-review.md` 与 README 记录 6/6；
- 本次独立复跑实际为 8/8；
- `integration-brief.md` 预期 46/46。

这不是当前产品代码失败，但说明旧证据与当前测试清单没有可靠对应关系。应明确当前实际用例清单，并把 46/46 标记为失效预期或说明其来源，不能继续作为验收条件。

## 建议修

1. **补充备份哈希与来源说明。** 三个旧文件均存在于 `.tmp/ws3-main-old-files-20261204/`，且未进入本次 diff；但没有备份时原始哈希记录，无法密码学证明备份与移出前字节完全一致。建议将三个当前备份的 SHA-256、备份时间和来源记录到持久证据目录。当前备份文件 SHA-256 为：
   - `libos-collect-performance.mjs`: `d5a935a204ab1fac283f3f8e8022cde2228b821ad563d36d93e9db08a890857e`
   - `libos-collect-end-to-end.mjs`: `9854d268a35c676be2a643b763ee6bf32b2bc49e25dd34c80cd1b7b6a6e98232`
   - `libos-collect-end-to-end.test.mjs`: `06886e187485465631d0fa122af2264d8ad7206f1fdea415754094b0e9bd8021`
2. **落实固定 runner 身份。** 专用 label 与 `RUNNER_NAME` 记录是审计信息，但不能阻止 label 将来绑定多台机器。正式采样前应增加机器身份 allowlist，或以运维配置保证唯一获批 runner。
3. **明确 Setup Node 前的 Node 前置条件。** Checkout 后预算冻结、Node setup 前 guard 和 artifact 最终 guard 都调用 Node helper；runner 必须预装可用 Node，否则 guard 本身会失败。建议写入 runner 就绪检查或 README。
4. **保留批次收尾余量。** job 的 300 秒上限与共享 300 秒 deadline 同源，实际截止时间还会受到 job 启动到初始化之间开销影响。可考虑让 job 硬上限略大于共享 deadline，以便失败诊断和上传；当前设计没有发现绕过 deadline 的步骤，因此不列为阻塞。

## 可接受

### native-wrapper 最小 fixture 修复

- 唯一业务代码改动是测试导入 `mkdir` 并创建 wrapper 已要求的真实 sysroot；未修改 `rustc-wrapper.rs` 或产品行为。
- 新增 `--remap-path-prefix` 使用完整数组 `deepEqual`，保留原 `--sysroot`、特殊字符、空参数和拒绝路径断言，是加强而非弱化。
- 本次独立复跑聚焦测试 1/1 通过；`scripts/wasm-panic/*.test.mjs` 为 8/8 通过，0 失败、0 跳过。

### WS3 M1–M4

- **M1：** 端到端判定器跨 Native/Browser 共享 `measurementIds` Set；UUID v4 `batchId/measurementId`、同侧批次一致性和跨侧批次一致性均已实现，并有同侧重复、跨侧复用、batchId 混配负控。
- **M2：** 摘要跨侧共享 measurementId Set，校验 toolchain、按目标锁定的 features、不同 artifactSha256、完整 authority 深等；所有守卫发生在 `summarizeSide` 与 `browserRelativePct` 之前。CLI 不可比较路径退出码 2 且 stdout 为空。
- **M3：** workflow 只创建一个共享截止时间；长命令使用剩余预算，普通测试、摘要与判定使用 `min(remaining, 10000ms)`；所有 `run:` 在启动工作前 guard，6 个 `uses:` 均有前置 guard，job 设 5 分钟硬上限。workflow 测试包含真实 bash 超期负控，不只是字符串匹配。
- **M4：** workflow 在采样前校验批准预算 SHA-256，复制到 `$RUNNER_TEMP`，再次校验副本并生成 `budget.sha256`；判定只读外部副本，artifact 包含预算副本和摘要。当前源码预算 SHA-256 与 workflow 固定值一致：`ecdd66dd66ade92378f89e7522b476d968b375088662e551bd41124099833631`。

### 范围、备份与大 A 语义

- 完整 diff 为 58 个文件，限定在 native-wrapper 测试、WS3 性能脚本/workflow/测试和相关 agent 证据。
- 未修改 engine、交易规则、PAL、WS1 夹具、业务入口、存档/API 契约；未发现大 A 语义变化。
- 三个主仓旧版性能文件均有本地备份，未出现在 `fa76235b..9d9f269a` diff 中；新版本是在其基础上的受控替换，未发现旧版独有功能被直接丢弃。`libos-collect-performance.mjs` 的差异仅为增加可选 paths 参数并限定 untracked/diff 范围。
- workflow/test SHA-256 与 `ws3c/changed-files.sha256` 一致。

## 验证

本次复核未修改源码、测试、配置或 Git 状态；仅新增本报告。

| 验证 | 实际结果 |
|---|---|
| native-wrapper 聚焦测试 | 1/1 通过 |
| `scripts/wasm-panic/*.test.mjs` | 8/8 通过，0 失败，0 跳过 |
| WS3 九组测试 | 73/73 通过，0 失败，0 跳过；duration 933.635585ms |
| 变更 Node 文件 `node --check` | 全部通过 |
| workflow Ruby YAML 解析 | 通过 |
| `git diff --check fa76235b..9d9f269a` | 通过，无输出 |
| 剩余预算耗尽负控 | 退出码 1，明确报告共享截止时间已耗尽 |
| Actionlint | 原独审未执行；补录实施者已用固定 v1.7.7 复跑，exit 0、0 诊断，待独立复核 |

未执行真实 cargo/wasm-pack 构建、真实 Browser/Native 采集或 GitHub Actions。因此本结论不构成 5% 边界成本或 30% 端到端性能达标证据。

## 可否继续 WS2

**可以。** R1/R2 是 WS3 验收证据问题，不改变 WS2 的业务代码、接口或大 A 语义，也未发现本批改动污染 WS2 文件。继续 WS2 时，WS3 应并行补录原始证据；在证据补齐和独立复核前，不应宣称 WS3 已完整闭环或性能已达标。
