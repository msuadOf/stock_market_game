# LibOS 验证与性能量测资产盘点（2026-11-18，L0 有界侦察）

> 说明：本文件由 L0 以只读命令直接盘点写成（原定派给 L1 审计代理，两个执行代理
> 跑偏，按"不钻牛角尖"原则由 L0 补做）。所有结论附命令输出或文件证据。

## 1. 现有合同测试（packages/libos/tests/）

| 文件 | 覆盖契约点 | 平台 | 证据 |
|------|-----------|------|------|
| `wait_api_contract.rs` | 时钟算术与错误边界；协调者队列超时与断连；worker 按序排空并区分硬停 | Native（`#![cfg(not(target_family = "wasm"))]`），与 Browser 验证入口同源（`support/wait_api.rs` + `examples/libos_wait_api_contract.rs`） | 文件头 1-24 行 |
| `deferred_reclamation_contract.rs` | 有界后台析构：FIFO、队列满、断开、恰好一次 | Native only，需 `verification-harness` feature | 文件头 1-3 行；Browser 对应严格合同 `run.mjs --deferred-contract` **当前为红**（见 agents/libos-contract/deferred-reclamation.md：WASM 返回 Inline，Native 返回 Queued） |
| `worker_handle_contract.rs` | thread facade：任务错误算业务结果、JoinFailure 分类、WorkerDeath 分类 | Native only | 文件头 1-14 行 |
| `construction_cleanup_contract.rs` | 构造异常：未登记即断开、部分构造先唤醒后断开、未移交所有权区分未启动/有清理义务 | Native only | 文件头 1-14 行 |

**机制结论**：语义一致的实现方式是"同一份 shared 合同 + 两端各自入口"（wait_api 已同源，
其余三个合同目前只有 Native 入口，WASM 侧无对应运行入口）。

## 2. 边界成本探针（封装税 ≤5% 口径）

- `packages/libos/examples/libos_boundary_cost.rs`（468 行，release example，不链接产品）：
  探针含 clock-now / buffered-recv / idle-deadline / spawn-join / message-handoff /
  shutdown-wake / queued-drop-return / queued-drop-complete；两臂在同一份制品内对照
  （`direct_*` vs `facade_*`）。
- `scripts/performance/libos-boundary-cost.mjs`：跑 native / browser / browser-contracts
  三臂；用法见 scripts/performance/README.md 第 73-89 行（cargo 构建命令 + taskset 隔离）。
- 预算 schema `libos-boundary-budget-v1`：每项 `maxMedianDeltaNs` 与
  `maxMedianDeltaFraction`；31 对 AB/BA；区间跨线为 inconclusive，整区间超阈才算
  regression；**预算不得从待验收样本倒推**。
- 运行方式：`node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-boundary-cost.mjs ...`

## 3. 端到端产品对照（Native vs WASM）

- `scripts/performance/libos-collect-performance.mjs` + `libos-paired-performance.mjs`：
  分别跑 Native Server API/WS 与浏览器真实 shared-memory WASM Worker，分开判定，
  不比较绝对速度；receipt schema `libos-performance-receipt-v1`（sourceSha /
  sourceTreeSha256 / artifactSha256 / samples）。
- `scripts/libos-product-parity.mjs`：真实 HTTP/WS 与真实 Browser Worker 的 E2E 事实
  对照（fixtures：scripts/fixtures/libos-product-scenario.mjs）。
- 运行方式：`node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-collect-performance.mjs ...`（README.md 第 50-52 行）。

## 4. Browser 边界守护（TS 侧）

- `scripts/libos-browser-boundary.test.mjs`：校验 `packages/libos/browser` 必备模块清单
  （facade-slot-protocol、engine-supervisor、wasm-tombstone 等 15 个）、无符号链接、
  无产品字符串（stock-game/CATALOG_BASELINE_FAILED/StockCatalog）、完整回归源码指纹。
- 运行命令（普通 Node 测试，timeout 10000）：`node --test scripts/libos-browser-boundary.test.mjs`。

## 5. 长验收约束现状

- `scripts/run-long-validation.mjs` 强制 `LONG_VALIDATION_MAX_MS`（300000ms）deadline，
  带进程树清理预留；所有长采样必须经它执行。

## 6. 缺口清单（相对"语义一致 + 30%/5% 双口径"验收）

1. **30% 端到端口径未定义**：现有预算体系只覆盖"封装税 ≤5%"（边界成本）。端到端
   Native vs WASM ≤30% 需要新的判定文档：测哪个负载（建议复用 libos-product-scenario
   fixture）、16 核 taskset 集合、样本对数、通过区间。缺 budget 文件与判定脚本参数。
2. **三个合同缺 WASM 入口**：deferred_reclamation / worker_handle / construction_cleanup
   只有 Native 运行入口；WASM 侧要么补同源入口，要么显式登记"该契约仅 Native 适用"
   及理由（不得沉默跳过）。
3. **deferred reclamation 语义缺口已知为红**：WASM Inline vs Native Queued
   （agents/libos-contract/deferred-reclamation.md 已定位，属重构必须处理项）。
4. **"离开本项目可用"无可执行证明**：缺一个独立消费验证（如最小外部 crate / 文档化
   公开 API + rustdoc 门禁 / 不依赖本仓库 workspace 的构建检查）。现有证据只有
   browser-boundary 测试的字符串黑名单。
5. **browser-contracts 臂与三合同的关系未文档化**：libos_boundary_cost 的
   browser-contracts 臂测什么、与 tests/ 下四合同如何分工，无说明。

## 7. 可直接复用资产

- 四合同测试 + support 同源机制（wait_api 已是同源范式）。
- libos_boundary_cost 探针与 libos-boundary-cost.mjs 三臂运行器 + budget schema。
- libos-collect/paired-performance 端到端采集与判定器。
- libos-product-parity E2E 事实对照 + fixture。
- run-long-validation 300000 deadline 执行器。
- browser-boundary TS 边界守护测试。
