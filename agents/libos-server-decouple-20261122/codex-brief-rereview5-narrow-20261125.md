# Codex 简报：Native PAL 并发退场正确性复核（精简版）（2026-11-25）

全部输出中文，专业名词与代码名保持英文。你是代码复核者，不是实施者：只允许新建最终报告和 `.tmp/rereview5-native-pal/` 下的文件，不改源码、测试、文档。不派生 subagent。每答完一个问题就把结论追加进报告文件。

## 对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`，文件 `packages/libos/src/pal/native.rs`、`ports.rs`、`fatal_tests.rs`、`contract_tests.rs`。这是一个 Linux 线程原语层（Rust）的内部模块，复核它在线程退出与进程终止路径上的并发正确性。可参考 `.tmp/fix5-native-pal/` 下已有日志与 `.tmp/rereview5-native-pal/` 下已有产物，不重复已做的运行。

## 请回答（是 / 否 / 不确定 + 证据）

1. `native.rs` 约 648 行，线程完成通知出现可恢复错误的分支里还有一个 `eprintln!`，它在写入完成槽之前执行。若标准错误输出阻塞，或写入失败导致 `eprintln!` 自身 panic：(a) 该线程的结果槽是否会写不上；(b) `join` 与 detach 随后的行为是否仍正确、是否有等待者被留住；(c) 是否应该改成不触碰任何输出描述符的做法。请在“`/dev/full`”和“读端持有管道锁的管道”两种标准错误下各实测一次并保存日志。
2. 终止路径（`abort_after_fault` 及登记失败分支）现在是否已不再向任何可能阻塞的描述符写入。逐处核对源码并列出行号。
3. 静态 8 字节诊断记录 `FATAL_DIAGNOSTIC`（`native.rs` 约第 27 行）：多线程同时进入该路径时是否只保证第一个完整、是否可能误导读取者；其 `unsafe`（若有）的前提是否成立。
4. `ports.rs` 中 `RawJoin::join` 的注释与实现是否一致；是否把 Native 专有能力写进了跨平台接口承诺。
5. 新增的两条持锁用例是否真的卡在声称的位置；既有断言是否被弱化。
6. 压力批次完整性：修复报告 `agents/libos-server-decouple-20261122/codex-report-fix5-native-pal-20261125.md` 的"验收"一节称 300 轮批次被共享时限截断，缺的轮次后来补跑。判断拼接结果是否可信；不可信就自己完整重跑 300 轮（`--test-threads=16`）与 60 轮（`--test-threads=64`），每一轮保留日志。

## 亲自运行（日志放 `.tmp/rereview5-native-pal/`）

`timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`；`cargo test -j 16 -p libos`（长验收，共享 300000ms 时限）；`cargo clippy -j 16 -p libos --all-targets`（关注 `src/pal/`）；`node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`（不要修改该测试）；WASM 编译：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/rereview5-wasm-target cargo check -p libos --target wasm32-unknown-unknown`。开始前记录 `uptime` 与 `/proc/pressure/io`，机器不独占，勿占满。

## 报告

写到 `agents/libos-server-decouple-20261122/codex-rereview5-native-pal-20261125.md`：先结论，分"必须修 / 建议修 / 可接受"，每条给文件、行号、场景、建议；最后给"可否合并"。不确定处标"未确认"，不编造行号与结果。不用 `nohup`、`setsid`、`&`；任一步 30 分钟无进展停下写清卡点。
