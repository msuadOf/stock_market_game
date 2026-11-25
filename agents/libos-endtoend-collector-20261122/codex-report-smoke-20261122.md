# LibOS 端到端烟测回报（2026-11-22）

## 结论

**部分完成。** 既有采集器与相关回归共 32 例通过。契约参数化、粗汇总入口、它们的 TDD 与独立复核受派工阻塞。按相同拓扑直接调用现有 `runLibosProductExperiment` 的两次 `free-restart` 探测都停在 Native `pair-1`。第一次等待 Server 启动超时。第二次进入产品场景，关闭会话时收到 HTTP 500 `SHUTDOWN_REJECTED`，有两份日终归档仅已排队，尚未确认耐久。Browser 未开始执行，两次均未返回可汇总的样本。

本会话原生派工明确指定 `step-5-preview`，工具返回 ``Unknown model `step-5-preview` for spawn_agent``，列出的可用模型为 `gpt-6.1-sol`、`gpt-6.2-sol`、`gpt-6-astra`、`gpt-6.2-astra` 与 `gpt-6.1-terra`。按 `AGENTS.md` 的模型硬约束和层级分工，本轮由 L0 完成只读核验、进程采样和回报。采用现有产品入口做诊断，是为了在派工受阻时仍能验证真机制品的 `free-restart` 路径。保留两次失败后停止，避免第三次运行覆盖或混入证据。正式采集器入口与预定输出目录 `out/` 均未使用。

## 实际运行与原始证据

两组普通测试均用 10000ms case timeout、10000ms 进程树上限与文件并发 `4`。`TMPDIR` 指向仓库内 `.tmp/endtoend-smoke-20261122/tmp`。

```bash
node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 --test-concurrency=4 scripts/performance/libos-collect-end-to-end.test.mjs
node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 --test-concurrency=4 scripts/performance/libos-paired-performance.test.mjs scripts/performance/libos-boundary-cost.test.mjs scripts/performance/libos-collect-performance.test.mjs scripts/performance/libos-end-to-end-performance.test.mjs
```

- 既有采集器 `tests 12`、`pass 12`、`fail 0`，runner 用时 `390.77978ms`。回归 `tests 20`、`pass 20`、`fail 0`，runner 用时 `322.431145ms`。两条命令均退出 `0`。本轮没有新 TDD 红、绿日志，新汇总测试文件缺失，因此简报第一条双文件验收未运行。 [采集器基线日志](../../.tmp/endtoend-smoke-20261122/baseline-collector.log) · [回归基线日志](../../.tmp/endtoend-smoke-20261122/baseline-regression.log)
- 探测启动命令如下。两次均由 `node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node …` 监督，设置 `expectedGroups=1`、预热 `8` tick、测量 `52` tick，沿用 Native/Browser、Browser/Native、Native/Browser 的串行交错计划。 `free-restart` 明确传给单宿主 API。 [首次完整命令](../../.tmp/endtoend-smoke-20261122/probe-command.txt) · [第二次完整命令](../../.tmp/endtoend-smoke-20261122/retry/probe-command.txt)

```bash
python3 .tmp/endtoend-smoke-20261122/sample-and-run.py
python3 .tmp/endtoend-smoke-20261122/sample-and-run.py retry
```

- 首次用时 `20.833828s`，监督器退出 `1`。原始 stderr 为 `Error: 等待超时：临时 Native Server 启动`。随后用同一制品、同一 CPU 集合与独立数据库，单独运行 `node scripts/run-with-deadline.mjs 6000 -- taskset -c "$CPU_SET" env -u ENGINE_STEP_RUNTIME -u STOCK_GAME_PARITY_GROUPS RUST_LOG=info NO_COLOR=1 "$PWD/target/release/server" --services server --new-market --bind 127.0.0.1:0 --database "$PWD/.tmp/endtoend-smoke-20261122/native-startup-diagnostic/market.sqlite"`。Server 输出 `HTTP/WS service starting addr=127.0.0.1:33341 services=Server`，监督器在预设期限结束常驻进程。以此为依据保留制品并再试一次。 [首次 stdout](../../.tmp/endtoend-smoke-20261122/probe.stdout) · [首次 stderr](../../.tmp/endtoend-smoke-20261122/probe.stderr) · [首次结果](../../.tmp/endtoend-smoke-20261122/probe.result) · [单独启动 stdout](../../.tmp/endtoend-smoke-20261122/native-startup.stdout) · [单独启动 stderr](../../.tmp/endtoend-smoke-20261122/native-startup.stderr)
- 第二次用时 `22.963031s`，监督器退出 `1`。原始错误内层为 `HTTP 500：{"code":"SHUTDOWN_REJECTED","message":"归档关闭超时；仍在途的写入结果未知，不能报告已耐久；2 份日终归档仅已排队，尚未确认耐久"}`。`runLibosProductExperiment` 在原始 witness 返回前抛出 `AggregateError`，因此只留下预检产物。两次都停在同一配对的同一宿主，分别失败在启动与关闭阶段。 [第二次 stdout](../../.tmp/endtoend-smoke-20261122/retry/probe.stdout) · [第二次 stderr](../../.tmp/endtoend-smoke-20261122/retry/probe.stderr) · [第二次结果](../../.tmp/endtoend-smoke-20261122/retry/probe.result)

