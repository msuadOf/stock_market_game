# Codex 简报：修复 Native PAL 复核的 5 项必须修并补强测试（2026-11-24）

全部输出中文，专业名词与代码名保持英文。你是实施者，git 写操作由 Claude 做，不派生 subagent。与 worktree 内 AGENTS.md 模型条款冲突时以本简报为准。

## 0. 背景

worktree：`/data1/baiyifan/workplace/stock_market_game/.worktree/libos-step1-skeleton-20261123`。先读独立复核报告 `agents/libos-server-decouple-20261122/codex-review-native-pal-20261124.md`（下称"复核"），以及你上一轮的报告 `codex-report-step1-native-pal-20261123.md`。证据在 `.tmp/review-native-pal/`。

L0 授权你在必要时修改 `ports.rs` 的签名和契约注释（那是 L0 写的骨架，复核第 1 项指出其承诺过头）。**每处接口改动必须在报告中单列：改了什么、为什么、对上层门面的影响。** 不得顺手改无关代码；`clock.rs`、`generic_library_quality.rs`、`terminology_guard.rs` 的格式化噪声不要动，也不要再跑 `cargo fmt -p libos` 去扩大它（只对你改动的文件用 `rustfmt --edition 2024 <文件>`）。

## 1. 必须修（TDD：每项先写失败测试并保存红灯日志，再实现，再保存绿灯日志）

1. **熔断中断长期等待（复核必须修 1）**。`sleep` 与 `join` 必须能被熔断字打断。方向：
   - `RawClock::sleep` 改为在熔断字上做带超时的 `wait32`（超时即休眠结束），被熔断唤醒时返回结构化 `WorldAborted(FaultRecord)`；需要为 `sleep` 的返回类型增加该变体（例如 `SleepFailure`，含 `Forbidden(WaitForbidden)` 与 `WorldAborted(FaultRecord)`）。
   - `RawJoin::join` 不能再直接阻塞在 OS join。方向：线程终态用一个完成字（`AtomicU32` 状态）表达，线程入口收尾（含 TLS 析构之前或之后——保持"join 成功则 TLS 析构已完成"这条不变量，请你论证并写入注释）后置位并 `wake_all`；`join` 在完成字与熔断字上等待；若熔断先到且线程未完成，返回 `RawJoinFailure::WorldAborted(FaultRecord)`（新增变体），**未完成线程的回收责任保留**（句柄的 `Drop` 继续 detach，或把 OS handle 交给后台回收，二选一并写明）。成功 join 仍要保证 OS 线程已退出或 TLS 析构已完成（沿用 std `join` 取回 payload 的做法）。
   - 两个有界反例测试（独立进程，因为熔断是进程级锁存）：一个受管线程等待未释放的 gate，另一个线程 `join` 它，同时第三线程 `sleep(60s)`；主线程确认两方已进入等待后 `report` 故障；断言 `sleep` 与 `join` 在 ≤1s 内返回 `WorldAborted`，gate 之后再放行不会 panic。
