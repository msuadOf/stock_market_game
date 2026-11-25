# LibOS 方向决定：采纳 Carbon 全新设计方案 A（2026-11-23）

> 角色：L0。本文件只记录方向与门禁，不含代码。
> 用户原话（2026-11-23）："都可以，我觉得 Carbon 说的挺好的，可以就照着他的那个做。"

## 1. 决定

采纳 [`agy-carbon-greenfield-20261123.md`](agy-carbon-greenfield-20261123.md) 的**方案 A**：

- **弹性共享内存 Worker 池**：预热基数 = 逻辑核数；阻塞线程超过基数时按需扩池，不封顶；溢出 Worker 空闲超时后缩容。
- **pthread 形态门面**：`libos::thread::{spawn, Builder, JoinHandle}`。上层保持 native 写法。
- **`Arc<Tcb>` 与 `WorkerSlot` 分离**：逻辑线程控制块与物理 Worker 生命周期正交。
- **4 个 Port**：`Futex`、`Clock`、`Thread`、`Fault`，平台分支只出现在 `libos/src/pal/`。
- **`PhaseBarrier` 与 `WaitPolicy` 作为一等公民**：等待策略用纯数据配置表达。
- **同步 `ServiceCore` 下沉进 engine**：tokio/axum 只留在 Native 边缘；浏览器上由 Root Worker 运行同一份 `ServiceCore`。
- **演进路径**按其 §9 的 Step 0–4 执行。

[`plan.md`](plan.md)（旧计划，基于现有 facade_slot 渐进迁移）**被本文件取代**。等 Step 0 结论出来后，再按 Step 1 重写。

## 2. 未关闭的门禁（采纳 ≠ 无条件）

| 门禁 | 内容 | 由谁关闭 |
|---|---|---|
| G1 自写同步原语税 | Carbon 要用自写的 futex `Mutex`/`Condvar`/`mpsc` 替换两端的 std 实现。Native 上必须逐原语 A/B 对比 std，确认税 ≤5%。不达标就改为"std 原语 + 补 Clock Port"。 | Step 0b 数据 |
| G2 Worker 复用的 TLS 污染 | Worker 复用时，std 自身的 thread-local 和 wasm-bindgen 的 thread-local 仍留在 Worker 的 TLS 块里。std 的 thread-local 包括 panic count 和缓存的 `thread::current()`。`libos::tls::LocalKey` 管不到这些，需实测污染范围。 | Step 0a |
| G3 扩池依赖主线程 | Carbon 让主线程的 `WorkerPoolHost` 负责扩池，现网则是 Control Worker 建 Worker。需实测主线程忙时的扩池延迟。 | Step 0a |
| G4 wasm-bindgen 引导栈 | `__wbindgen_start` / `__stack_pointer` 踩踏问题，Carbon 自己标了"未确认"。 | Step 0a |
| G5 Desk 分片退路 | 若 N=100 的唤醒成本就让 WASM 超出预算，Carbon 的退路是把 Desk 分片到约 16 个持久线程上。这会改变用户定的"一股一持久线程"，**必须另行取得用户批准**，不得自动启用。 | 用户 |
| G6 独立复核 | Carbon 的文档未经独立复核，评分是自评，数字没有出处。Step 0 的实测会替代其中关键的数字。 | Step 0 报告 + 用户终审 |

## 3. 工具链锚定

Step 0 必须使用产品现用的链：`nightly-2026-09-05` + `-Zbuild-std`，`wasm-bindgen =0.2.93`（见 `apps/web-wasm/Cargo.toml:25`、`scripts/frontend-build-plan.mjs`）。原因是 Carbon 的证伪条件 2 针对的正是现锁版本；在新版本上跑通，结论不能迁移到现锁版本。

## 3a. 用户批准的调整（2026-11-23，"完全赞同"L0 的六点意见）

1. **N=100 超额订阅是首要性能风险**：0b 要把"纯唤醒成本"单独拆出来测，并与 Native 在同样超额订阅下的成本按比值比较。
2. **同步原语以 std 优先**：wasm 上 std 的 `Mutex`/`Condvar`/`mpsc` 本身可用，只有带超时的调用依赖 `Instant`。默认做法是 std 加 `libos::time` 加补一个带超时的等待；只有 0b 的 A/B 证明自写版在两端都不更差，才替换（这是 G1 的默认倾向）。
3. **"预热但不复用"对照**：每个 Worker 只跑一个逻辑线程，结束后销毁，后台异步补池。这样能从根上消除 TLS 残留，也简化状态机。0a 已追加 R（复用）与 S（不复用）两组对照。
4. **扩池宿主倾向 Control Worker**：不放在主线程。0a 已追加 M（主线程宿主）与 C（Control Worker 宿主）两组对照。
5. **先拿端到端基线**：修烟测夹具，把玩家委托和成交安排进测量窗，与小样并行进行（在另一个 worktree）。
6. **迁移先不拆 crate**：先在现有 crate 结构内替换内部实现，测试通过后再决定是否拆分。

## 4. 记录

- **模型例外**：设计顾问用的是 AGY `gemini-4-carbon-high`，由用户指定。实施仍由 Codex `gpt-6.2-sol` 承担。
- **派发路径**：Step 0 由 L0 直接派 Codex，沿用 AGENTS.md 细则 4 的运营例外，与此前的 worker-count、spawn-trace、Emscripten 小样做法一致。
- **L0 写骨架（用户 2026-11-23 授权，暂时特例，仅限本轮 LibOS 重构，不写入 AGENTS.md）**：L0 可以写骨架代码，包括模块布局、签名、错误枚举、`todo!()` 和先红的测试桩，再交给 Codex 填充实现。真实逻辑不由 L0 写。独立复核照旧进行。
- **Step 0b 数字的口径**：Step 0b 测的是屏障唤醒微基准，**不是**端到端 ≤30% 判据。未独占全机时，结果一律标"非正式"。
