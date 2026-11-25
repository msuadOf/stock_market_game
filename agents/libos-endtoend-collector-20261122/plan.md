# LibOS 端到端采集器计划（2026-11-22）

> 负责人：L1 主控 subagent。本文件只写计划与协调记录；业务代码与测试代码由 L3 按 TDD 实施。
> 依据：`agents/libos-generic-refactor-20261118/ws5-end-to-end-criteria.md`（§3 测量窗、§4 绑核、§5 配对与交错、§7 身份与制品、§8.3 采集器缺口）、`scripts/performance/README.md`「LibOS 端到端 Native/WASM 口径」一节。

## 1. 目标

缺口：`scripts/performance/libos-collect-performance.mjs` 强制 baseline≠candidate，且 baseline 必须是历史 commit `4961bd27…`，不能用于同一源码树下的 Native / Browser 两端采集（ws5 §8.3）。

本计划新增一个同源码树采集入口，产出两份 `libos-performance-receipt-v1` 收据（`native.json`、`browser.json`），交给已有判定器 `scripts/performance/libos-end-to-end-performance.mjs` 与仓库内 `libos-end-to-end-budget-v1.json` 比较。采集器**不做判定**：不读预算、不写 comparison、不替代 authority 深等校验（由判定器负责，ws5 §5）。

本轮定位：用户明确接受"WASM 本身比原生慢"，目标只是拿到第一组粗数。任何烟测结果都标注"非正式：机器非独占，不得宣称达标"。

## 2. 现状核对（2026-11-22 实测）

| 项 | 结果 | 证据 |
|---|---|---|
| 机器负载 | load average 6.27 / 8.19 / 14.56；`qemu-riscv64` 占 1 核约 99.5% | `uptime`，`ps -eo pid,pcpu,comm --sort=-pcpu` |
| 逻辑 CPU | 128 | `nproc` |
| Native 制品 | `target/release/server` **不存在**，需构建 | `ls target/release/server` |
| Browser 制品 | `apps/web/wasm-pkg` **不存在**，需经 `scripts/frontend-build.mjs` 生成 | `ls apps/web/wasm-pkg` |
| Vite / Playwright | `apps/web/node_modules/vite`、`@playwright/test` 存在 | `ls` |
| Chromium | `/snap/bin/chromium`、`/usr/bin/chromium-browser`、`~/.cache/ms-playwright/chromium-1243` 存在；`google-chrome` 不存在 | `which` / `ls` |
| Rust 工具链 | 仓库 `rust-toolchain.toml` 为 `1.96.1`；WASM 用 `nightly-2026-09-05` | 文件与 `rustup toolchain list` |
| `.tmp/` | git 忽略（`.gitignore:123`），产物放这里不改变源码树摘要 | `git check-ignore` |
| 现有 `runLibosProductExperiment` | 支持 `mode: native|browser`，单侧运行；返回 `{artifact, fixtureSha256, witness, hostVersion}` | `scripts/libos-product-parity.mjs:414-548` |
| 判定器共享键 | `platform, machineId, toolchain, profile, features, cpuSet, workerCount, workloadSha256, warmupTicks, measuredTicks, executionVersion` 两侧必须深等；`sourceSha/sourceTreeSha256/lockSha256` 两侧必须相等；`artifactSha256` 必须不同 | `scripts/performance/libos-end-to-end-performance.mjs` `SHARED_CONTEXT_KEYS` / `validatePairingConditions` |
| 收据校验 | `samples` 为 3~21 对奇数；每样本需 `pairId/measurementId/elapsedNs/cpuNs/memoryPeak/startupNs/shutdownNs/tickNs/authority` | `scripts/performance/libos-paired-performance.mjs` `validateReceipt` |

### 2.1 阻塞项 B1：`features` 与 `toolchain` 两侧不一致（需 L0/用户裁定）

- `features`：Native 构建 `--features host-parity`（`apps/server/Cargo.toml:21`，`host-parity = ["engine/verification-harness"]`），Browser 构建不跑 `verification-harness`（`scripts/wasm-pack-build.mjs:54` 识别该特性）。真实取值为 Native `["host-parity"]`、Browser `[]`。
- `toolchain`：Native 为仓库 `rust-toolchain.toml` 的 `1.96.1`；Browser 为 `nightly-2026-09-05`。
- 判定器要求 `features` 与 `toolchain` 两侧深等（`SHARED_CONTEXT_KEYS`，ws5 §7 亦写 features 必须一致）。真实取值必然被判定器拒绝。
- 处理原则：**两个字段都如实记录各侧真实值，不做组合或改写**。采集器照常写出两份收据，stderr 大声提示「两侧 features/toolchain 不一致，判定器将拒绝」。是否放宽判定口径或改为 feature-neutral 构建，由 L0/用户裁定（ws5 §7 与判定器的规则性变更不属于 L1 权限）。
- 为拿到粗数，另写一个只读汇总脚本（报告汇总用途，不是业务逻辑）：读取两份收据，调用已导出的 `libosReceiptMetrics`，按侧计算各指标中位数与相对差，输出 JSON 并标注「非判定器输出，非正式」。放在 `agents/libos-endtoend-collector-20261122/` 下，不进入 `scripts/`。

