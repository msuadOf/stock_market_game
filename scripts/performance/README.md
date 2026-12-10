# 行情 UI 最快档性能回归

脚本用本机 Chrome/Edge 的 DevTools Protocol 驱动真实页面，不引入项目级 E2E 框架依赖。它会：

1. 复用 `--url` 指定的页面；页面未启动时自动启动 Vite。
2. 使用 390×1180 移动端视口，通过现有启动选择明确选择本地并启动游戏，进入第一只股票详情并切到“最快”。启动错误显式终止，不改变产品的启动确认政策。
3. 分别观察分时图与日 K，验证权威游戏 tick 和图表签名都在推进。
4. 采集 Chrome 的任务、脚本、布局、堆内存、DOM 节点、长任务、布局偏移和近似 FPS。
5. 生成 `report.html`、`report.json` 和四张前后对比截图。

运行：

```bash
corepack pnpm test:market-performance
```

可选参数：

```bash
corepack pnpm test:market-performance -- --duration-ms 10000 --url http://127.0.0.1:5173/ --output artifacts/my-run
```

报告默认位于 `artifacts/market-ui-performance/<时间戳>/`。任何一个推进检查失败，进程都会返回非零退出码，并在初始化失败时写入 `failure.txt`。

此命令是长验收而非普通单测，由进程外 `run-long-validation.mjs 300000` 监督完整批次；最后 1000ms 预留终止进程树。每项资源清理失败仍继续清理其余资源并汇总报错。真实浏览器旅程仍需本机浏览器、WASM 构建及 COOP/COEP 环境，不以短 fixture 测试代替性能报告。

## LibOS 同平台性能配对

`libos-paired-performance.mjs` 比较**已采集**的两个 JSON 文件，不启动产品。配套的 `libos-collect-performance.mjs` 运行产品并生成这些文件。Native Server API/WS 和浏览器真实 shared-memory WASM Worker 分开运行、分开判定；不比较两者的绝对速度。示例：

```bash
node scripts/run-long-validation.mjs 300000 -- node scripts/performance/libos-paired-performance.mjs \
  baseline.json candidate.json thresholds.json > comparison.json
```

采集时固定机器、系统／浏览器版本、探针版本、toolchain、release profile、features、CPU 亲和集、实际 worker 数、工作负载源码及测量窗。使用同一硬件隔离采集，不把 baseline 和 candidate 同时跑在同一组 CPU 上；交替先后顺序以降低热状态和负荷漂移。每次运行的宿主仍使用配置所记录的多个 CPU/worker。日志须提供进程树利用率与 Group/Desk 确有工作证据；不可用示例程序、旧串行、Vite 驱动耗时或者 UI FPS 冒充产品引擎指标。Native 记录包含 worker 的 Server 进程 CPU 和 RSS；Browser 单独记录运行该会话的浏览器进程组 CPU 和同一引擎实例经真实释放回执读到的线性内存页数，**不得用 JS 堆内存代替**。本轮历史配对所用正式默认拓扑只有一个 Group，如实登记，不作为二组拓扑的证据。

每个测量文件的 `schema` 为 `libos-performance-receipt-v1`，顶层还需 `sourceSha`（40 位 Git commit）、`sourceTreeSha256`、`lockSha256`、`artifactSha256`、`context` 和 `samples`。源码树摘要必须覆盖未提交差异（若有），产物摘要须绑定实际运行的 Native 可执行制品或浏览器发布产物清单。判定器校验标识格式、配对条件及各样本事实一致性，但不会重算外部制品摘要，也不把 JSON 声明当作运行证明；须另保存原始探针输出与制品记录。

