# Codex 简报：端到端烟测改用 free-restart 契约并出粗汇总（2026-11-22）

仓库：`/data1/baiyifan/workplace/stock_market_game`（主工作区，当前同一时间只有你一个实现 agent）。
所有注释和文档用中文，专业名词与代码名保持英文。

## 背景（用户已裁定，不得再质疑）

- 上一轮 L1 已写好采集器 `scripts/performance/libos-collect-end-to-end.mjs` 与 `libos-collect-end-to-end.test.mjs`（12 例全绿）。
- 烟测在 Native pair-1 失败：`scripts/libos-product-parity.mjs:512-515` 的 `strict-diagnostic` 分支断言 `continued` 与 `replayed` 字节相等，而并发下事件顺序不同，两次运行差异内容也不同。
- 用户裁定：**允许因并发导致的顺序不同，不要求可复现**；改用 `free-restart` 契约，并用**粗汇总**出数。`free-restart` 分支（`libos-product-parity.mjs` 约 541-550 行）仍保留 `freeRestartContract(witness)` 与 checkpoint/restoredCheckpoint 一致性断言，不得删除或弱化。

## 要做的事（TDD：先红后绿，保存日志）

1. **契约参数化**：`libos-collect-end-to-end.mjs:31` 把写死的 `const CONTRACT = "strict-diagnostic"` 改成默认 `free-restart`，并允许命令行覆盖（仅接受 `strict-diagnostic|free-restart`，其他值显式报错）。收据/`parameters.json` 里如实记录所用契约。先写失败测试（默认值、覆盖、非法值、记录），再实现。注意 `libos-product-parity.mjs` 的 `free-restart` 报告 schema 是 `libos-product-free-restart/v1`，核对 `measuredAuthority` 与收据生成路径在该契约下是否仍能取得 `authority` 各字段（`firstCommittedTick`、`lastCommittedTick`、`lastCommittedSeq`、`readyReceiptSha256`、`factsSha256`、`activeGroups`、`deskExchanges`、`playerAccepts`、`npcOrders`）；若某字段在 free-restart 下取不到，**如实报告缺哪个字段，不要编造**，并保留原始输出。
2. **粗汇总脚本**：新增 `scripts/performance/libos-summarize-end-to-end.mjs` + `.test.mjs`。输入采集器输出目录里的两份收据（或每对原始样本），不经 `libos-end-to-end-performance.mjs` 判定器（因 features/toolchain 两侧不同，判定器会拒绝，这是已知 B1，**不要改判定器**）。输出 JSON + 一段中文文本：每侧 `tickNs` 的 p50/p95、吞吐（tick/s）、`elapsedNs`、`startupNs` 的 3 对中位数，以及 browser 相对 native 的相对差（百分数）；按最近秩取中位数。**输出必须带固定横幅：`非正式烟测：机器非独占，features/toolchain 两侧不同，未经判定器，不得宣称达标`**。用 fixture 测试汇总逻辑（桩数据需在测试里标明）。
3. **运行烟测**（长验收，≤300s，经进程外监督器）：
   - 先记录负载：`uptime`、`ps -eo pid,pcpu,comm --sort=-pcpu | head`；用 `/proc/stat` **间隔至少 10 秒**的两次采样差分选出最空闲的 16 个逻辑 CPU，写成升序 `CPU_SET`；
   - 命令形态：`node scripts/run-long-validation.mjs 300000 -- taskset -c "$CPU_SET" node scripts/performance/libos-collect-end-to-end.mjs --source-root <仓库根> --native-server <仓库根>/target/release/server --browser-executable ~/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome --output <仓库根>/.tmp/endtoend-smoke-20261122/out`（参数名以脚本实际 `--help`/用法为准，先读源码核对，不要凭此处猜）；
   - 制品已存在：`target/release/server`（host-parity feature 构建）与 `apps/web/wasm-pkg`。**源码树若有变化须按采集器规则重新核对摘要；若判定需要重建，先在简报回报里说明再重建**，重建命令见 `agents/libos-endtoend-collector-20261122/smoke/native-build-1.log` / `browser-build-1.log` 顶部；
   - 运行中至少 3 次间隔采样 `/proc/<pid>/status` 的 `Cpus_allowed_list` 与线程 CPU 使用，证明绑核生效、不是单核长跑；保存采样脚本与原始输出；
   - 失败要保留已写 evidence，不要重试掩盖；同一点连续失败 2 次就停下并上报原始 stderr。
4. 跑汇总脚本，得到粗数。

## 范围

- 可改：`scripts/performance/libos-collect-end-to-end.mjs`、其测试；新增 `scripts/performance/libos-summarize-end-to-end.mjs` 与测试；`agents/libos-endtoend-collector-20261122/` 下记录文件。
- **不可改**：`scripts/libos-product-parity.mjs`、`libos-end-to-end-performance.mjs`（判定器）、`libos-end-to-end-budget-v1.json`、任何 `packages/`、`apps/` 源码、任何交易/结算/存档语义、已有测试断言。
- 产物放 `.tmp/endtoend-smoke-20261122/`（不用 /tmp）。

## 硬性规则

- TDD；普通测试单命令与单 case ≤10s；不为让测试通过改断言。
- 防御式：不空 catch、不用默认值掩盖异常；失败显式报错。
- **不要 git add / commit / push / checkout / stash 等任何 git 写操作**（由 Claude 做）。不要 `nohup`/`setsid`/`&`。
- 多核：烟测本身绑 16 核；运行中核对进程树利用率。
- 单步 30 分钟无进展就停下写进报告。

## 验收命令

```bash
node --test --test-concurrency=4 scripts/performance/libos-collect-end-to-end.test.mjs scripts/performance/libos-summarize-end-to-end.test.mjs
node --test --test-concurrency=4 scripts/performance/libos-paired-performance.test.mjs scripts/performance/libos-boundary-cost.test.mjs scripts/performance/libos-collect-performance.test.mjs scripts/performance/libos-end-to-end-performance.test.mjs
```

## 汇报格式（先结论后例子）

结论（通过/部分完成/失败，跳过就说跳过）→ 实际运行的命令与关键原始输出（含红/绿日志路径）→ 改动文件清单 → Native 与 Browser 的 tickNs p50/p95、吞吐、elapsedNs、startupNs 中位数与相对差 → 绑核与负载证据及其局限 → 未决问题。写入 `agents/libos-endtoend-collector-20261122/codex-report-smoke-20261122.md`。不要编造任何数字。
