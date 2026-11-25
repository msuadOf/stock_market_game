# Codex 简报：Native PAL 第三次独立复核（2026-11-25）

全部输出中文，专业名词与代码名保持英文。**你是复核者，不是实施者**：只允许新建本简报指定的报告和 `.tmp/rereview3-native-pal/` 下的文件；不得修改源码、测试、Cargo 文件、文档。不派生 subagent。git 写操作由 Claude 做。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。**本任务不是只读沙箱**，必须真的写出报告和日志；写入失败立即停下写明。尽早落盘：每答完一个问题就把结论追加进报告。

## 0. 对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读：
- 第二次复核 `agents/libos-server-decouple-20261122/codex-rereview-native-pal-20261124.md`（3 项必须修、3 项建议修）
- 第二轮修复报告 `codex-report-fix2-native-pal-20261124.md`、第三轮修复报告 `codex-report-fix3-native-pal-20261124.md`
- 本轮 diff：`.tmp/fix2-native-pal/implementation.diff` 与 `.tmp/fix3-native-pal/` 下的 diff（以 worktree 当前文件为准）

范围：`packages/libos/src/pal/{mod,ports,native,wasm_pool,contract_tests}.rs`。

## 1. 必答问题（"是 / 否 / 不确定"加证据）

1. **三项必须修是否真修好**：逐项独立验证，不采信修复报告。(1) musl 排除：目标 cfg 是否正确、是否仍有 `todo!()` 进入被排除目标；(2) `join` 终态优先级：先熔断后退出、先退出后熔断、后到本地 panic，在首次探测前/已有 `EBUSY` 后/入口等待阶段各暂停点的行为；(3) 完成通知异常（`EIO` 注入）：`join` 不再成功、已入队等待者能退场。自己写独立的受控用例（放 `.tmp/rereview3-native-pal/`，不进仓库）并保留日志。
2. **第三轮新机制是否站得住**：POSIX key 析构里对 `FAULT_WORD` 做 `0→0` CAS 来给"退出标记"定序。请回答：(a) 这个 CAS 与首因发布的 `0→根因` CAS 是否真的处于同一原子修改序，内存序（Release/Acquire）论证是否成立；(b) 该 CAS 能否破坏熔断字语义（例如对已发布的非零字、对观察者可见的副作用）；(c) 每进程 POSIX key 初始化、`pthread_setspecific` 失败即终止进程的处理是否合理（key 数量上限、与 std 自身 TLS/其它 key 的交互、fork 后行为）；(d) 每次退出增加的成本与 glibc 二级 TSD 分配是否会给"N=100 oversubscription"主风险引入显著税；(e) 所有新增 `unsafe` 的 SAFETY 论证是否成立。
3. **残余窗口的描述是否诚实**：修复报告称"退出标记与 glibc 可回收时刻之间"仍有窗口，实测 ≥200 ms，熔断落入该窗口时 `join` 交付真实结果。请核实：这个窗口的界定是否准确；它是否仍满足端口"按熔断时宿主状态决定"的承诺（把"已退出"定义为退出标记发布是否算合理的收窄，还是实质改变了承诺）；复核认为该残余是**可接受并登记**、还是**必须再修**，给理由与依据（含对 Carbon §3.4 语义矩阵的对照）。
4. **测试质量**：新增 5 条隔离用例与暂停钩子是否真的卡在声称的位置；钩子是否只在 `cfg(test)`；既有 26 条是否被弱化（对照 `.tmp/step1-native-pal/*.before.*` 与上一轮复核）；报告里说"RawFault 唤醒用例的订阅者改用 std 句柄确认正常退出"这处改动是否弱化了原断言。
5. **范围与大 A 语义**：是否触及交易、撮合、结算、存档语义？是否有顺手加入的东西？musl 以外目标（aarch64、macOS、Windows、Browser）的描述是否诚实。
6. **平台守卫的 10 秒问题**：上一轮在高负载下该测试耗时约 22 秒（CPU 仅 0.5 秒）而超过 10 秒预算，本轮两次都在预算内通过。判断这是否构成需要登记的不稳定问题，证据是什么；**不要修改该测试**。

## 2. 亲自运行并附原始日志（`.tmp/rereview3-native-pal/`，不用 `/tmp`、`/dev/shm`）

- 开始记录 `uptime` 与 `/proc/pressure/io`；机器不独占，勿占满。
- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，300000ms 共享 deadline）
- `cargo clippy -j 16 -p libos --all-targets`，重点 `src/pal/`
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/rereview3-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥300 轮（`--test-threads=16`）与 ≥60 轮（`--test-threads=64`），统计失败数。

## 3. 报告

写到 `agents/libos-server-decouple-20261122/codex-rereview3-native-pal-20261125.md`。**先写结论**，分"必须修 / 建议修 / 可接受"，每条给文件、行号、失败场景、建议修法；没有发现就写"未发现"。最后给"可否合并"：可以 / 修完必须项后可以 / 不可以，附理由。

## 4. 硬性规则

不静默吞错，不确定处标"未确认"，不编造行号与结果；不用 `nohup`、`setsid`、`&`；任一步 30 分钟无进展停下写清卡点。
