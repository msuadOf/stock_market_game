# Codex 简报：独立复核 Step 1 骨架与 Native PAL（2026-11-24）

全部输出中文，专业名词与代码名保持英文。**你是复核者，不是实施者**：不得修改任何源码、测试、Cargo 文件或文档；只允许新建下面指定的那一份复核报告。不派生 subagent。git 写操作由 Claude 做。worktree 内 AGENTS.md 的模型条款若与本简报不一致，以本简报为准。

## 0. 复核对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`（分支 `feat/libos-step1-skeleton-20261123`，相对 `c29ec088` 的未提交改动）。

先读背景：
- 方向与门禁：`/data1/baiyifan/workplace/stock_market_game/agents/libos-server-decouple-20261122/direction-carbon-greenfield-20261123.md`
- 设计出处：同目录 `agy-carbon-greenfield-20261123.md` 的 §1.2、§3.4
- 实施者报告：`agents/libos-server-decouple-20261122/codex-report-step1-native-pal-20261123.md`
- 实施前备份：`.tmp/step1-native-pal/*.before.*`

改动分三部分，**写作者不同，请分开评价**：
1. 骨架（L0 即 Claude 写的）：`packages/libos/src/pal/{mod,ports,native,wasm_pool,contract_tests}.rs` 的初版，对应 `.tmp/step1-native-pal/*.before.rs`。
2. Native 填充（Codex 实施者写的）：`native.rs` 的实现，以及对 `ports.rs`、`contract_tests.rs` 的修改（实施者宣称只加强、不弱化）。
3. 周边：`packages/libos/src/lib.rs` 新增 `mod pal;`，`Cargo.toml` / `Cargo.lock` / `consumer-probe/Cargo.lock` 的 `libc` 依赖。

**已知的无关噪声，不要把它当作本批改动来审**：`packages/libos/src/clock.rs`、`packages/libos/tests/generic_library_quality.rs`、`packages/libos/tests/terminology_guard.rs` 三个文件只有 `cargo fmt` 造成的空白和换行变化，是 Claude 误跑格式化所致，提交时会排除。请你只确认它们确实没有逻辑变化（给出 `git diff -w` 的结果）。

## 1. 必答问题（逐条给出"是 / 否 / 不确定"加证据）

按项目的独立复核门禁改写：

1. **大 A 语义**：这批改动是否触及交易、撮合、结算、存档语义？预期为否，请核实并说明（PAL 是平台层）。
2. **必要性与最小范围**：每处改动是否为需求所必需？有没有顺手加入的东西？`libc` 依赖是否必需，有没有已有替代（例如 std 已有能力）？
3. **遗漏的边界测试、跨层语义漂移、不必要复杂度**：
   - 契约测试有没有对不变量的覆盖缺口？
   - 实施者新加的断言和独立进程隔离是否合理，有没有让测试变得易碎或掩盖问题？
   - `contract_tests.rs` 的修改是否真的只加强、没有弱化？请逐处对照 `.before.rs`。

## 2. 针对性检查（Native 实现的正确性，请读代码并尽量写测试式反例）

只读，反例用文字描述或写在报告里的代码块，不得落盘成测试文件。

- **Futex**：
  - `EINTR` 重试时剩余时间的计算有没有累计误差、下溢或死循环风险？
  - `FUTEX_WAIT_PRIVATE` 的超时语义是相对的，是否用对？
  - `Some(Duration::ZERO)` 的短路路径与内核路径对 `ValueMismatch` / `TimedOut` 的先后判定是否一致？
  - 超大 `Duration` 转 `timespec` 有没有溢出？
  - 非预期的 errno 是否一律显式失败，没有静默吞掉？
  - `wake_*` 返回值是否正确（`i32` 到 `u32` 的转换，负值）？
- **Fault**：
  - "首个故障胜出 + cascade 计数"在并发下有没有竞态？
  - 实施者承认"首个故障发布前，并发 `poll` 可能返回 `None`"。评估这对契约"熔断字非零时 `poll` 必有记录"意味着什么：它破坏了契约，还是仅属于可接受的窗口？给出你的判断和建议修法。
  - 内存序（Acquire/Release/SeqCst）是否足以保证"看到熔断字非零则能读到记录"？
  - 报告提到"自定义 panic payload 析构再次 panic 时保留第二个 payload"，评估这个处理是否合理。
- **Thread**：
  - `thread_id` 单调且不复用，是否正确？
  - `catch_unwind` 外层是否漏掉了 panic 以外的异常路径？
  - `SelfJoin` 是怎么识别的，有没有误报或漏报？
  - `JoinHandle` 被 drop 即 detach 时有没有资源泄漏？
  - 栈大小为 `Some(0)` 以外的非法值（过小、超大）有没有结构化错误，还是直接落到 `HostRefused` 或 panic？
- **与 Carbon §3.4 语义矩阵的符合度**：列出 `join` 先于完成、完成先于 `join`、detach、panic、自 join 五行，各自 Native 实现是否对得上。
- **骨架本身的设计问题**（针对 L0 写的部分）：
  - 端口接口是否已经会让"上层代码不用改"这条硬约束难以成立？
  - 现有上层用的是 `std::thread::Builder` 形态：`spawn` 返回 `io::Result<JoinHandle>`，`join` 返回 `Result`。端口的 `RawJoin::join(self)` 返回 `Result<(), RawJoinFailure>` 与它能否对接？
  - 输出值 `T` 谁来搬运？这个问题有没有留坑？

## 3. 需要你亲自运行并附原始日志

日志放 worktree 的 `.tmp/review-native-pal/`，不用 `/tmp`、`/dev/shm`：
- `timeout 120 cargo test -p libos --lib pal::`
- `cargo test -p libos`（全量）
- `cargo clippy -p libos --all-targets`，重点看 `src/pal/` 下的警告
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`
- WASM 编译：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/review-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- 为发现竞态，对 PAL 用例循环运行至少 200 次，例如 `for i in $(seq 200); do cargo test -p libos --lib pal:: -- --test-threads=16 ...; done`，统计失败次数。若出现失败，保留日志并给出复现办法。

## 4. 报告

写到 `agents/libos-server-decouple-20261122/codex-review-native-pal-20261124.md`（本 worktree 内）。

**先写结论**，分三档列出发现：
- 必须修：会导致契约被破坏或语义错误的。
- 建议修：不阻塞，但应该处理的。
- 可接受：已知局限，说明为什么可接受。

每条给出文件、行号、失败场景、建议修法。**没有发现就明确写"未发现"**，不要为了显得有产出而凑数。最后给出"可否合并"的判断：可以 / 修完必须项后可以 / 不可以，并说明理由。

## 5. 硬性规则

- 不静默吞错，不确定的地方标"未确认"，不编造行号或测试结果。
- 不用 `nohup`、`setsid`、`&`。
- 任一步 30 分钟无进展就停下，写清卡点并结束回合。