## 3. 设计

### 3.1 文件范围（仅这些）

| 文件 | 动作 | 说明 |
|---|---|---|
| `scripts/performance/libos-collect-end-to-end.mjs` | 新增 | 采集入口，主体逻辑 |
| `scripts/performance/libos-collect-end-to-end.test.mjs` | 新增 | 单元/集成测试（不启动真实浏览器与 cargo） |
| `scripts/performance/libos-collect-performance.mjs` | 仅改 **export** | 导出已有的 `identity`、`sha`、`exactJson`，不改行为；改后 `libos-collect-performance.test.mjs` 必须仍绿 |
| `agents/libos-endtoend-collector-20261122/*` | 新增工作文件 | 红绿日志、烟测记录 |
| `.tmp/libos-endtoend-smoke-<时间戳>/` | 产物（不入库） | 构建日志、采集输出、判定输出 |

不改：判定器、预算文件、`runLibosProductExperiment`、交易/结算/存档语义、任何 `docs/`（如需登记结论由 L0 决定）。

### 3.2 命令行

```
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" \
  node scripts/performance/libos-collect-end-to-end.mjs \
  --source-root <绝对路径：同一源码树> \
  --native-server <绝对路径：server 可执行文件> \
  --browser-executable <绝对路径：Chromium> \
  --output <绝对路径：不存在的新目录>
```

- 参数全部绝对路径，未知或重复参数直接报错。
- 不设 `--pairs`：配对数固定为 3（ws5 §5，奇数对）；实现内以常量表达并在注释中引用 ws5 §5。
- 入口守卫：`process.argv[1]` 指向本文件时才执行 `main`，供测试导入。

### 3.3 前置校验（全部显式失败，不静默降级）

1. `process.platform === "linux"`。
2. 读取 `/proc/self/status` 的 `Cpus_allowed_list`：复用 `parseCpuSet`；**必须恰好 16 个**（ws5 §4），升序无重复。
3. `--source-root` 为 git 仓库，`HEAD` 为 40 位；`identity(sourceRoot)` 记录 `sourceSha`、`sourceTreeSha256`、`lockSha256`（复用导出的 `identity`，包含未提交差异与未跟踪文件）。
4. `--native-server`、`--browser-executable` 为存在的普通文件；两侧制品摘要必须不同（Native 为 server 可执行文件 sha256；Browser 为 `wasm`+`glue` 的组合摘要，由 `runLibosProductExperiment` 返回）。
5. `--output` 不存在（`mkdir` 非递归，已存在即失败）。
6. 工具链：Native 侧在 `sourceRoot` 下取 `rustc --version --verbose` 原文；Browser 侧取 `rustc +nightly-2026-09-05 --version --verbose` 原文。各侧原文写入对应收据的 `context.toolchain` 与 `parameters.json`，不合并。

### 3.4 执行顺序（串行，不并发）

```
PAIRS = [
  { pairId: "pair-1", order: ["native", "browser"] },
  { pairId: "pair-2", order: ["browser", "native"] },
  { pairId: "pair-3", order: ["native", "browser"] },
]
```

每一次运行调用注入的 `runExperiment`（默认即 `runLibosProductExperiment`）：

```
runExperiment({ mode: side, sourceRoot, serverBin | browserExecutable, warmupTicks: 8, expectedGroups: 1, contract: "strict-diagnostic" })
```

- `warmupTicks = 8`，测量窗 `measuredTicks = 60 - 8 = 52`（ws5 §3；`SCENARIO.ticksPerDay = 60`）。
- 单次运行结果经 `measuredAuthority(run.witness, { warmupTicks: 8, measuredTicks: 52, activeGroups: 1 })` 转为 `{ sample, facts, receiptWitness, summary }`。
- 每次运行**立即**写 `<side>-<pairId>-evidence.json`（flag `wx`），内容：`artifact`、`sample`、`facts`、`receiptWitness`、`parameters`。失败也保留已写出的 evidence。
- 任一次运行失败：立即停止后续运行，退出码 2，stderr 写明侧别、pairId 与原因；**不写** `native.json` / `browser.json`。

### 3.5 收尾

1. 再次 `identity(sourceRoot)`，与开始时的三个摘要深等，否则失败（"测量中源码树变化"）。
2. 两侧 `features`、`toolchain` 不一致时，**仍写出两份收据**（各侧真实值），stderr 输出醒目警告「两侧 features/toolchain 不一致，判定器将拒绝」，退出码仍为 0；判定由判定器完成。
3. 写 `native.json`、`browser.json`（flag `wx`），结构：

