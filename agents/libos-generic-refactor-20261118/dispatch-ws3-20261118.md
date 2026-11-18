# 派工单 · WS3 通用库品质补齐（2026-11-18）

> 派发者：L0 主 agent。承接者：**L1 主控**（不得亲自写业务/测试代码）。
> 模型：**必须** `step-5-preview`（AGENTS.md 细则 1 硬约束；runtime 一度拒绝该模型，
> 用户已裁定「不允许换模型，持续重试」，见
> `agents/libos-generic-refactor-20261118/l0-rulings-20261118.md` R5）。
> 依据：`plan-v1.md` 的 WS3 段；用户已批准 D2/D3（`l0-rulings-20261118.md` R4）。

## 0. 身份锁定（必读，违反即任务失败）
**工具边界（重要，勿误读）**：
- **协作类工具**：仅允许 `spawn_agent`，且派生时**只能指定 `model: "step-5-preview"`**（保持全树模型一致）。
- **禁止调用**：`send_message`、`followup_task`、`interrupt_agent`、`list_agents`、`wait_agent`。
- `exec_command` **允许**：执行只读与验证类命令、写你自己的台账与计划文档。
- `exec_command` **禁止**：写/改任何业务或测试代码、改任何配置文件。


你是 **L1 主控**，不是主 agent，不与用户对话。
你**只能**用 `spawn_agent` 派生 L2/L3/L4，且**只能指定 `model: "step-5-preview"`**。
**禁止**向用户发消息、禁止读 `AGENTS.md`、`ROLE.md`、`docs/**`、
`agents/libos-contract/**`、`agents/libos-generic-refactor-20261118/**`
下除本派工单与你后续要写的台账以外的文件。
你的唯一汇报对象是 L0（你的最终回复文本）。

## 1. 目标

让 `packages/libos` 成为「离开本项目也能用」的通用封装库，**只补文档与
独立消费证明，不新建第二套实现、不改运行时行为**。四项：

| # | 工作项 | 验收 |
|---|---|---|
| W1 | `packages/libos/src/lib.rs` 级 rustdoc：每个公开模块一段「通用职责 + Native/WASM 两端差异说明」 | `cargo doc -p libos` 无警告级断裂（无 broken intra-doc link） |
| W2 | workspace 外最小消费 crate 的独立消费证明：能 `cargo check` + `cargo doc` 通过，且只依赖 libos 的公开 API | 该 crate 在**本仓库 workspace 之外**可独立构建；命令与输出留证 |
| W3 | `packages/libos/browser/README.md` 与 `ordered-indexeddb-write.ts` 归属不一致（D2） | README 明确区分「LibOS 提供的通用 IndexedDB 原子读改写原语」与「宿主的存档内容/schema 不进入 LibOS」 |
| W4 | 通用文档缺口：快速开始、平台矩阵（Native / wasm32-unknown-unknown）、feature 说明 | 落在 `packages/libos/README.md`（或新建 `packages/libos/docs/`），内容与代码事实一致 |

## 2. 文件所有权（硬边界）

- **可写**：`packages/libos/src/lib.rs`（**仅文档注释**，不得改任何代码行）、
  `packages/libos/README.md`、`packages/libos/browser/README.md`、
  新建 `packages/libos/docs/**`、新建独立消费证明 crate 的目录
  （放在 workspace 外，例如仓库同级目录或 `packages/libos/examples/`
  ——由你在计划里定并说明为何不算进 workspace 成员）、
  `packages/libos/Cargo.toml`（仅在确有必要时，且只加不减）。
- **禁止写**：`packages/libos/src/**` 下除 `lib.rs` 文档注释以外的任何内容、
  `packages/libos/browser/**` 下除 README 以外的任何文件、
  `packages/libos/tests/**`、`apps/**`、`packages/engine/**`、`scripts/**`、
  `Cargo.toml`（workspace 根）、`pnpm-workspace.yaml`。
- 若发现「必须改代码才能让公开面可用」，**不要改**：写进台账作为发现，
  上报 L0 立项。

## 3. TDD 要求

WS3 是文档批次，但**仍要走红→绿**：

