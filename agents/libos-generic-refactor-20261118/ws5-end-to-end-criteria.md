# WS5 · 端到端 30% 口径（V1）与判定器落地记录（2026-11-18）

> 实施者：L0 主 agent（用户授权独自实施）。依据 `dispatch-ws5-20261118.md` 与
> `l0-rulings-20261118.md` R4/D1。独立复核门禁：**未闭合**。

## 1. 这个口径要回答什么

**同一份源码树**（同 commit、同 lock、同未提交差异）下，16 个逻辑 CPU 绑核运行时：

| 侧 | host 标识 | 形态 |
|---|---|---|
| Native | `native-server-api-ws` | `server` 可执行，HTTP/WS API |
| Browser | `browser-worker-shared-wasm` | 真实 Chromium DedicatedWorker + shared-memory WASM |

两端**端到端**差距是否 ≤30%（用户验收双条件之一，另一条件是语义一致）。
它不问"LibOS 封装贵不贵"，也不问"这周有没有退化"。

## 2. 三个性能口径互不替代

| 口径 | 工具 | 比较对象 | 回答 |
|---|---|---|---|
| 封装税 5% | `scripts/performance/libos-boundary-cost.mjs` | 同一制品内 LibOS vs 同底座直连（31 对 AB/BA） | 通用封装本身贵不贵 |
| 同目标回归 | `scripts/performance/libos-paired-performance.mjs` | baseline vs candidate，**同 target** | 改动有没有让某一端退化 |
| **端到端 30%** | `scripts/performance/libos-end-to-end-performance.mjs` | **native vs browser，同源码树** | WASM 端是否落后 Native 端超过预算 |

配对工具显式拒绝跨 target 比较（`context.target` 必须一致），因此端到端口径
必须独立判定，不能靠改配对工具的阈值实现。

## 3. 负载与测量窗

- 负载：`scripts/fixtures/libos-product-scenario.mjs`（seed `42`；`600101` 沪 +
  `002156` 深，沪深双 Desk；`ticks_per_day=60`；64 retail + 4 inst + 2 hot；
  `arrival_rate=0.8`；`runtime_sync_policy=every_tick`）。驱动
  `scripts/libos-product-parity.mjs` 的 `runLibosProductExperiment`，产品真实
  单步，不替换市场处理、不注入成交。
- 拓扑：1 Group / 2 Desk（本轮历史正式拓扑，只此一个，不作为二组拓扑的证据）；
  `workerCount` 记 3，与既有采集一致。
- 预热 8 tick，测量 52 tick（满足收据 `measuredTicks ≥ 20`）。
- 计时口径：`elapsedNs`（含测量窗内步进与日结，不含初始化）、`cpuNs`（同窗全部
  参与进程）、`tickNs`（已提交 tick 的顺序耗时）、`startupNs`、`shutdownNs`。

## 4. 绑核与并发（16 核的确切写法）

```sh
CPU_SET="0-15"            # 或显式列表，如 0,2,4,...,30（16 个，升序无重复）
node scripts/run-long-validation.mjs 300000 -- \
  taskset -c "$CPU_SET" node <采集入口> ...
```

- `taskset` 必须包住采集进程本身；采集器从 `/proc/self/status` 的
  `Cpus_allowed_list` 读回并校验（恰好 16 个、升序、无重复），不接受"我以为绑上了"。
- 两侧用**同一组** CPU，但**不同时**运行（见 §5 交错）。
- 机器 128 核常被其他会话占满（本日实测：isla/isarch 构建 + verilator 仿真，
  load 37~57）。选核时优先挑空闲核，并记录实际取值；采样窗口内不得与其他
  构建/测试/仿真同批执行。
- 启动前记录实际并发参数；运行中核对进程树 CPU/线程利用率；发现意外单核长跑
  要安全停止、保留日志、修正后重跑。

## 5. 采样与配对

- 每侧 3 对（奇数对，便于取中位数）；`pairId` 两侧一致；`measurementId` 不跨侧复用。
- 交错顺序（p1 native→browser，p2 browser→native，p3 native→browser）以降低
  热状态与负荷漂移；不使用"把一侧全跑完再跑另一侧"。
- 每对 `authority` 必须深等：`firstCommittedTick`/`lastCommittedTick`/
  `lastCommittedSeq`/`readyReceiptSha256`/`factsSha256`/`activeGroups`/
  `deskExchanges`（必须 `["Shanghai","Shenzhen"]`）/`playerAccepts`/`npcOrders`。
  **业务执行不同就不比较性能**，判定器直接拒绝。

## 6. 判定规则

