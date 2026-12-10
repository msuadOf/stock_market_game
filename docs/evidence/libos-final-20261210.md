# LibOS 最终证据清单（2026-12-10）

## 1. 范围与引用基线

本清单只做证据定位、结果摘录和完整性核验，不复制大段原始 JSON，也不改变任何交易语义或门禁口径。

| 项目 | 值 |
| --- | --- |
| 文档仓库分支 | `main` |
| 文档生成时仓库 HEAD | `759403dd4bca95f9a08fdcb0f0217e7cf3b15c0d` |
| 最终 Action headSha | `c62a635049dce955b4fa6711d9d5735fae438a94` |
| WS2 验收 headSha | `dd1f16799ed2a716b064714068ff8435015c5533` |
| Action 结论 | `success` |
| Action workflow | `LibOS Performance` |
| Action 触发方式 | `workflow_dispatch` |
| Action 时间 | `2026-12-10T17:42:18Z` 创建，`2026-12-10T17:53:19Z` 完成 |

三个 HEAD 不同是证据快照身份，不应混用：本文件由 `759403dd` 引入；Action 产物来自 `c62a6350`，WS2 本地验收来自 `dd1f1679`。

## 2. 持久引用与访问方式

本清单引用的原始证据目录未纳入 Git，不是 tracked 文件；其中 JSON 还命中 `.gitignore:130` 的 `/agents/**/*.json`。因此本文件用于持久引用这些易随工作区清理而消失的 `agents/` 证据，并通过下表 SHA-256 做完整性核验。

Action artifact 可通过 GitHub URL 访问：

- Action run：<https://github.com/msuadOf/stock_market_game/actions/runs/48607394677>
- Artifact 名称：`libos-performance-48607394677-1`
- Artifact ID：`16434717602`
- Artifact 大小：`2471623` bytes
- 过期状态：`expired=false`
- Artifact ZIP API：<https://api.github.com/repos/msuadOf/stock_market_game/actions/artifacts/16434717602/zip>

下文使用两个本地证据根路径缩写：

- `A` = `agents/libos-closure-202adt08/final-closure-20261210/formal-action-run-48607394677/libos-performance-48607394677-1/_temp/libos-performance/`
- `W` = `agents/libos-closure-202adt08/ws2-current-head-20261210/combo-reuse-dd1f1679-node24/run-20261210T180909Z/`

## 3. 最终 Action 关键结果

### 3.1 comparison

证据：`A/comparison.json`、`A/summary.json`、`A/summary.txt`。

| 项目 | 结果 |
| --- | --- |
| schema | `libos-end-to-end-comparison-v2` |
| 总判定 | `pass=true`，`failures=[]` |
| Native / Browser sourceSha | 均为 `c62a635049dce955b4fa6711d9d5735fae438a94` |
| sourceTreeSha256 | `427d260eb56d80a0583e7d2f11d3193517ec396af49fe3d322ebb9f3c46bd3e7` |
| lockSha256 | `f22ffa50ce8f2852b119406040adeeef781189089a1d81f481ad46f02497ff9d` |
| workloadSha256 | `da08a197bddd3312da69b4dafb9007645f215f81fc303c476fad638349310b79` |
| Native artifactSha256 | `cd1b973b99e3b3855278a8198230dbf5ff129892265951bc2ba7b8ad8fee0798` |
| Browser artifactSha256 | `d70b2ae1357c1851631f5a9c0f90440eba913e94ffae997d4518578faa778800` |
| 测量规模 | 3 对；warmup 8 ticks；measured 240 ticks；CPU set `0-3` |
| Native 版本 | `v24.18.0` |
| Browser 版本 | `153.0.8010.12` |

三对中位数：

| 指标 | Native | Browser |
| --- | ---: | ---: |
| throughput（tick/s） | 94.373287 | 290.630790 |
| tick p50（ns） | 3068872 | 1805000 |
| tick p95（ns） | 13404449 | 4415000 |
| CPU/tick（ns） | 3041666.666667 | 10291666.666667 |
| throughput CV | 4.030481% | 7.521479% |

CPU/tick 口径：Native 为 server 进程 CPU，Browser 为 Chromium 整组进程 CPU，均非 WASM engine-only CPU。跨宿主 rise 仅用于诊断，`asserted=false`。

正式回归门槛中位数：`throughputLossPct=-199.576095`、`p50RisePct=-38.681256`、`p95RisePct=-66.388581`；Native 与 Browser CPU/tick 最大值均低于各自上限。跨端性能汇总仍保留 artifact 的“仅供观察”banner。

### 3.2 budget

证据：`A/budget.json`、`A/budget.sha256`。

- `budget.json` SHA-256：`c667f117d22b6805ea3a97b28d6e6ab95a5b4b9ba2b69168c70968cd4927b66e`
- `budget.sha256` 记录值与实际 `sha256sum budget.json` 一致。
- 门槛：`throughputLossPct=30`、`p50RisePct=30`、`p95RisePct=30`、`nativeCpuPerTickMaxNs=5000000`、`browserCpuPerTickMaxNs=20000000`。