```
{
  schema: "libos-performance-receipt-v1",
  sourceSha, sourceTreeSha256, lockSha256, artifactSha256,
  context: {
    target: "native" | "browser",
    platform, machineId, host, hostVersion,
    executionVersion,           // 采集器与其依赖源码的 sha 组合（沿用既有做法）
    toolchain,                  // 本侧真实工具链原文（§2.1）
    profile: "release",
    features,                   // 本侧真实特性（§2.1）
    cpuSet,                     // 16 个 CPU，升序
    workerCount: 3,             // ws5 §3 登记值（采集器不控制 worker 数）
    workloadSha256,             // run.fixtureSha256
    warmupTicks: 8,
    measuredTicks: 52
  },
  samples: [ { pairId, measurementId: randomUUID(), elapsedNs, cpuNs, memoryPeak, startupNs, shutdownNs, tickNs, authority }, ... ]
}
```

4. 写 `parameters.json`：CPU affinity 原始行（`Cpus_allowed_list` 原文）、两侧 rustc 原文、Chromium 版本（`hostVersion`）、并发参数（`warmupTicks`、`expectedGroups`、串行运行数、`workerCount` 登记值）、两侧源码身份。
5. 不写 comparison，不读 budget。

### 3.6 `artifactSha256` 与 `sourceTreeSha256` 注意事项

- `sourceTreeSha256` 包含未跟踪文件。本仓库当前有未跟踪目录 `agents/libos-server-decouple-20261122/`（另一会话所有，非本任务），本次新增的 `agents/libos-endtoend-collector-20261122/` 也会计入。**采集进行期间，`agents/` 下不得有任何写入**：烟测日志一律先写 `.tmp/`，采集器退出后再复制到 `agents/`。若第 3.5 步复核失败，报告中须写明可能的外部原因（另一会话写入），而非断定为采集器缺陷。
- 构建产物：`target/` 已被 git 忽略；`apps/web/wasm-pkg/` **未被忽略**（实测 `git check-ignore` 无输出），会作为未跟踪文件计入 `sourceTreeSha256`。这在采集期间稳定即不影响判定；不得为此修改 `.gitignore`，但须在报告中注明。
- Native 侧 `artifactSha256` = server 可执行文件 sha256；Browser 侧 = `sha(exactJson({wasm, glue}))`（沿用既有做法）。

## 4. 测试清单（TDD：先红后绿，红绿日志保存）

全部用例单条 ≤10s，单 case ≤10s；测试不启动真实浏览器、不跑 cargo，运行目录用 `.tmp/` 下的临时目录。

| # | 用例 | 期望（红阶段先失败） |
|---|---|---|
| T1 | `planPairs()` 返回 3 对；顺序为 native→browser、browser→native、native→browser；pairId 唯一 | 模块未实现即红 |
| T2 | CPU 校验：16 个通过；15、17、非升序、重复全部拒绝（经 `parseCpuSet` 与 16 个数量检查） | 红 |
| T3 | 参数校验：非绝对路径、未知参数、重复参数、`--output` 已存在均拒绝 | 红 |
| T4 | 假运行器注入（不启动任何进程）：`main` 完整走 3 对，写出 `native.json` / `browser.json`，两份均通过 `validateLibosReceipt` | 红 |
| T5 | 同一假数据（两侧 tickNs 一致）经 `compareLibosEndToEndPerformance` + 仓库预算文件 → `pass: true`；browser 的 `elapsedNs` 放大 1.5 倍 → 判定 `failures` 含吞吐或延迟门 | 红 |
| T6 | 两侧 `features` 或 `toolchain` 不一致：仍写两份收据（各侧真实值）、stderr 含醒目警告、退出码 0 | 红 |
| T7 | 两侧 `artifactSha256` 相同：拒绝 | 红 |
| T8 | 测量中源码树摘要变化（注入的第二次 identity 不同）：拒绝写收据 | 红 |
| T9 | 某次运行抛错：停止后续运行，退出码 2，已写 evidence 保留，不写收据，错误文本含侧别与 pairId | 红 |
| T10 | 导出 `identity/sha/exactJson` 后，`libos-collect-performance.test.mjs` 与 `libos-end-to-end-performance.test.mjs` 仍绿 | 绿（回归） |
| T11 | `toolchain` 各侧真实原文写入对应收据与 `parameters.json`，不合并 | 红 |

## 5. 验收命令

```
node --test scripts/performance/libos-collect-end-to-end.test.mjs            # 必须 ≤10s，单 case ≤10s
node --test scripts/performance/libos-collect-performance.test.mjs scripts/performance/libos-end-to-end-performance.test.mjs
node --test scripts/performance/libos-paired-performance.test.mjs scripts/performance/libos-boundary-cost.test.mjs
```