### 制品与 authority 核对

- 两次预检和探测后复算的 `sourceTreeSha256` 均为 `ab0aae5eb776d9a730704939783986022121ff6bb58ae067a028fb8dde58c087`。`HEAD` 为 `c29ec0888c02f069c2eee6bcb50d7b8ee8bdc4b6`，预检时工作区有未提交文件。Native 可执行文件 SHA-256 两次均为 `992906fd0749a5d9b4bffeea5c29fe375c411551d603e64a85f1de66f6694aee`。Cargo fingerprint 记录 `host-parity`，`server.d` 中 533 个仓库内非 `target/` 依赖的 mtime 均未晚于制品。Native 准备检查覆盖可执行字节与依赖时序，历史构建未提供绑定各文件内容的 manifest。 [首次预检](../../.tmp/endtoend-smoke-20261122/probe/preflight.json) · [第二次预检](../../.tmp/endtoend-smoke-20261122/retry/probe/preflight.json) · [收尾源码身份](../../.tmp/endtoend-smoke-20261122/source-after-probes.json) · [Native 依赖时序](../../.tmp/endtoend-smoke-20261122/native-dependencies.txt)
- WASM 当前 Rust 源码闭包摘要、WASM 字节和 glue 字节均与 build provenance 一致。构建范围内未发现触发重建的变化，两侧沿用现有制品。Native 使用 `host-parity` 与 `rustc 1.96.1`，Browser 使用默认 features 与 `nightly-2026-09-05`（`rustc 1.100.0-nightly`）。 [WASM provenance](../../apps/web/wasm-pkg/wasm-build-provenance.json) · [Native 工具链](../../.tmp/endtoend-smoke-20261122/native-toolchain.log) · [Browser 工具链](../../.tmp/endtoend-smoke-20261122/browser-toolchain.log)
- 源码核对显示 `libos-product-free-restart/v1` 用于 `mode: "parity"`。采集器分别用 `mode: "native"` 与 `mode: "browser"`，成功时这两个入口在 `free-restart` 下也返回 `libos-product-single-host/v1` 及完整 `witness`。两种契约在返回前都检查 `checkpoint` 与 `restoredCheckpoint` 的一致性并运行 `freeRestartContract(witness)`。 [现有产品入口](../../scripts/libos-product-parity.mjs#L505)
- `measuredAuthority` 读取 `trace`、`inputs`、`checkpoint.ingress_receipt_cursors`、`groups`、`desks`，采集器随后从 `facts` 和 `receiptWitness` 计算两个 SHA-256。按源码，九个字段的输入均有对应返回路径。本轮产品入口未返回真实 witness，因此两侧的 `firstCommittedTick`、`lastCommittedTick`、`lastCommittedSeq`、`readyReceiptSha256`、`factsSha256`、`activeGroups`、`deskExchanges`、`playerAccepts`、`npcOrders` 均无实测值。当前回归使用 fixture，覆盖字段流转。 [测量窗 authority](../../scripts/performance/libos-performance-window.mjs) · [采集器](../../scripts/performance/libos-collect-end-to-end.mjs#L168)

## 改动文件清单

- 仓库工作记录新增本报告。采集器、测试、判定器、预算、产品入口及 `apps/` 和 `packages/` 的源码没有本轮编辑，既有用户改动保留。未执行 Git 写操作。
- `.tmp/endtoend-smoke-20261122/` 保存探测及采样脚本、验收基线日志、负载采样、预检、进程树原始记录和两次失败的 stderr。第二次运行在独立的 `retry/` 目录，首次输出保留。 [产品入口探测脚本](../../.tmp/endtoend-smoke-20261122/probe-free-restart.mjs) · [负载与进程采样脚本](../../.tmp/endtoend-smoke-20261122/sample-and-run.py)

## 粗汇总

**非正式烟测：机器非独占，features/toolchain 两侧不同，未经判定器，不得宣称达标**

没有两份可用收据或三对样本，粗汇总 JSON 和中文运行输出均未生成。表中 `—` 表示对应指标无可用实测样本。

| 指标 | Native 三对中位数 | Browser 三对中位数 | Browser 相对 Native |
| --- | ---: | ---: | ---: |
| `tickNs` p50 | — | — | — |
| `tickNs` p95 | — | — | — |
| 吞吐（tick/s） | — | — | — |
| `elapsedNs` | — | — | — |
| `startupNs` | — | — | — |

## 绑核、负载与局限

| 运行 | 启动前 load average（1 / 5 / 15 分钟） | `/proc/stat` 差分间隔 | 升序 `CPU_SET` | 进程树 / Native 采样数 |
| --- | --- | ---: | --- | ---: |
| 首次 | 11.14 / 9.74 / 15.70 | 10.101019s | `2,14,30,64,65,66,67,70,72,73,78,79,83,95,117,118` | 41 / 21 |
| 第二次 | 10.39 / 10.23 / 15.06 | 10.100936s | `21,22,23,45,50,51,71,74,77,78,79,85,86,87,90,127` | 45 / 41 |

- 采样从允许运行的逻辑 CPU 中按 `/proc/stat` 的 busy 比例选最空闲的 16 个，排除 idle 和 iowait，并以 CPU 编号打破并列。两轮 Node 探测进程与 Native Server 的 `/proc/<pid>/status` 均报告对应的 16 个 CPU。外层监督器处于 `taskset` 之外。首次和第二次在选中集合的采样窗中，busy 比例分别为约 `0.40%–1.39%` 与 `0.10%–0.60%`。 [首次负载](../../.tmp/endtoend-smoke-20261122/load-before.txt) · [首次 CPU 排名](../../.tmp/endtoend-smoke-20261122/cpu-select.txt) · [第二次负载](../../.tmp/endtoend-smoke-20261122/retry/load-before.txt) · [第二次 CPU 排名](../../.tmp/endtoend-smoke-20261122/retry/cpu-select.txt)
- 每约 `0.5s` 采样进程树及线程的 `utime`、`stime` 和最后运行 CPU。首次 Native 主线程 21 次均处于 `D` 状态，相邻样本间没有记录到 Native CPU tick 增量。第二次 Native 有 5 个出现 CPU 时间增量的线程，含 4 个 `tokio-rt-worker`。其峰值采样区间约 `0.47` 个逻辑 CPU 的等效用量，记录到增量线程最后运行在 CPU `23`、`86`。第二次探测 Node 峰值约 `1.15` 个逻辑 CPU 的等效用量。第二次 Native 主线程 10 次处于 `D`，对应 `wchan=barrier_all_devices`。 [进程差分摘要](../../.tmp/endtoend-smoke-20261122/proc-observations.txt) · [首次进程采样原文](../../.tmp/endtoend-smoke-20261122/proc-samples.jsonl) · [第二次进程采样原文](../../.tmp/endtoend-smoke-20261122/retry/proc-samples.jsonl)
- 这些数据验证 Native 探测期间的绑核与多线程活动，完整交易测量窗和 Browser 利用率仍待验证。`barrier_all_devices` 与归档超时提供了存储等候线索，具体延迟来源未定位。系统同时有其他用户和进程，且 CPU 忙碌度采样不衡量存储争用。 [两次 `/proc/stat` 原文目录](../../.tmp/endtoend-smoke-20261122/)

## 未决问题

1. 代码交付仍需可用的 `step-5-preview` 会话，或者针对模型限制的显式例外，之后按 L1 → L3 派工，先红后绿，再由未实施者审查完整 diff。当前 T4 明确断言 `strict-diagnostic`。可让 T4 显式选择该契约并保留原断言，再增加默认 `free-restart`、非法值和落盘用例。现有 `libos-performance-receipt-v1` 与 `context` 均校验精确字段，兼容路径是在每侧配对 evidence 与收据同目录的 `parameters.json` 记录契约。如果要求收据 JSON 内新增键，需要单独裁定 schema 变更。 [既有 T4](../../scripts/performance/libos-collect-end-to-end.test.mjs#L174) · [收据校验](../../scripts/performance/libos-paired-performance.mjs#L102)
2. 真机验收仍缺 Native 成功关闭并返回 witness 的证据。可在存储等待恢复后做新批次，也可先单独诊断归档关闭超时。两者均需保留现行 checkpoint 与自由恢复断言。待正式采集得到三对样本后，再用最近秩计算每次运行的 tick p50/p95 和每侧三对中位数，并按 `(Browser 中位数 / Native 中位数 - 1) × 100%` 计算相对差。吞吐用 `tickNs.length × 10^9 / elapsedNs`。 [既有性能口径](../../scripts/performance/libos-paired-performance.mjs#L139)