- `context` 的精确字段：`target`（`native` 或 `browser`）、`platform`、`machineId`、`host`（分别为 `native-server-api-ws`、`browser-worker-shared-wasm`）、`hostVersion`、`executionVersion`、`toolchain`、`profile`（`release`）、`features`（排序）、`cpuSet`（升序编号）、`workerCount`、`workloadSha256`（含固定 seed、输入轨迹和受理观测口径）、`warmupTicks`、`measuredTicks`（至少 20）。这组字段必须完全一致。
- `samples` 需至少三对奇数次独立采样：`pairId` 匹配，`measurementId` 不可复用。使用纳秒整数记录 `elapsedNs`（含实际测量窗内的步进与日结，不含初始化）、`cpuNs`（相同测量窗、全部参与进程）、`startupNs`（进程或 worker 会话启动到首次可接收操作）、`shutdownNs`（发出结束命令到会话完成回收）、`tickNs`（已提交 tick 的原始顺序耗时列表）。`memoryPeak` 为 Native 进程 RSS 字节或 Browser 共享 WASM 页，Native 以 10ms 间距采样，并覆盖测量窗两端（采样最高值，不声称捕获所有瞬时 RSS 峰）；Browser 使用同一只单调增长的共享 Memory 的完整会话高水位（包括初始化、恢复及收尾），不是独立稳态窗口的页数。
- 每个样本的 `authority` 必填 `firstCommittedTick`、`lastCommittedTick`、`lastCommittedSeq`、`readyReceiptSha256`、`factsSha256`、`activeGroups`、`deskExchanges`（`["Shanghai","Shenzhen"]`）、`playerAccepts`、`npcOrders`。采集器的受理证据来自实测入队确认后的输入、已发布结果和日终存档中的 ingress receipt 游标，不能替代逐条内部 Ready receipt。两种摘要保留实测受理／提交顺序；先按现有协议规整传输格式，不能重排有业务含义的数据。产品或探针没有相应观测量、采样窗口改变、没有真 NPC 或玩家活动时，保留原始证据并记为不可比较。
- `thresholds.json` 必须在采集前明确 `throughputLossPct`、`p50RisePct`、`p95RisePct`、`cpuPerTickRisePct`、`memoryRisePct`、`startupRisePct`、`shutdownRisePct`，没有默认门槛。报告包含每对指标及按最近秩计算的 p50 / p95，每个门槛按同平台各对相对变化的中位数判定；判定器本身的退出码 `0` 为通过、`1` 为越线、`2` 为不可比较或参数错误；上面的外部监督器统一用非零退出表示失败。越线会输出结构化比较结果，不可比较会向 stderr 写具体原因。

### 采集历史 baseline 与当前改动

先在相同机器上准备干净的历史源码 `4961bd2740d4ffbed83528727cb571047c44bb3d` 与 candidate 独立 checkout。两边都安装锁定的 Node 依赖（`corepack pnpm install --frozen-lockfile`）。Native 在每边运行相同的 `cargo build --locked --release -p server --bin server --features host-parity --jobs "$CARGO_BUILD_JOBS"`，各自保存产物和构建日志，不把一侧的可执行文件复制给另一侧。Browser 在两边保留各自正式 release shared-memory WASM 包及已生成的 provenance 文件，不运行 verification-harness。浏览器可执行文件、工具链、CPU 亲和集保持不变。阈值需先写好并保存在源码目录之外；输出也放在源码目录之外。

```bash
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-collect-performance.mjs \
  native "$BASELINE_ROOT" "$CANDIDATE_ROOT" "$BASELINE_SERVER" "$CANDIDATE_SERVER" "$THRESHOLDS_JSON" "$NEW_REPORT_DIR"
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-collect-performance.mjs \
  browser "$BASELINE_ROOT" "$CANDIDATE_ROOT" "$CHROMIUM" "$CHROMIUM" "$THRESHOLDS_JSON" "$ANOTHER_NEW_REPORT_DIR"
```

