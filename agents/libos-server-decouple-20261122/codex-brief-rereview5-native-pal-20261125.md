# Codex 简报：Native PAL 第五次独立复核（2026-11-25）

全部输出中文，专业名词与代码名保持英文。**你是复核者，不是实施者**：只允许新建本简报指定的报告和 `.tmp/rereview5-native-pal/` 下的文件；不得修改源码、测试、Cargo 文件、文档。不派生 subagent。git 写操作由 Claude 做。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。**本任务不是只读沙箱**，必须真的写出报告；写入失败立即停下写明。**尽早落盘**：每答完一个问题就把结论追加进报告。若被平台提示中断，已落盘内容即为进度，接手者会据此续做。

## 0. 对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读：
- 第四次复核 `agents/libos-server-decouple-20261122/codex-rereview4-native-pal-20261125.md`（1 项必须修、2 项建议修；其"可接受"一栏已确认的结论本轮**不重复复核**，除非第五轮改动触及它们）
- 第五轮修复简报 `codex-brief-fix5-native-pal-20261125.md` 与报告 `codex-report-fix5-native-pal-20261125.md`
- `.tmp/fix5-native-pal/` 下 diff 与日志；可复用 `.tmp/rereview4-native-pal/` 下夹具（`probe.rs`、`interpose.c` 等）

范围：`packages/libos/src/pal/{mod,ports,native,wasm_pool,contract_tests,fatal_tests}.rs`。第五轮改动 = 致命路径不再向继承 fd 写诊断，改为发布预分配故障状态、唤醒、`abort()`；新增 8 字节静态 `FATAL_DIAGNOSTIC`；注释澄清；新增 2 条读端持锁用例。

## 1. 必答问题（"是 / 否 / 不确定"加证据）

1. **必须修是否真修好**：自己写独立夹具复现"读端持有 pipe mutex"（复用第四次复核的做法）：双通知失败与登记失败两条致命路径，在 stderr 为（a）读端持锁的管道、（b）满阻塞管道、（c）`/dev/full`、（d）关闭的 fd 2、（e）普通管道下，是否都在 3 秒内 `SIGABRT`，已入队的 `futex_waitv` 等待者是否都被唤醒；对"初次熔断唤醒失败只重试一次、持续失败则直接 abort、无法保证等待者获得调度"的处理，评估是否合理、是否已如实登记。
2. **致命路径是否真的不再依赖任何可阻塞 fd**：核对 `native.rs` 全部致命/半致命路径（含 `abort_after_fault`、登记失败、完成通知失败），确认没有残留 `eprintln!`/`println!`/`write` 到可能阻塞的描述符。特别检查约第 648 行：完成通知**单次**失败（可恢复）路径里仍有 `eprintln!("线程 … FUTEX_WAKE_PRIVATE 完成通知失败：…")`，它发生在熔断已发布之后、完成结果写入之前。判断：(a) 它是否也可能因 stderr 阻塞而拖住该线程、使其结果槽迟迟不写、进而影响 joiner 与后续 detach；(b) stderr 写失败导致 `eprintln!` panic 时，是否会跳过后面的完成槽写入、造成结果缺失或 joiner 语义错误；(c) 是否需要同样改为不写 fd 的做法。用夹具实测（含 `/dev/full` 与读端持锁）并保留日志。
3. **`FATAL_DIAGNOSTIC` 设计**：8 字节位域编码、Release CAS 首个发布者占用、`cfg(test)` 观察点；多线程同时致命时是否只保证首个完整、是否会因覆盖或撕裂误导观察者；位域是否足以支撑"宿主调试器/core dump 查阅"这一目标（还是只是为了测试断言）；是否为必要复杂度，是否有更小的做法；新增 `unsafe` 的 SAFETY 论证。
4. **契约措辞与文档**：`ports.rs` `RawJoin::join` 注释与实现是否一致（先熔断后比较标记；健康路径不返回 `WorldAborted`、仍等物理回收）；完成槽持锁暂停无墙钟上界的登记是否准确；有无把 Native 专有能力写进端口承诺。
5. **测试质量**：新增两条读端持锁用例是否真的卡在"持有 pipe mutex"位置（而非 sleep 碰运气）；原八例与既有断言是否被弱化（对照第四轮基线）；"测试子进程在取样后关闭 core dump"是否影响有效性；钩子是否只在 `cfg(test)`。
6. **范围与大 A 语义**：是否触及交易、撮合、结算、存档语义；有无顺手加入的东西。
7. **压力批次的完整性**：修复报告称首批 300 轮压力触发 300 秒共享 deadline，前 232 轮有通过日志，第 233、234 轮留空文件后单独重跑，其余补跑。判断这样"拼接"得到的 300/300 是否可信、有无遗漏或被计数的空轮次；若不可信，请你自己重跑一组完整 300 轮并保留逐轮日志。

## 2. 亲自运行并附原始日志（`.tmp/rereview5-native-pal/`，不用 `/tmp`、`/dev/shm`）

- 开始记录 `uptime` 与 `/proc/pressure/io`；机器不独占，勿占满。
- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，300000ms 共享 deadline）
- `cargo clippy -j 16 -p libos --all-targets`，重点 `src/pal/`
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`（**不要修改该测试**；它的超时缺陷已登记，本轮只记录你的观测）
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/rereview5-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥300 轮（16 线程）与 ≥60 轮（64 线程），**任何失败/超时保留逐轮日志**，每一轮必须有可核对的通过记录。

## 3. 报告

写到 `agents/libos-server-decouple-20261122/codex-rereview5-native-pal-20261125.md`。**先写结论**，分"必须修 / 建议修 / 可接受"，每条给文件、行号、失败场景、建议修法；没有发现就写"未发现"。最后给"可否合并"：可以 / 修完必须项后可以 / 不可以，附理由。

## 4. 硬性规则

不静默吞错，不确定处标"未确认"，不编造行号与结果；不用 `nohup`、`setsid`、`&`；任一步 30 分钟无进展停下写清卡点。