boundary 评估另在各自 JSON 内记录实际使用的 budget digest，不能与上面的 end-to-end `budget.json` 文件 SHA 混为一谈：

| boundary 目标 | verdict | budgetSha256 |
| --- | --- | --- |
| native | `pass` | `38c05a864108cc1d5ff99b83dbfdfcb1a85376e24efd00016057f7a51feb2347` |
| browser | `pass` | `839a246a0a59ea9cb67e0071979b8f63b775d124a8cbfd43fb253c3267b6f81f` |

### 3.3 boundary

证据：`A/boundary-native.json`、`A/boundary-browser.json`。两者 `budgetEvaluation.verdict` 均为 `pass`，列出的 case 也全部为 `pass`。

| 目标 | case | median delta（ns/op） | resolution-adjusted interval（ns/op） | limit（ns/op） |
| --- | --- | ---: | --- | ---: |
| native | `clock-now` | 0.020020 | `[-0.016113, 0.042557]` | 1.068386 |
| native | `buffered-recv` | -0.021393 | `[-0.214401, 0.069244]` | 1.843972 |
| native | `spawn-join` | -21.437500 | `[-149.125000, 101.406250]` | 1598.908594 |
| native | `shutdown-wake` | 49.652344 | `[-122.675781, 187.460938]` | 735.344141 |
| browser | `clock-now` | 3.051758 | `[1.831055, 4.882813]` | 11.474609 |
| browser | `buffered-recv` | 10.375977 | `[8.544922, 12.207031]` | 23.651123 |

### 3.4 browser contracts

证据：`A/boundary-browser-contracts.json`。

- schema：`libos-browser-contracts-v1`
- host：Chromium `153.0.8010.12`
- worker：`cross-origin-isolated-dedicated-worker`
- clock witness：probeVersion `2`，operations `32`
- `contractsPassed`：`clock-duration`、`worker-delivery`、`coordinator-delivery`

### 3.5 authority digest

证据：`A/comparison.json` 的三对 `authority` 对象。

三对 authority 深等，且以下 digest 各自全组唯一：

- tick 范围：`61..300`
- `lastCommittedSeq=4756`
- `activeGroups=1`
- Desk exchanges：`Shanghai`、`Shenzhen`
- `playerAccepts=24`，`npcOrders=1589`
- authority digest（`factsSha256`）：`70f96405973382cd06f21c6a829c7c8b243945b013d5b89a3d1794ff16a081d6`
- `readyReceiptSha256`：`9e7f29935b1cb3f565c3951cbf532d934b1b37649ef1cb2a2ae951d6032b3e7c`

## 4. WS2 当前 HEAD 构建与 combo/reuse 验收

证据根路径：`W`。机器可读摘要为 `W/04-metrics.json`，完整说明为 `W/summary.md`，顺序与计数摘录为 `W/07-counts-and-residuals.txt`。

### 4.1 退出码与结果

| 阶段 | 退出码 | 耗时 | 关键结果 |
| --- | ---: | ---: | --- |
| 正式 frontend build | 0 | 259 s | 仅运行一次；`pnpm install --frozen-lockfile`、release WASM、`tsc --build --force`、Vite production build 均成功 |
| 正式 receipt 预检 | 0 | — | `RECEIPT_PRECHECK_VALID`；receipt schema/hash、identity、provenance/capability、dist 白名单与 hash、release/shared-memory 门禁通过 |
| supervised browser combo/reuse | 0 | 194 s | `green=true`、`red=[]`、`skipped=[]`；`lock-matrix` 与 `browser-combo` 均 green |

构建后 receipt SHA-256：`7a1e9cf590d6e68d3a3dda7f49fba1495bac468df9f384103039e0d17947be09`；dist SHA-256：`b79681e367854a4c514d8a1d8500d054e7815bbc4918dff100883cd404debf41`。

### 4.2 reuse / rebuild / full-host 实际顺序

1. 正式 frontend build 先检查 WASM package reuse，因 `Rust build source identity drifted` 得到 reuse miss，随后实际执行 wasm-pack release 构建；这是本轮唯一产品侧 WASM rebuild。
2. release WASM 校验、TypeScript forced build、Vite production build 与 dist release WASM 校验依次完成，正式 build 退出 0。
3. 正式 receipt 预检退出 0，确认本轮 Node24 dist 可复用。
4. combo 启动后，日志第 28 行出现 `[combo/frontend-dist] reuse`，复用刚构建的正式 dist；combo 内产品 dist rebuild 为 0。
5. 日志第 39 行确认真实产品 dist host/tick：`dist=true`、`crossOriginIsolated=true`，时间从 `第1日09:15:00` 推进到 `第1日09:15:01`。
6. 日志第 49 行启动真实 Browser 长验收：`parallelCases=3`、`availableCpus=128`、`sharedDeadlineMs=300000`。
7. 独立 verification-harness 的 Rust/wasm-pack 构建与产品侧并行推进；它没有调用正式 `frontend-build.mjs`，不能误报为第二次产品构建。
8. 日志第 658 行完成 full-host 故障注入：`failurePending → nativeError → termination → failure → lifecycle(releaseUnknown) → terminal(unknown)`，`fullHostFailure=true`。这是主动验证故障路径的预期标记，不是 combo 失败。
9. 日志第 659 行输出最终 green 摘要，combo 退出 0。