每个平台交错采集 3 对。计时包含受控产品单步的真实宿主调用及公开事实到达（不是 Rust 内部独占耗时）；从固定预热后持续到首个自然日结算，存档/恢复验证在计时窗外。Native 的 CPU 为 Server 进程内全部线程的活动时间，不含探针；启动截至真正的首个会话快照，收尾截至删除会话成功。Browser CPU 由 CDP 采集该独立 Chromium 实例的进程 CPU，观测集合变化则拒绝配对；启动按 Worker Host 到首个会话快照，收尾按 dispose 完成。Native 记录实际可执行文件摘要，但工具无法仅由二进制反证具体编译参数，需配合锁定构建日志核验制品来源。Browser 显式核对各自 release 制品的源码身份和内容摘要。测量失败时保留已取得的逐次原始采样，不产生通过结论。

既有 `production_entry_performance`、`production_actor_performance` 与浏览器 UI 探针仅供对照各层耗时与资源口径，不能代替同一产品入口配对。

Browser 产品夹具的 publication 等待使用事件驱动 waiter：已入队消息直接返回，后续发布立即唤醒等待者，并保留 10 秒硬超时。`publicationDiagnostics` 记录单步请求与发布等待的分段耗时及轮询次数（固定为 0）；该优化只消除测试探针的固定 10ms 轮询，不代表生产 publisher、协议或 engine 运行时获得同等优化，也不改变 30% 判定门槛。

## LibOS 端到端 Native/WASM 口径（不同于同平台配对）

`libos-end-to-end-performance.mjs` 比较**同一份源码树**下 Native Server API/WS 与浏览器真实
shared-memory WASM Worker 的两份 `libos-performance-receipt-v1`，回答"WASM 端是否落后
Native 端超过预算"。同平台配对明确不比较两端绝对速度，本工具只做这一次跨端比较，
两个问题互不替代。

```bash
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-end-to-end-performance.mjs \
  native.json browser.json libos-end-to-end-budget-v2.json > comparison.json
```

预算 schema 为 `libos-end-to-end-budget-v2`，**必须显式提供**；没有预算时判定器拒绝给出
任何通过结论（退出码 2，不输出 `"pass": true`）。判定门为 `throughputLossPct`、
`p50RisePct`、`p95RisePct`、`nativeCpuPerTickMaxNs`、`browserCpuPerTickMaxNs`；前三个
仍按 30% 线，后两个分别约束 Native 与 Browser 的 CPU/tick 中位数。原始 `cpuNs` 和
`cpuByProcess` 保留在每对明细中；旧 `cpuPerTickRisePct` 仅作诊断且 `asserted: false`，
不再触发失败。CPU 口径与依据见 [ADR-0047](../../docs/decisions/0047-host-cpu-budget.md)。
内存单位（RSS 字节 vs 共享 WASM 页）与
启动/收尾的结构性差异不可比，预算里出现这些门一律拒绝。两端必须同源码树、同锁文件、同
机器、同 CPU 亲和集、同线程数、同工作负载与同一执行版本；两端显式 features 分别锁定为
Native `["host-parity"]` 与 Browser `[]`，不能伪造为同一集合；`hostVersion` 记录但可不同
（Node 版本 vs Chromium 版本）；两侧制品摘要必须不同且分别记录。逐对配对并要求
`authority` 深等，按最近秩取每门中位数判定；退出码 0 通过、1 越线、2 不可比较。仓库内的
`libos-end-to-end-budget-v2.json` 是按 4 vCPU runner 预写的初始预算，不从单次样本倒推；正式
采样仍须把阈值文件保存在源码目录之外。采集前提、绑核与交错规则见
[`agents/libos-generic-refactor-20261118/ws5-end-to-end-criteria.md`](../../agents/libos-generic-refactor-20261118/ws5-end-to-end-criteria.md)。
WS5 文档中的 16 核绑核是历史 self-hosted 口径，本 GitHub-hosted workflow 以下文当前 4 vCPU 合同为准；
历史文档不在本批修改范围内，保持不变。

### 产品端到端采集与手动 Actions