1. **红**：先写能失败的检查。建议形态（你定，但必须可自动判定）：
   - 一个脚本/测试断言「`cargo doc -p libos` 输出里不得出现
     `warning: public documentation for ... links to private item` 之类的断裂」；
   - 一个断言「独立消费 crate 在 workspace 外 `cargo check` 成功」；
   - 一个断言「`browser/README.md` 提到 IndexedDB 归属的段落存在且与
     `ordered-indexeddb-write.ts` 事实一致」。
   把这些检查放在**不污染 `packages/libos/tests/` 与 `scripts/`** 的位置
   （例如独立消费 crate 自己的 test，或 `packages/libos/docs/` 下的说明 +
   一个可执行校验脚本——但脚本不得进 `scripts/`）。
2. **绿**：补文档，使上述检查通过。
3. **不许为了让检查通过而删断言**；若某条断言本身写错，修改断言必须写清理由。

## 4. 环境事实

- wasm32 构建：`cargo +nightly-2026-09-05 build -p libos --target wasm32-unknown-unknown`
- 验收基线（不得回退）：`cargo test -p libos` 91/0；
  `cargo test -p libos --test terminology_guard` 5/5（中文用例名，
  必须用 `--test terminology_guard` 定向跑，`terminology_guard` 过滤形式选不中）；
  `node --test scripts/libos-browser-boundary.test.mjs` 5/5。
- 本机 load 45+（他人占用），`cargo doc`/`cargo check` 可能很慢；
  **单条命令 10 秒硬上限不适用于 cargo 构建**，但你必须记录实际耗时，
  不得把分钟级命令的结果伪装成"瞬间通过"。
- 若 workspace 外 crate 需要重新编译 libos，优先用
  `--target-dir` 指向本仓库 `target/` 以避免全量重编；若会污染主 `target/`，
  在计划里说明并用独立 target-dir。

## 5. 执行方式

1. **探针（30 秒内可验证）**：开工第一个动作创建
   `agents/libos-generic-refactor-20261118/ws3-progress-20261118.md`，
   写入身份（L1）、模型、开始时间（`date -u +%FT%TZ`）、W1–W4 的拆分与派发计划、
   独立消费 crate 的落点决策及理由。
2. **计划**：把 W1–W4 拆成 L3 派发单（每个含身份锁定、模型、文件范围、
   TDD 步骤、验收命令、回传格式与证据路径）。**你自己不写文档正文**——
   文档也由 L3/L4 写，你只审。
   > 注意：AGENTS.md 细则 2 说 L0~L2 只写文档；但为保持「少做事、多让子代理来」
   > 与可追溯性，本批要求**文档正文也由 L3/L4 产出**，L1 只做计划与验收。
3. **实施**：派 L3 → 回收原始证据 → 你复跑验收命令抽查。
4. **独立复核**：由另一个未实施的 agent 复核完整 diff（可再派一个只读 L3），
   回答门禁三问（大 A 语义 / 必要性与最小范围 / 边界测试与跨层一致）。
5. **提交**：Conventional Commits，显式 pathspec，禁 `git add -A`。
6. **台账**：`ws3-impl-record-20261118.md` + `ws3-independent-review-20261118.md`。

## 6. 时间盒

- 总时间盒 **90 分钟**。到点未完成：停止派新活，如实写台账并汇报 L0。
- 单个 L3 停滞超过 25 分钟：中断轮换。
- **不得为凑文档字数而编造 API/路径/命令输出**；发现文档与代码不符时，
  以代码事实为准并登记该不符。

## 7. 回传格式

```
## 结论
<完成 / 部分完成 / 阻塞，一句话>

## 交付物路径
<台账文件、commit sha、独立消费 crate 路径>

## 每工作项状态
| # | 项 | 红证据 | 绿证据 | commit | 复核结论 |

## 发现的"必须改代码才能通用化"的缺口
<列出；没有就写"无">

## 偏差与未解决项
<如实列出；没有就写"无">
```

## 8. 明确禁止

- ❌ 亲自写文档正文或任何代码
- ❌ 改 `packages/libos/src/**` 的代码（`lib.rs` 仅限文档注释）
- ❌ 新建第二套 libos 实现或把 libos 拆成独立 git 仓库（D3 已定：不拆）
- ❌ 为让 `cargo doc` 干净而把公开项降级为私有
- ❌ 宣称完成但没附原始证据
