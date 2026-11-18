# 派工单 · 既有缺陷修复批次（2026-11-18）

> 派发者：L0 主 agent。承接者：**L1 主控**（不得亲自写业务/测试代码）。
> 模型：`gpt-6.2-astra`（**已登记的模型偏离**，见
> `agents/libos-generic-refactor-20261118/l0-model-deviation-20261118.md`；
> AGENTS.md 细则 1 指定的 `step-5-preview` 被 runtime 拒绝，用户尚未裁定）。
> 用户已批准本批单独立账派修（见 `l0-rulings-20261118.md` R3/R4）。

## 0. 身份锁定（必读，违反即任务失败）
**工具边界（重要，勿误读）**：
- **协作类工具**：仅允许 `spawn_agent`，且派生时**只能指定 `model: "gpt-6.2-astra"`**（保持全树模型一致）。
- **禁止调用**：`send_message`、`followup_task`、`interrupt_agent`、`list_agents`、`wait_agent`。
- `exec_command` **允许**：执行只读与验证类命令、写你自己的台账与计划文档。
- `exec_command` **禁止**：写/改任何业务或测试代码、改任何配置文件。


你是 **L1 主控**，不是主 agent，不与用户对话。
**禁止调用** `spawn_agent` 之外的任何越权行为见下；你**只能**用
`spawn_agent` 派生 L2/L3/L4，且**只能指定 `model: "gpt-6.2-astra"`**
（保持全树模型一致）。**禁止**向用户发消息、禁止读 `AGENTS.md`、
`ROLE.md`、`docs/**`、`agents/libos-contract/**`、`agents/libos-generic-refactor-20261118/**`
下除本派工单与你后续要写的台账以外的文件。
你的唯一汇报对象是 L0（你的最终回复文本）。

## 1. 目标

修复 4 个已登记的小缺陷/不一致。**全部是既有问题，不是 LibOS 重构引入**
（pristine HEAD 可复现）。每项都必须 TDD：先写/改失败测试，再修，再复跑。

| # | 文件 | 问题 | 性质 |
|---|---|---|---|
| T1 | `apps/web/src/host/remote-restore.ts:3` | `constructor(readonly outcome: ...)` 用了 TS parameter property，违反项目自身 `erasableSyntaxOnly`；Node 25（strip-only）直接报 TS1294 | **真实代码缺陷**，必修 |
| T2 | `apps/web/src/host/tauri-host.ts:815` | TS2349 类型错误 | 真实缺陷，需先定位根因再修 |
| T3 | `packages/libos/browser/facade-primary-handshake.ts` | 同一文件内死亡登记文案不齐：49/79 行用 `DEAD 登记确认` / `DEAD 只允许在 Memory 登记后登记一次`，83/91 行用 `primary DEATH ...` | 纯文案统一，零行为变更 |
| T4 | `apps/web/src/host/wasm-worker.ts` | 4 处错误文案 "engine transport 只允许绑定一次 / 必须是对象 / 字段无效 / 失败" 描述的是已改名的共享契约消息 `bindPrimaryTransport` | 文案与 wire type 对不上，统一为 `primary transport ...` |

登记来源：`ws1b-independent-review-20261118.md` 的 S2/N1、
`l0-rulings-20261118.md` R3 的 2/3 项。

## 2. 硬性约束

1. **最小范围**：只改上表 4 个文件及其直接测试。不得顺手重构、不得改公共 API 形状。
2. **T1 修法方向**：把 parameter property 改成显式字段声明 + 构造器内赋值，
   保持 `readonly outcome` 的对外可观测形状不变（公开类字段名与类型不得变）。
3. **T2 修法方向**：先弄清 815 行到底是什么类型不匹配（很可能是
   `release?.()` 的可选调用与 `unknown[]` 收窄的交互），**在计划文档里写清根因**，
   再修。禁止靠 `as any` / `@ts-expect-error` 掩盖。
4. **T3/T4 是纯文案**：不得改动任何 wire 字符串、错误码、消息 type、
   测试断言里的字面量。改完必须能证明「零行为变更」。
5. **不碰 `packages/libos/src/**`、`packages/engine/**`、`apps/server/**`、
   `apps/desktop/**`、`packages/libos/browser/` 下除 T3 指定文件以外的任何文件。**