`libos-build-end-to-end.mjs` 用同一锁定 `nightly-2026-09-05` 构建 Native `host-parity`
Server 与默认 features 的产品 shared-memory WASM，并写入绑定源码、工具链和制品摘要的构建收据。
Browser 不使用 verification-harness；Native 的单步控制端点只存在于独立性能制品，不进入分发 Server。
Native 构建分为 `native-prepare` 与 `native` 两个各自受 300000ms supervisor 约束的步骤：前者以锁定
release 参数在同一 target directory 预编译依赖与 server library，阶段收据只记录 `args`、`toolchain`、
`sourceSha256` 和 `targetDirectory`；后者复用该目录完成最终 server binary，并校验预编译收据的参数、工具链、
目标目录与源码一致。两阶段各自在构建前后检查源码漂移，最终仍发布原有 `.libos-build.json` 合同
（`args`、`toolchain`、`rustc`、`sourceSha256`、`nativeSha256`），不记录 WASM/glue。两阶段不引入持久缓存，
不改变 release profile 或 `host-parity` features。
Browser 构建分为 `browser-compile` 与 `browser-package` 两个各自受 300000ms supervisor 约束的步骤：前者用锁定
toolchain 和一次性私有 sysroot 编译 Cargo 目标库并写阶段收据，后者用 `wasm-pack` 包装与
`wasm-opt` 优化，且复用前一阶段相同的 target directory 与 sysroot。包装阶段校验目标库摘要和 mtime 未变化，
最终 provenance/capability 仍从实际优化后的 WASM/glue 生成；私有 sysroot 仅在本 job 内存活，包装阶段结束时清理，
不引入持久缓存，也不复制或伪造优化产物。
`libos-collect-end-to-end.mjs` 在恰好 4 个逻辑 CPU 上串行交错运行三对，预热 8 tick、测量 52 tick，
输出 `native.json`、`browser.json`、`parameters.json` 和每次运行的原始 evidence。采集器只采集，不读取预算。
`workerCount: 3` 表示业务 runtime topology（1 Group + 2 Desk），不是进程数或 Worker 总数。
产品驱动在连续竞价中每 8 tick 为沪深两个 Desk 各重试一次以最高买价成交的普通限价买单，并按同样节奏重复真实挂单与撤单。
立即成交不会产生 `OrderAccepted`，因此挂单与撤单必须覆盖预热后的测量窗，不能只保留开盘阶段的受理证据。
成交仍由真实订单簿和 NPC 对手盘产生，不用预热期事实、伪造成交或放宽权威校验补齐活动。NPC 活动继续来自固定 seed 下的真实策略。

```bash
ROOT="$PWD"
CPU_SET="$(sed -n 's/^Cpus_allowed_list:[[:space:]]*//p' /proc/self/status)"
test -n "$CPU_SET"
CARGO_BUILD_JOBS=4
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" \
  node scripts/performance/libos-build-end-to-end.mjs native-prepare "$CARGO_BUILD_JOBS"
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" \
  node scripts/performance/libos-build-end-to-end.mjs native "$CARGO_BUILD_JOBS"
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" \
  node scripts/performance/libos-build-end-to-end.mjs browser-compile "$CARGO_BUILD_JOBS"
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" \
  node scripts/performance/libos-build-end-to-end.mjs browser-package "$CARGO_BUILD_JOBS"
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" \
  node scripts/performance/libos-collect-end-to-end.mjs \
  --source-root "$ROOT" \
  --native-server "$ROOT/.tmp/libos-perf-target/native/release/server" \
  --browser-executable "$CHROMIUM" --output "$NEW_REPORT_DIR"
node scripts/performance/libos-summarize-end-to-end.mjs \
  "$NEW_REPORT_DIR/native.json" "$NEW_REPORT_DIR/browser.json"
node scripts/run-with-deadline.mjs 10000 -- \
  node scripts/performance/libos-end-to-end-performance.mjs \
  "$NEW_REPORT_DIR/native.json" "$NEW_REPORT_DIR/browser.json" \
  scripts/performance/libos-end-to-end-budget-v2.json > "$NEW_REPORT_DIR/comparison.json"
```

