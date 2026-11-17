# WS1 独立复核记录（2026-11-18）

## 复核主体与来源（如实登记）

- **专职复核代理停滞**：`/root/ws1_independent_review2` 及其自行派生的
  `/root/ws1_independent_review2/ws1_review_fresh` 运行约 40 分钟零产出。
  根因：本机 load average 43+，多核被他人 isla-runner/verilator 任务占满
  （每个 emu 进程 100% CPU），复核代理处于 CPU 饥饿。已中断。
- **实际完成独立复核的是两名未参与 WS1 实施的 agent + L0 复跑**：
  1. `/root/guard_fix3`（fresh，未参与 WS1 实施）：对完整 diff 做只读审查，
     产出 `guard-fix3-verify-20261118.md`（F1/F2/F3 + R3 复现）；
  2. `/root/ws1_review_fresh`（fresh，未参与 WS1 实施）：只读状态核对，
     汇总 F1/F2/F3 与门禁状态（其汇报即复核证据之一）；
  3. L0 抽样复跑：`cargo test -p libos`（90 通过）、
     `cargo test -p libos --features verification-harness`（93 通过）、
     `node --test scripts/libos-browser-boundary.test.mjs`（5/5）、
     旧名 grep 抽查、wasm_tombstone 角色名归类抽查、DROP_NAME 约定抽查。

## 复核结论：**通过，附 3 项登记偏差（F1/F3 已订正，F2 挂账 WS1b）**

### 已核实无问题
- 范围最小性：30 个文件全部符合 ws1-plan v2.1 命名表与消费方同步清单；
  改名之外无逻辑改动（逐文件 diff 审查）。
- 改名一致性：`host_clock_now` 在 Rust extern、TS env 模块、构建门
  （check-web-release-wasm.mjs）、性能夹具（libos-boundary-worker.mjs、
  libos-wait-api-browser.mjs）同名一致；6 个旧名全仓清零（守卫自身除外）。
- 守卫测试质量：banned+required 双向断言、跨语言扫描、豁免登记机制设计正确。
- 两项已批偏差证据属实：ENGINE_ID 与 INGRESS_ID/PUBLISHER_ID/AUXILIARY_ID
  并列（src/wasm_tombstone.rs:222-232）确为主 Worker 角色名；DROP_NAME 改名符合
  文件自身 libos-perf-* 约定且无外部消费。
- 验收数字复跑一致：90/93/5/5 与实施记录一致。
- 大 A 语义：零影响（无 engine/web/server/desktop 业务代码、测试逻辑、
  存档或 API 契约改动；纯命名与测试守卫）。

### F1 · 验收命令选不中守卫用例（证据链缺陷，非代码缺陷）——已订正
`cargo test -p libos terminology_guard` 匹配二进制名、选出 0 个中文用例。
「守卫 4/4 绿」结论成立（guard_fix3 与 L0 均以 `--test terminology_guard`
复跑通过；全量跑时该二进制 4 passed）。ws1-plan.md 验收命令表已订正为
显式 `--test terminology_guard`。

### F2 · 守卫 REGISTERED_RESIDUE 死代码（WS1 新引入 warning）——挂账 WS1b
terminology_guard.rs:41 常量无人使用；用例把三个名字硬编码，存在两份清单。
5 次派发修复代理均因 CPU 饥饿/跑偏未收敛。按"不钻牛角尖"原则不在本批阻塞：
已登记为已知偏差，修复任务（让 REGISTERED_RESIDUE 成为唯一清单 + 守卫范围
限制写进注释 + 宿主侧 shim 登记为 WS1b 残留）并入 WS1b 派工单。
注意：clippy 基线本就红（construction_cleanup_contract 等既有错误），
本批只新增此 1 条。

### F3 · "全仓清零"陈述失实与计划自检自相矛盾——已订正
`engine-clock-env` 在宿主侧约 20 处为**有意保留**（宿主文件名不变）。
ws1-impl-record §2 第 13 项已追加 L0 订正；ws1-plan 完整性自检已按
"分名字两类"重写（原表述永不可满足）。

### R3 · 本机既有失败（不计入本批，pristine HEAD 复现）
Node 24.18 缺失（本机 25.8.2）→ 7 个 web 测试文件失败；
remote-restore.ts:3 TS1294（真实代码缺陷）；tauri-host.ts:815 TS2349
（cleanup 逻辑死代码）；wasm-pack 产物不完整 → 2 个脚本测试失败。
建议单独立账派修（P2/P3），不混入 LibOS 重构。

## 门禁判定
F1/F3 为文档与证据链问题，已当场订正；F2 为测试守卫文件的新 warning，
已登记并附明确修复任务。本批可以提交；**F2 修复完成前，不得宣称
"术语守卫机制完整落地"**。
