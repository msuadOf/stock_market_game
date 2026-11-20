# 平台边界裁定与守卫（2026-11-21）

> 提出者：用户。裁定：**WASM/Native 差异只允许出现在 LibOS 里**；改 WASM 实现应当只改
> LibOS，其他地方不该被牵连；是否改坏由回归测试判断。
> 实施者：L0 主 agent（独自实施，无 subagent 可用）。独立复核门禁：未闭合。

## 1. 现状测量（先测后判）

Rust 侧 `cfg(...wasm...)` / `cfg(...target_arch...)` 出现次数：

| 位置 | 生产代码 | 测试代码 | 判定 |
|---|---|---|---|
| `packages/libos/src` | **53** | 15 | 唯一允许的平台分支集中地 |
| `apps/web-wasm/src` | 32 | 38 | 登记在案：把 libos 绑到浏览器的 wasm 外壳 |
| `packages/engine` | **0**（15 处全是 `verification-harness` 门控的验证导出） | 158（`#[cfg(all(test, not(target_arch="wasm32")))]` 形态的"只在 native 跑的测试模块"） | 逻辑层生产代码对平台无感知 |
| `apps/server/src` | **0** | 0 | 干净 |
| `apps/desktop/src-tauri/src` | **0** | 0 | 干净 |

TS 侧：`packages/libos/browser/` 提供 23 个执行机制原语（supervisor、thread-binding、
wait-abort/death、tombstone、scheduler、transport…）；`apps/web/src/host/` 114 个非测试
文件中约 15 个触碰 wasm 概念，形态全部是**产品策略注入**或**应用自己的 Worker 拓扑**。
样例 `apps/web/src/host/facade-wasm-module.ts` 只有 13 行：re-export libos 原语，仅注入
产品内存配额（`WASM_PRODUCT_MEMORY_*`）。README 已写明边界：「产品选择 Worker 入口、
加载哪个 WASM 模块、分配多少 Memory，LibOS 管理共享槽位、启动/关闭、等待、时钟与故障观测」。
反向依赖检查：libos 对 `apps/` 的提及全部位于文档注释，无 `use`/`import`。

**结论：用户要的边界已经基本成立**，此前"改一处要重新核对别处"的说法只适用于
*改变拓扑/所有权*（例如把推进循环搬进专用线程）这类语义改动，不适用于
*在 libos 内部改 WASM 实现*。后者今天确实是 libos-only。

## 2. 把裁定变成可执行的不变量

新增 `scripts/libos-platform-boundary.test.mjs`（3 个用例）：

1. 消费方（engine / server / desktop）**生产代码零平台分支**；测试目录、`_tests.rs`、
   `#[cfg(test...)]` 与 `verification-harness` 验证导出是登记例外。
2. libos 必须**仍然同时持有两端分支**（≥20 处，且 wasm 与 native 两臂都在）——防止封装
   被悄悄掏空到消费方。
3. 通用库**不得反向依赖产品代码**：libos 的 Rust 不得 `use apps::...`，`libos/browser/*.ts`
   不得 import `apps/` 路径。

红证据：往 `packages/engine/src/session.rs` 生产代码注入一行
`#[cfg(target_family = "wasm")]`，守卫立即以该文件行号报红（`libos-platform-boundary-red-20261121.log`）。
绿证据：还原后 3/3 通过（`libos-platform-boundary-green-20261121.log`），工作树无残留 diff。

## 3. 这条裁定对后续工作的约束

- 新增平台差异 → 只能落在 `packages/libos`（或登记 `apps/web-wasm` 外壳）。
- 若确需在消费方加平台分支，先改本守卫并说明理由，不得静默破例。
- "改 WASM 实现只改 libos"现在是**被测的性质**，不是承诺。

## 4. 未决

- TS 侧尚无等价机械守卫（难以判定"是否复制了 libos 原语"），目前只保证 libos 不反向依赖。
- 独立复核门禁未闭合。