手动 workflow 为 `.github/workflows/libos-performance.yml`，只接受 `workflow_dispatch`，运行在 GitHub-hosted
`ubuntu-24.04` runner 上。每次 Job 使用独立 VM，提供 4 vCPU，但不是专用物理机；不得把结果视为隔离硬件上的绝对性能。
workflow 固定 Node、pnpm、wasm-pack、Rust nightly 与 `CARGO_BUILD_JOBS=4`，从 `/proc/self/status` 动态读取
`Cpus_allowed_list`，校验非空后绑定该 CPU 集。Job 最外层硬上限为 30 分钟，整批共享 29 分钟（1740 秒）
wall-clock deadline；单个长命令仍受 300000ms 硬上限约束，后续长命令只使用剩余预算。性能结论必须绑定
runner、实际 CPU 集与原始收据，不能脱离本次环境记录外推。
经批准的 30% 预算在采样前复制到 `$RUNNER_TEMP/libos-performance/budget.json`，校验 SHA-256 后只使用该外部副本，
并上传预算副本、摘要和比较结果。workflow 串行完成构建、产品采集、边界采集和判定，保留跨侧 `pairId`
配对、跨侧一致 `batchId` 与跨侧不复用 `measurementId` 的收据合同；边界成本在预算确认前只标记
5% `not-asserted`。诊断 artifact 上传不读取或等待性能 shared deadline：同一 job 的最终上传步骤使用
`always()`，性能失败或 shared deadline 耗尽后仍尝试上传已存在的收据、预算、摘要、构建日志与环境记录，
不依赖跨 job 的 runner 临时目录。上传步骤单独设置 5 分钟上限，为诊断保留明确的执行空间；该上限仍受
Job 的 30 分钟硬上限约束。手动取消或 Job 被硬终止时，Actions 可能没有机会执行后续上传，因此只承诺
在 runner 仍可调度步骤时尽量上传，不保证取消后必然成功。该 workflow 未推送前不得声称已运行；本地
fake-runner 冒烟不是性能结论。

## LibOS 边界局部成本（不同于产品前后性能比较）

`libos_boundary_cost` 是单独的 release example，不会链接到产品。两臂在**同一份**可执行制品/同一个真实 Browser Worker 内运行，使用相同操作、编译优化、常量、硬件与计时源：