2. **并发 `report` 的发布窗口（复核必须修 2）**。后到的 `report` 返回时，熔断必须已对所有观察者可见。方向：用 CAS 发布一个指向完整、不可变、生命周期稳定记录的索引（例如固定容量的静态记录槽数组加原子索引，容量耗尽时只累加 cascade 不再写新槽），让后到者在看到"首个已选中但未发布"时**协助置位熔断字并 `wake_all`**；热路径保持无分配、无阻塞。写一个受控暂停点的测试复现旧时序（可用 `#[cfg(test)]` 的钩子，不得进入非测试构建）：A 赢得 CAS 后暂停，B `report` 后立即 `poll`/`spawn` 必须看到熔断。保留并跑通原有首故障与 cascade 用例；补并发 N 个 `report` 后根因唯一、cascade=N-1 的用例。
3. **契约测试的目标范围（复核必须修 3）**。在 `mod.rs` 把 `contract_tests` 限定为已实现的后端（`cfg(all(test, target_os = "linux"))`），其他目标不编译会走 `todo!()` 的用例；在注释写明"其他目标待补后端"。同时登记到 `docs/` 之外的 `agents/` 报告里，勿改 `docs/`。
4. **栈大小边界（复核必须修 4）**。`stack_size: Some(n)` 在交给 std 前校验：`Some(0)`、按页上取整会溢出（`n.checked_add(page_size - 1)` 为 `None`）的值返回 `InvalidStackSize`；`Some(1)` 按 Builder 最小值语义接受。其余因 OS 资源限制失败仍为 `HostRefused`。测试零、1、`usize::MAX`、`usize::MAX - page_size + 2` 等边界，保证无 panic。
5. **futex ABI 范围（复核必须修 5）**。把 Linux futex 后端收窄到已验证的目标：`target_os = "linux"` 且 `target_pointer_width = "64"`（x86_64 与 aarch64 至少 x86_64 实测；aarch64 若无法实跑，在注释与报告里标"未实跑"）。其他 Linux 目标编译期 `compile_error!` 或明确走"未实现"并从契约测试中排除，**不得静默走错误 ABI**。写明依据（`timespec` 布局、`SYS_futex` 语义）。

## 2. 建议修（本轮一并做，能做的都做，做不到的在报告中说明）

- 让 `futex_wake_one_releases_a_waiter` 与 Fault 唤醒用例断言**实际唤醒数**（给等待者一个"已进入等待"的登记点，用有界轮询确认后再 wake，断言返回值 ≥1 且等待者在远小于 GUARD 的时间内退出）。
- 阻塞进展用例补"所有阻塞线程都已进入等待"的同步点，失败时能清理。
- `run_in_fresh_fault_process` 校验子用例**恰好执行一条**（例如要求子进程输出含 `1 passed` 或写一个完成回执文件到 `.tmp/`，不得用 `/tmp`）。
- SelfJoin 从 `thread_runs_entry_and_joins` 拆成独立用例。
- 收窄 `fault_word()` 的写权限：改为暴露 `wait_while_healthy(...)`/只读观测接口而非 `&AtomicU32` 的原始引用；若这会让 futex 的 `wait32` 无法接受它，请给出替代设计并写明。若改动面过大，在报告里列为"遗留"。
- `ports.rs` 头注释区分"可恢复结构化错误 / 平台不变量失败（panic）/ 进程级异常"三类，与 futex 的"未预期 errno 显式 panic"一致。
- **不做**：复核建议项 3（上层兼容契约、输出值 `T` 的搬运、故障作用域）属于接线前的设计工作，本轮不做，只在报告末尾列出你认为接线前必须回答的问题清单。

## 3. 验收（沿用上一轮命令，日志放 `.tmp/fix-native-pal/`，不用 `/tmp`、`/dev/shm`）

- `timeout 120 cargo test -p libos --lib pal::`
- `cargo test -p libos`（全量，Cargo 使用 `-j 16`）
- `cargo clippy -p libos --all-targets`，`src/pal/` 下零告警
- `node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/libos-platform-boundary.test.mjs`
- WASM 编译：`cd apps/web-wasm && RUSTUP_TOOLCHAIN=nightly-2026-09-05 CARGO_TARGET_DIR=../../.tmp/fix-wasm-target cargo check -p libos --target wasm32-unknown-unknown`
- PAL 用例循环 200 轮（`--test-threads=16`），统计失败数，保留日志。
- 每个新增用例 ≤10s，且普通命令整体 ≤10s 的规则适用于单条 PAL 命令。

## 4. 报告

写到 `agents/libos-server-decouple-20261122/codex-report-fix-native-pal-20261124.md`。先写结论（逐项"已修 / 部分 / 未修"及红绿日志链接），再写接口改动清单、遗留问题与接线前问题清单、完整 diff 路径。**不要自己宣称"复核通过"**，复核由独立 agent 另做。

## 5. 硬性规则

不静默吞错；不弱化既有断言；不用 `nohup`、`setsid`、`&`；产物放 worktree 的 `.tmp/`；任一步 30 分钟无进展停下写清卡点。同一处连续失败两次即停并写报告。