- 预算：`scripts/performance/libos-end-to-end-budget-v1.json`
  （schema `libos-end-to-end-budget-v1`，4 个门各 30%）。**预算必须先于采样写好，
  不从待验收样本倒推**；正式采样时另存一份到源码目录之外。
- 判定门（只此 4 个，方向见 `libos-end-to-end-performance.mjs` 的 `GATES`）：
  `throughputLossPct`（吞吐下降）、`p50RisePct`、`p95RisePct`（每 tick 延迟上升）、
  `cpuPerTickRisePct`（每 tick CPU 上升）。
- **为什么没有内存/启动/收尾门**：Native 记 RSS 字节、Browser 记共享 WASM 页，
  单位不同源；启动/收尾的结构（进程 vs Worker 会话）也不同源。把它们混进预算
  会造成"看起来更严、其实不可比"的假精度，因此判定器**拒绝**接受这些门。
- 判定：逐对算相对变化 → 按最近秩取每门中位数 → 与预算比较；
  `pass = failures.length === 0`。退出码 0 通过 / 1 越线 / 2 不可比较或参数错误。
- 无预算时**拒绝给出任何通过结论**（CLI 直接以 2 结束，不输出 `"pass": true`）。
- 本口径不产出置信区间；需要区间时沿用配对工具的符号区间口径另行报告，
  不作为通过条件。

## 7. 身份与制品

- 两侧 `sourceSha`/`sourceTreeSha256`/`lockSha256` **必须相同**（同一源码树），
  否则判定为"用不同源码冒充同一实现的两端表现"。
- 两侧 `artifactSha256` **必须不同**且分别记录：Native 记 `server` 可执行文件
  sha256；Browser 记正式 release shared-memory WASM 产物清单 sha256
  （`scripts/check-web-release-wasm.mjs` 的 provenance）。不把一侧制品复制给另一侧。
- 两侧 `toolchain`/`profile`（必须 `release`）/`features`/`executionVersion` 必须一致；
  `hostVersion` 记录但不要求相等（Node 版本 vs Chromium 版本天然不同）。
- Native 构建：`cargo build --locked --release -p server --bin server
  --features host-parity --jobs "$CARGO_BUILD_JOBS"`。
  Browser 构建：正式 release shared-memory WASM 包（nightly-2026-09-05 +
  build-std + atomics，经 `scripts/frontend-build.mjs` 注入受控 sysroot），
  **不跑 verification-harness**。
- 产物摘要由判定器校验格式但不重算；须另存原始探针输出与构建日志。

## 8. 阶段二执行前提（未满足，不得开跑）

1. **全机独占窗口**：须用户协调。当前机器被其他会话长期占满，采样无效，
   且会拖垮别人。未取得独占窗口前严禁跑正式基准。
2. 每批由**进程外** `scripts/run-long-validation.mjs 300000` 监督；
   `simulation-acceptance` 固定预留最后 1000ms 仅供终止与清理。
3. 采集器缺口（见 §9）：现有 `libos-collect-performance.mjs` 强制
   baseline≠candidate 且 baseline 必须是历史 commit `4961bd27…`，
   **不能直接用于同源码树两端采集**；阶段二需新增/参数化采集入口，
   本文件只定口径、不写采集代码。

## 9. 本次已落地（阶段一）

| # | 项 | 状态 | 证据 |
|---|---|---|---|
| V1 | 端到端 30% 口径文档（本文件） | 完成 | — |
| V2 | 预算文件 `libos-end-to-end-budget-v1` | 完成 | `scripts/performance/libos-end-to-end-budget-v1.json` |
| V3 | 判定器红步：无预算必须拒绝通过结论 | 完成 | `ws5-adjudicator-red-20261118.log`（桩不给预算也返 pass，8 用例红） |
| V4 | 判定器转绿 | 完成 | `ws5-adjudicator-green-20261118.log`（8/8） |

配套改动：`scripts/performance/libos-paired-performance.mjs` 仅**新增**导出
`PERFORMANCE_GATES` / `validateLibosReceipt` / `libosReceiptMetrics`，
未改其 schema、字段与判定逻辑，既有 31 对 AB/BA 证据保持可比
（复跑 `libos-paired-performance.test.mjs` + `libos-boundary-cost.test.mjs` 11/11）。

## 10. 未决与偏差

- 端到端采集器未写（§8.3），阶段二的第一件事。
- Browser 侧 CPU（CDP 进程组）与 Native 侧（Server 进程全部线程）天然不同源；
  30% 线按相对差判定，报告须同时给出绝对值供人工判断，不得只报相对数。
- 本轮未做任何正式采样；**不得**把阶段一的完成说成"性能已达标"。