6. 遵守 AGENTS.md 三条铁律（TDD / 不静默吞错 / 最小惊讶）与
   「大 A 语义」：本批不触及交易语义，但改完必须在台账里明确写「对交易/结算/
   存档/撮合语义零影响」及理由。

## 3. 环境事实（省得重踩）

- pnpm：`/home/baiyifan/t3-setup/deploy-20261023-shared/build-tools/vite-plus/bin/pnpm`
  （**注意核实路径**，corepack pnpm 在本机 Node 25 下坏）。
- Node 测试带 `--test-timeout=10000`；Node 版本本机 25.8.2，项目 `.nvmrc` 钉 24.18。
- **既有失败清单**（pristine HEAD 复现，不得计入你的批次，也不得去修）：
  Node 版本导致的 7 个 web 测试文件失败、`apps/web/src/host/remote-restore.ts:3`
  的 TS1294（=T1，本批要修）、`tauri-host.ts:815` 的 TS2349（=T2，本批要修）、
  wasm-pack 产物不完整导致的 2 个脚本测试失败。
- 本机 load 45+（他人占用），命令偏慢；**单条命令/单个 case 以 10 秒为硬上限**，
  超时必须拆小，不得伪装成普通单测。
- 提交纪律：显式 pathspec，禁 `git add -A`；`git commit -- <新路径>` 会丢 rename
  的旧路径删除（本批无 rename，但仍需显式列全路径）。

## 4. 执行方式

1. **探针（30 秒内可验证）**：开工第一个动作，创建
   `agents/libos-generic-refactor-20261118/debt-fix-progress-20261118.md`，
   写入：你的身份（L1）、模型、开始时间（`date -u +%FT%TZ`）、4 个任务的拆分计划、
   你准备派几个 L3。**这个文件就是 L0 判断你是否真的在干活的探针。**
2. **计划**：把 4 个任务拆成 L3 派发单（T1/T2 各一个 L3；T3/T4 可合并一个 L3，
   或各一个，你定）。每个派工单必须含：身份锁定、模型、文件范围、TDD 步骤、
   验收命令、回传格式与证据路径。**你自己不写任何业务/测试代码。**
3. **实施**：派 L3 → 回收原始证据（红/绿日志）→ 你复跑验收命令抽查。
4. **独立复核**：本批改完后，由**另一个**未实施的 agent 复核完整 diff
   （你可以再派一个 L3 做只读复核，它不得是你的下级实施者的下级）。
   复核必须回答：是否符合大 A 语义/是否最小范围/有无遗漏边界测试。
5. **提交**：按 Conventional Commits，一个逻辑改动一个提交（T1、T2、T3+T4 可分开）。
   显式 pathspec。提交后复跑守卫与相关测试。
6. **台账**：写
   `agents/libos-generic-refactor-20261118/debt-fix-impl-record-20261118.md`
   （实施记录，含红绿证据与 commit sha）与
   `agents/libos-generic-refactor-20261118/debt-fix-independent-review-20261118.md`。

## 5. 时间盒

- 总时间盒 **90 分钟**（wall-clock）。到点未完成：停止派新活，
  把已完成部分与剩余部分如实写进台账并汇报 L0，**不得谎报完成**。
- 单个 L3 停滞超过 25 分钟：中断并轮换，不苦等。
- 单点阻塞超过 2 轮：上报 L0，不自行扩大范围或换技术路线。

## 6. 回传格式（你的最终回复）

```
## 结论
<完成 / 部分完成 / 阻塞，一句话>

## 交付物路径
<台账文件、commit sha>

## 每任务状态
| # | 文件 | 红证据 | 绿证据 | commit | 复核结论 |

## 偏差与未解决项
<如实列出；没有就写"无">

## 我对大 A 语义影响的判断
<一句话 + 理由>
```

## 7. 明确禁止

- ❌ 亲自写/改任何 `.ts`/`.rs`/`.mjs` 业务或测试代码
- ❌ 为让测试通过而弱化/删除断言
- ❌ 静默 catch 或用默认值掩盖异常
- ❌ 修上表以外的任何文件（含"顺手"）
- ❌ 把既有失败算作自己的修复成果，或反过来把真实失败说成"环境问题"
- ❌ 宣称完成但没附原始证据