计数核验：`frontendDistReuse=1`、`frontendDistReuseMiss=0`、`frontendDistBuilt=0`、`frontendBuildInvocations=0`、`gateRed=0`、`verificationHarnessBuilds=1`、`fullHostFailureTrue=1`、`finalComboGreenSummary=1`。

收尾：HEAD 仍为 `dd1f16799ed2a716b064714068ff8435015c5533`，tracked status 为 0 字节；无相关残留进程、combo lock、`4179/5173` 监听或 `/tmp/stock-combo-*` 目录。

## 5. 关键证据文件 SHA-256

以下路径分别相对于 `A` 和 `W`。这些哈希用于核验本地原始证据；Action artifact 的远程身份另由 run ID、artifact ID 和 GitHub API 定位。

### 5.1 Action artifact

| 文件 | SHA-256 |
| --- | --- |
| `summary.txt` | `9f10cc43a39fc22c9a0450ae1964afa2b582ce111e11fb133bff912c31809290` |
| `summary.json` | `2d09ca902c57307b36f04fd79556440bc88bc5457505e492e18d3bb93eeb196c` |
| `comparison.json` | `d644f0b4793f6801535d034d183f7a1fb2098ba4a2b295d56ba65cb609085b2d` |
| `boundary-native.json` | `4669b1da5fe3459ebdbdc704126259c4bf7a1ab33543ee7bed436613d9258fce` |
| `boundary-browser.json` | `15f84857e873e9bdae1c045806c187f7cdc8c9dd152c9f491e7c9b24d18efb31` |
| `boundary-browser-contracts.json` | `cb919619788d4cff428bcc6c373bba1ba49e4f3bb5f77390dc456f30948ff1d9` |
| `budget.json` | `c667f117d22b6805ea3a97b28d6e6ab95a5b4b9ba2b69168c70968cd4927b66e` |
| `budget.sha256` | `cb5e8fe39d9bb8c23e7c69a3af49b675cfc268c3f7babf5ef913dd218c6ecb81` |
| `end-to-end/parameters.json` | `86e8972c43f35dcb4458f90542f05fa4e3b42b72e2265924031b1a44127795eb` |
| `end-to-end/native.json` | `ee833b3017c4886229d6ef66bb8f5f52f1a1b4d08ba457446958e716b6d58fc4` |
| `end-to-end/browser.json` | `98780578b4feec540d39474824dcf846b2d35d9e3f90ac243f25fa2887662efb` |

### 5.2 WS2 验收

| 文件 | SHA-256 |
| --- | --- |
| `summary.md` | `3694e381b8d017d12ccd046d3abfac81065c5ca047aca7625a91b4e6c28816fb` |
| `01-baseline.txt` | `99d07c7f64465e3e490700c7e1ead99d6c7870a68111b26ed68cd5a14f41cf44` |
| `02-build.command.txt` | `8852b680e3c84f9f2575c622dc5d5680aae084b677b666397a0c5ee488622481` |
| `02-build.exit` | `9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa` |
| `02-build.log` | `02a0a6553cd497d9f307148dc4f166433f61481045418807db80f1cce8998788` |
| `03-receipt-precheck.command.txt` | `8bbce15dab4a331fcb715ec00d26fd44afe34cb95a17ded9c1da40bc2b364357` |
| `03-receipt-precheck.exit` | `9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa` |
| `03-receipt-precheck.log` | `7b6f91ed745ec5cb639e0c79c5ecf65d3997efd5f383ce8dad8b69e79d1528a3` |
| `04-combo.command.txt` | `f1ff0a4b85fd3cc5383c56c2d5e7aaa654e5ecb0719ea866ad28a0322bc4d615` |
| `04-combo.exit` | `9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa` |
| `04-combo.log` | `8119f058c59dbf80ef73c43c7090f8f5b957dffe5d43dce693b8613d86a2f75e` |
| `04-metrics.json` | `63e4d317f236ca4bd8c5b32e5d7c50aa9701fe75e80bed2f61131732a1a665e1` |
| `07-counts-and-residuals.txt` | `3dce8c98d25a99e4f07dc8d8bd0a2d062000695466bf90c0cb8e13d215d48ab6` |
| `evidence.sha256` | `1eec624f82fb3fbb6172b026bf34223dcda5875459581519c7f11f659104227f` |

## 6. 完整性核验记录

- `A/budget.json` 实际 SHA-256 与 `A/budget.sha256` 记录值一致：`c667f117d22b6805ea3a97b28d6e6ab95a5b4b9ba2b69168c70968cd4927b66e`。
- 在 `W` 执行 `sha256sum -c evidence.sha256`：manifest 覆盖 23 个文件，全部输出 `OK`。
- `A/comparison.json` 三对 authority 的 `factsSha256` 唯一值数量为 1，`readyReceiptSha256` 唯一值数量为 1。
- `git ls-files --error-unmatch A/comparison.json` 退出 1，确认该原始证据不是 tracked 文件；`.gitignore:130` 对其 JSON 路径生效。
