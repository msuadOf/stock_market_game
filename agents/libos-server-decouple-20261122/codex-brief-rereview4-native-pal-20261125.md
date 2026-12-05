# Codex 简报：Native PAL 第四次独立复核（2026-11-25）

全部输出中文，专业名词与代码名保持英文。**你是复核者，不是实施者**：只允许新建本简报指定的报告和 `.tmp/rereview4-native-pal/` 下的文件；不得修改源码、测试、Cargo 文件、文档。不派生 subagent。git 写操作由 Claude 做。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。**本任务不是只读沙箱**，必须真的写出报告；写入失败立即停下写明。**尽早落盘**：每答完一个问题就把结论追加进报告。

## 0. 对象

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读：
- 第三次复核 `agents/libos-server-decouple-20261122/codex-rereview3-native-pal-20261125.md`（2 项必须修、3 项建议修）
- 第四轮修复简报 `codex-brief-fix4-native-pal-20261125.md` 与报告 `codex-report-fix4-native-pal-20261125.md`
- `.tmp/fix4-native-pal/` 下的 diff 与日志（以 worktree 当前文件为准）；复核可复用 `.tmp/rereview3-native-pal/` 下的夹具（`probe.rs`、`interpose-registration.c` 等）

范围：`packages/libos/src/pal/{mod,ports,native,wasm_pool,contract_tests,fatal_tests}.rs`。

用户已批准的唯一契约变化：`RawJoin::join` 的"已退出"收窄为"目标的退出标记已发布（逻辑完成）"，需写清与物理回收的区别，Carbon §3.4 不改。除此之外的端口承诺不得变化。

## 1. 必答问题（"是 / 否 / 不确定"加证据）

1. **两项必须修是否真修好**：自己写独立夹具复现并保留日志。(a) 熔断落在退出标记之后、物理退出之前，分别在"目标仍在较晚 key 析构中恢复 joiner""目标物理退出后恢复 joiner"两种时机，结果是否一致且为真实结果；熔断先于标记的对照；后到本地 `Panicked` 优先。标记与首因 CAS 之间、完成槽锁内的竞态是否真被消除（含 joiner 在锁外/锁内的任一交错）。(b) 双通知失败与 key 登记失败：stderr 为正常管道、`/dev/full`、已关闭、满阻塞管道时，进程是否在 3 秒内以 `SIGABRT` 退场，已入队等待者是否不被留挂，登记失败时 `Arc` 是否被正确释放且用户入口未运行。
2. **新增机制的必要性与风险**：第四轮把"诊断写入"做成非 panic 助手，用 `send(MSG_DONTWAIT|MSG_NOSIGNAL)`、`vmsplice(SPLICE_F_NONBLOCK)` 并复制 fd。判断这套复杂度是否必要（更小的做法，例如直接 `libc::write` 到 fd 2 且用非阻塞探测、或干脆不写诊断而改用已有结构化故障字记录原因，是否足够并满足"退场不依赖 stderr"）；是否引入新的 `unsafe` 前提、对 fd 状态/信号的副作用（复制 fd、非阻塞写对共享 fd 的影响）、对 glibc 之外或旧内核（`vmsplice` 可用性）的假设；每个新增 `unsafe` 的 SAFETY 论证是否成立。
3. **完成槽锁**：目标在 per-thread 完成槽锁内做 `0→0` CAS，是否在热路径引入锁竞争、是否可能与 joiner/detach 死锁，持锁线程被宿主暂停时 joiner 是否无界等待（报告称"没有固定墙钟上界"），这是否可接受并是否已如实登记；是否有无锁替代（例如把标记判定存进原子状态字）。
4. **契约措辞是否诚实**：`ports.rs` 对"已退出/逻辑完成/物理回收"的新注释是否准确、是否与实现一致、有没有把 Native 专有能力写进端口承诺；Carbon §3.4 未改是否仍自洽。
5. **测试质量**：新增用例（顺序用例、`fatal_tests.rs` 的 8 个隔离用例等）是否真的卡在声称的位置、有无靠 sleep 碰运气、钩子是否只在 `cfg(test)`；既有 31 条与上轮断言是否被弱化（对照 `.tmp/step1-native-pal/*.before.*`、上轮报告）；"测试子进程在采样之后关闭 core dump"的做法是否影响测试有效性。
6. **范围与大 A 语义**：是否触及交易、撮合、结算、存档语义；有无顺手加入的东西；musl、aarch64、Browser 的描述是否诚实。
7. **平台守卫 10 秒问题**：第四轮报告里该守卫在高负载（load 100+）下两次超时。结合你亲自测量，判断它是否应被登记为独立缺陷（**不要修改该测试**）；给出证据（耗时分布、CPU 占用、PSI）。

## 2. 亲自运行并附原始日志（`.tmp/rereview4-native-pal/`，不用 `/tmp`、`/dev/shm`）

- 开始记录 `uptime` 与 `/proc/pressure/io`；机器不独占，勿占满。
- `timeout 120 cargo test -j 16 -p libos --lib pal:: -- --test-threads=16`
- `cargo test -j 16 -p libos`（长验收，300000ms 共享 deadline）
- `cargo clippy -j 16 -p libos --all-targets`，重点 `src/pal/`
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`
- WASM：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/rereview4-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 ≥300 轮（16 线程）与 ≥60 轮（64 线程），**任何失败/超时保留逐轮日志**。

## 3. 报告

写到 `agents/libos-server-decouple-20261122/codex-rereview4-native-pal-20261125.md`。**先写结论**，分"必须修 / 建议修 / 可接受"，每条给文件、行号、失败场景、建议修法；没有发现就写"未发现"。最后给"可否合并"：可以 / 修完必须项后可以 / 不可以，附理由。

## 4. 硬性规则

不静默吞错，不确定处标"未确认"，不编造行号与结果；不用 `nohup`、`setsid`、`&`；任一步 30 分钟无进展停下写清卡点。