- `clock-now`：Native 用 `std::time::Instant::now` 对 LibOS 同名 re-export；两侧在热循环执行相同的单调性断言。在 WASM 没有可用的 std 时钟，因此直连臂调用相同 `host_clock_now` import 并执行等价的原点原子读取、纳秒转换与倒退/溢出检查。两臂分别初始化原点，不测试多 Worker 锚定、初始化或异常成本。
- `buffered-recv`：仅测预填、无并发发送/终止、必成功的 coordinator 收件，每次检查总和及空队列。Native 基线用相同的 `recv_timeout(50ms)`，Browser 基线用相同队列的 `try_recv` 与两次确认同一个 LibOS host abort 字，并保留热路径两次 LibOS 取时。队列预填和回收不计入耗时；WASM 直连不重复查找等待配置或带入冷分支，量化的正是对已确认可立即取件的成功路径施加该通用政策后的局部成本。正式计时前在另一实例验证两臂实际时钟调用次数相同。该对照不覆盖冷队列、睡眠、阻塞、断开、DEAD、超时、切换 Worker 或跨线程竞争。
- Native `spawn-join`：两臂都创建 fresh OS thread、执行相同计算并等待真实 `join`；不把结果就绪当作线程已退出。量化命名 `WorkerHandle` 的创建与 join 门面成本，不覆盖线程池复用。
- Native `shutdown-wake`：两个接收端保持连接，单纯 drop 发送端不能唤醒；两臂从同一生产 API 观察硬停止，并等待两个真实退场回执。注册与 spawn 在计时外，join 另由 `spawn-join` 测量。
- 当前采集器只保留 `clock-now`、`buffered-recv`，以及 Native 的 `spawn-join`、`shutdown-wake`。`idle-deadline`、`message-handoff` 与 queued-drop 探针不会进入性能报告或预算判定。其中 `queued-drop-return` 明确跳过计时校准，仅以两段有界操作验证两臂真实排队、FIFO 完成和实际析构合同，不输出计时样本；`queued-drop-complete` 仍由 Rust example 输出计时样本。
- 仓库尚无经批准的 `libos-boundary-budget-v1` 文件，因此 workflow 只上传原始配对区间并标记 `not-asserted`；在预算文件确认前不得宣称 5% 边界达标。
- 计时前校准同一 batch 操作数，目标至少 2ms / 200 个观察间隔，正式样本拒绝低于 100 个观察间隔。每项 AB/BA 交替 31 对，输出两臂中位数、配对差中位数、名义覆盖率至少 95% 的符号区间和另加两倍观察计时间隔的区间。该区间不是实测平台的一般上界；计时噪声和相邻批次相关性不保证符合独立模型。区间包含 0 时表示本采样未能分辨，不宣称数学上零开销。这里不设隐含合格阈值。
- Browser 需要实际 Chromium DedicatedWorker + COOP/COEP，使用同一实例真实 shared WASM 线性内存。WASM import 合同固定为 `memory`、`host_clock_now`、`pal_blocking_worker`、`benchmark_relative_now` 四项；`pal_blocking_worker` 是 `verification-harness` 的 worker/coordinator 合同实际调用的 PAL 能力，不是构建环境残留。探针与产品 `host-clock-env.ts` 使用相同的 DedicatedWorker / 非 `libos-control` 角色判定，两个实例都提供真实阻塞能力；正式计时路径不增加调用或计数。裸 Browser 探针在计时之外验证时钟和 worker/coordinator 收件；使用独立实例，正式计时不装 probe。将 artifact 单独在 Node WebAssembly import/instantiate 做 smoke 不算获得浏览器运行结果。此探针不是产品 WASM 也不注入测试导出到产品。

```bash
ROOT="$PWD"
TARGET="$ROOT/.tmp/libos-boundary-target"
node scripts/run-long-validation.mjs 300000 -- cargo build \\
  --locked --release -p libos --example libos_boundary_cost --features verification-harness \
  --target-dir "$TARGET" --jobs "$CARGO_BUILD_JOBS"
# 从 apps/web-wasm 运行，加载产品固定的 atomics / shared memory / build-std 配置。
(cd apps/web-wasm && node "$ROOT/scripts/run-long-validation.mjs" 300000 -- \\
  cargo +nightly-2026-09-05 rustc --locked --release -p libos --example libos_boundary_cost \\
    --features verification-harness --target wasm32-unknown-unknown \
    --target-dir "$TARGET" --jobs "$CARGO_BUILD_JOBS" -- \\
    -C link-arg=--initial-memory=16777216)
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-boundary-cost.mjs \\
  native "$TARGET/release/examples/libos_boundary_cost" "$NEW_NATIVE_JSON"
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-boundary-cost.mjs \\
  browser "$TARGET/wasm32-unknown-unknown/release/examples/libos_boundary_cost.wasm" "$NEW_BROWSER_JSON" "$CHROMIUM"
# 仅验证 Browser Worker 契约，不采集计时对。
node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-boundary-cost.mjs \
  browser-contracts "$TARGET/wasm32-unknown-unknown/release/examples/libos_boundary_cost.wasm" "$NEW_CONTRACT_JSON" "$CHROMIUM"
```

同一台机器上的两组测量不要与构建或另一个测试套件同时执行。保留构建日志和 JSON 中的 artifact SHA、CPU affinity、Worker 身份与每对原始记录；不能用 Native 的数值代填 Browser，或用任一热路径结果推断整个引擎、spawn/join、饱和排队、一般负载析构或 Worker 生命周期的成本。
