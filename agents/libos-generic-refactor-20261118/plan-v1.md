# LibOS 通用化重构 · 总计划 v1（2026-11-18）

依据：direction-20261118.md（方向）、coupling-recon-20261118.md（耦合侦察）、
verification-baseline.md（验证资产盘点）。

## 验收判据（双条件，缺一不可）

1. **语义一致**：四合同（wait_api / deferred_reclamation / worker_handle /
   construction_cleanup）在 Native 与 WASM 两端同源运行且行为一致；已知红项
   （deferred reclamation WASM Inline vs Native Queued）必须修复或有显式豁免登记。
2. **性能相近**：16 核 taskset 下，端到端 Native vs WASM 差距 ≤30%
   （口径定义见 WS5）；LibOS 封装税相对同底座直连 ≤5%（既有工程线，
   31 对 AB/BA，预算不从样本倒推）。

## 工作流（按依赖排序；实现全部走 L1 主控 → L3/L4 实施）

### WS0 · 基准确认（半日）
- plan：无需新计划，直接执行。
- TDD/动作：跑通现有四合同（native）+ browser-boundary Node 测试 + libos_boundary_cost
  构建，记录基线绿/红清单（deferred reclamation browser 合同预期为红）。
- 验收：命令与输出存档于本目录 baseline/。
- 目的：后续所有"保持绿"有参照；暴露环境问题（缺 chromium 等）早于动代码。

### WS1 · Rust 侧术语去项目化（engine→host）
- plan（L1 先出）：命名表（旧名→新名逐一对应，含错误文本与测试断言）、
  守卫测试清单、构建/CI 同步点清单。
- TDD：先写**失败的守卫测试**（公开 API 与 wasm import 名不得包含 "engine"，
  用 libos 自有测试或 tests/ 下新合同文件承载）→ 重命名 → 守卫与四合同全绿。
- 实施范围：coupling-recon 3.1 表中 Rust 全部条目。
- 验收：`cargo test -p libos`（含 verification-harness feature 的合同）+
  守卫测试 + `cargo build -p libos --target wasm32-unknown-unknown` 通过；
  引擎侧 `cargo check --workspace` 不回归（消费面零改动，除 import 名内部对齐）。
- 禁止：借机构筑 API；不得改任何交易/结算/存档语义。

### WS2 · TS 侧术语去项目化（engine→host）
- 依赖 WS1 的命名表（wasm import 名两端必须一致）。
- plan（L1 先出）：文件重命名清单（engine-clock-env.ts→host-clock-env.ts 等）、
  vite alias 与产物白名单同步点、browser-boundary.test.mjs required 清单更新、
  apps/web 侧 import 路径同步范围。
- TDD：先更新 browser-boundary 测试期望（新文件名清单）→ 重命名与改 import →
  `node --test scripts/libos-browser-boundary.test.mjs` 绿 + wasm 构建 +
  真实浏览器 fixture（libos-product-parity 或等价冒烟）不回归。
- 验收命令与未通过项目的如实记录。

### WS3 · 通用库品质补齐（文档 + 独立消费证明）
- 依赖 WS1/WS2（文档引用最终命名）。
- plan（L1 先出）：lib.rs 级 rustdoc 结构（每个公开模块一段"通用职责 + 两端差异
  说明"）、缺少哪些通用文档（快速开始、平台矩阵、feature 说明）、
  "独立消费"证明方式（建议：workspace 外最小 crate `cargo check` 示例 +
  `cargo doc` 无 broken intra-doc link 检查；**不新建第二套实现**）。
- TDD：先写独立消费冒烟测试/示例（红：当前公开面缺文档或示例编译不过）→ 补文档 →
  绿。
- 验收：`cargo doc -p libos` 无警告级断裂；冒烟示例可编译；browser/README.md
  与 ordered-indexeddb-write.ts 的归属不一致按决策项 D2 处理。

### WS4 · 语义一致缺口修复（deferred reclamation）
- 依据 agents/libos-contract/deferred-reclamation.md 的"最小可验收异步结构"。
- plan（L1 先出）：WASM Reclaimer owner 的接口面（start/close 返回值语义：
  正常 true / 从未启动 false / 失败报错）、两端口径统一后的合同断言清单、
  迁移步骤（先加接口与测试，再切生产，保留 Native 快路径）。
- TDD：先写/修合同测试（红：WASM Inline）→ 实现 owner → 绿；
  加满队列、消费者异常、关闭后拒绝提交的用例；Native 侧不回退。
- 验收：deferred_reclamation 合同两端同源通过；browser 严格合同
  `run.mjs --deferred-contract` 由红转绿（若环境缺 chromium，如实登记为
  环境阻塞并保留 Native 侧证据）。
- 时间盒：这是唯一有真实语义风险的工作流，单点阻塞超过 3 轮上报 L0 降级
  （显式豁免登记 > 无限深挖）。

### WS5 · 性能口径落地与测量
- plan（L1 先出）：30% 端到端口径文档（负载=libos-product-scenario fixture；
  16 核 taskset 集合；样本对数与区间判定；与既有 receipt schema 的关系）、
  budget 文件（schema 沿用 libos-boundary-budget-v1 之外新增端到端判定参数）。
- TDD：先写判定脚本/预算校验（红：无预算文件时判定器应拒绝给出通过结论）→
  补预算 → 采样。
- 动作：边界成本（5% 线）与端到端（30% 线）各一轮；正式基准期间全机独占，
  其他 agent 暂停；经 run-long-validation.mjs 300000 执行。
- 验收：报告含原始数据、制品摘要（sourceSha/artifactSha256）、判定结论；
  不把"没测"写成"通过"。

## 并行与 worktree 纪律

- 主工作区同时只有一个实现 writer；WS1→WS2→WS4 串行（都动 packages/libos）。
- WS3（文档/示例）与 WS5（测量脚本+预算）可在 WS1 命名稳定后并行，但不得与
  在跑的编译/基准争抢机器（基准独占优先）。
- 每个实现 agent 只在自己负责的文件范围内写；跨范围需求上报 L1。

## 检查点（go/no-go）

- CP1（WS0 后）：基线清单确认；环境缺项（chromium/toolchain）显式登记。
- CP2（WS1+WS2 后）：命名去项目化完成，全部既有测试绿；引擎零回归。
- CP3（WS4 后）：语义一致达成或显式豁免；未豁免不得宣称完成。
- CP4（WS5 后）：双口径数据齐；出总报告交 L0，由 L0 向用户汇报。

## 时间盒总预算（wall-clock 建议）

WS0 0.5h / WS1 1.5h / WS2 1h / WS3 1h / WS4 2h（含降级判断）/ WS5 1.5h。
任何工作流超时 1.5 倍未完成：上报进度与剩余，由 L0 决定续跑、降级或改范围。