红绿日志分别保存为 `agents/libos-endtoend-collector-20261122/red-collector.log`、`green-collector.log`。

## 6. 派工与顺序

> 派工模型说明：用户本次明确指定派生 subagent 使用 `haiku`，偏离 AGENTS.md 统一 `step-5-preview` 的约定，仅适用于本次任务，最终报告需说明。

1. **L3-A（实现）**：按 §3、§4 TDD 实施采集器、测试与导出改动。交付：红日志、绿日志、改动文件清单、原始命令输出。
2. **L1 核对**：自己重跑 §5 命令，核对 L3-A 的原始输出（不采信自报）。
3. **L3-B（构建与烟测）**：仅在 L1 核对通过后派工。按 §7 执行构建与一次烟测。

派生的 subagent 统一 `model: "haiku"`（用户本次指定）。L3 不得 `git add -A`、不得 commit/push，只用显式路径改文件。

## 7. 烟测步骤（L3-B，非正式）

1. 记录机器状态：`uptime`、`ps -eo pid,pcpu,comm --sort=-pcpu | head -15`，以及每个逻辑 CPU 的忙闲（`/proc/stat` 采样 5 秒差分，或 `mpstat`）。原始输出存入 `agents/libos-endtoend-collector-20261122/smoke-load-before.log`。
2. 选 16 个当前最空闲的逻辑 CPU，写为 `CPU_SET`（升序、显式列表），记录选择依据。
3. 构建 Native（不在采样窗内）：
   `node scripts/run-long-validation.mjs 300000 -- cargo build --locked --release -p server --bin server --features host-parity --jobs <N>`
   冷构建若超过 300 秒，可重复调用（cargo 续编），每次日志单独保存。`<N>` 与 `CARGO_BUILD_JOBS` 的取值及理由须记录。
4. 构建 Browser 制品：先 `node scripts/frontend-build.mjs --dry-run` 确认命令；再经 `node scripts/run-long-validation.mjs 300000 -- node scripts/frontend-build.mjs --jobs <N>`。成功后确认 `apps/web/wasm-pkg/` 存在且 provenance 完整。失败或超时则如实报告，不伪造。
5. Chromium：选定一个可用路径（优先 `~/.cache/ms-playwright/chromium-1243` 下的可执行文件，其次 `/usr/bin/chromium-browser`，最后 `/snap/bin/chromium`），记录版本与启动结果。
6. 采集（测量窗内无其他构建/测试）：
   `node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-collect-end-to-end.mjs --source-root /data1/baiyifan/workplace/stock_market_game --native-server <server> --browser-executable <chromium> --output /data1/baiyifan/workplace/stock_market_game/.tmp/libos-endtoend-smoke-<时间戳>`
7. 采集后记录机器状态（同步骤 1），并核对进程树 CPU 利用率（确认不是单核长跑）。
8. 判定（只读验证命令）：
   `node scripts/run-long-validation.mjs 300000 -- node scripts/performance/libos-end-to-end-performance.mjs <out>/native.json <out>/browser.json scripts/performance/libos-end-to-end-budget-v1.json > <out>/comparison.json`
   预算文件使用仓库内版本（非正式烟测，不从样本倒推）。
9. 第 8 步判定器因 `features`/`toolchain` 必然拒绝（B1），如实记录其退出码与 stderr；随后运行 §2.1 的只读汇总脚本得到粗数，标注「非判定器输出，非正式」。**不得**改写收据中的 features/toolchain 以通过判定。

## 8. 风险与未决

- **B1 features 冲突**（§2.1）：未裁定前，烟测只能得到 evidence，无法得到判定器可接受的收据。
- 冷构建可能很久（cargo + wasm-pack build-std），需分次续编；若构建超时，L3 如实报告。
- Chromium snap 版本在 `taskset` 下的沙箱行为未知，烟测时需实测启动。
- 机器非独占（load 6~15，且有 `qemu-riscv64` 占核）；烟测数字仅供粗看，不得宣称达标。
- `workerCount: 3` 为 ws5 登记值，采集器不控制 worker 数，需在报告中说明。

## 9. 独立复核（未做，建议复核点）

按 AGENTS.md「独立复核」，本批改动须由未实施者、且不是实施者下级的 agent 复核。建议复核点：
1. B1 的裁定是否符合 ws5 §7 的意图；`toolchain` 组合描述是否诚实。
2. 采集器是否在任何失败路径下写出收据（应只在全部成功后写）。
3. CPU 校验与 `Cpus_allowed_list` 的读取时机（是否在 taskset 之后）。
4. evidence 是否足以让 L0 追溯每次运行（原始 witness、artifact、parameters）。
5. 测试是否真的覆盖 T5、T6、T8（而非只测 happy path）。
