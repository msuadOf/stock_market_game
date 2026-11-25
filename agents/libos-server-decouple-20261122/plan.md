# apps/server 平台差异收进 LibOS · 书面计划（L1，2026-11-22）

> **【已被取代，2026-11-23】** 用户已采纳 Carbon 全新设计方案 A，见
> [`direction-carbon-greenfield-20261123.md`](direction-carbon-greenfield-20261123.md)。
> 本计划保留作历史记录，不再执行；Step 0 结论出来后按新方向重写。

> 角色：L1 主控。本文件只含计划，**不含任何业务/测试代码**；实施由 L3/L4 按 TDD 完成。
> 状态：**待 L0 批准**。独立复核门禁：本计划本身未经独立复核（见 §7）。
> 依据：`AGENTS.md`、`ROLE.md`、`docs/principles.md`、`docs/architecture.md`、
> `agents/libos-generic-refactor-20261118/direction-20261118.md`、
> `agents/shared-market-runner/migration.md`、
> `agents/libos-generic-refactor-20261118/wasm-shared-memory-correction-20261121.md`、
> `agents/libos-generic-refactor-20261118/ws5-end-to-end-criteria.md`。

## 0. 目标与非目标

**目标**：`apps/server`（Native 后端）与 `apps/web-wasm`（WASM 后端）的平台差异全部收进
`packages/libos`，经统一 LibOS API 暴露。验收双条件（沿用方向书）：

1. **语义一致**：同一份合同测试在 Native 与 WASM 两端通过（时序、完成边界、错误类）。
2. **性能相近**：端到端差距 ≤30%（`libos-end-to-end-budget-v1`），LibOS 封装税 ≤5%
   （`libos-boundary-cost.mjs`，31 对 AB/BA 中位数，预算先于采样）。

**非目标**：不改交易/结算/存档/受理语义（大 A 语义零漂移）；不重写 engine 业务；
不为通用化引入第二套实现；不设绝对延迟 SLO；不引入 v1/v2 兼容层（用户裁定一切可破坏性修改）。

**本计划与 `shared-market-runner/migration.md` 的关系**：蓝图要求 engine 内宿主无关 runner
（`packages/engine/src/session/runner/`，现状仅见 `manual.rs`/`pacing.rs`/`tests.rs`，
未迁移完）。**本批不迁移 runner 业务逻辑**，只提供它所需的 LibOS 端口，并让 server 改走这些端口。
runner 迁移（蓝图的"整批改完"）另批，且以本计划的端口为前置。

## 1. 范围界定：78 处 `tokio::` 分类

### 1.1 事实核实（命令：`grep -rn "tokio::" apps/server/src | awk -F: '{print $1}' | sort | uniq -c`）

| 文件 | 处数 | 备注 |
|---|---:|---|
| `routes.rs` | 30 | 其中约 8 处在生产代码（`2025-2062` 心跳 `tokio::time::Instant`；`2503-2601` WS 传输），其余 `2077-2132` 为 `start_paused` 测试 |
| `actor/correction_recovery_tests.rs` | 11 | 全为 `#[tokio::test]` + 1 处 `tokio::join!`(`:777`) |
| `actor/fatal_tests.rs` | 11 | `#[tokio::test]` + `tokio::time::timeout`(`:296`) |
| `bin/ws-parity-probe.rs` | 6 | 探针二进制（tokio_tungstenite / stdin） |
| `routes/company_write_tests.rs` | 5 | `#[tokio::test]` |
| `routes/auth_tests.rs` | 4 | `#[tokio::test]` |
| `web_ui.rs` | 3 | `tokio::fs`（`:73,85,179`） |
| `actor.rs` | 3 | `:597` 仅文档注释；`:3117,3142` 测试 |
| `identity_routes.rs` | 2 | `tokio::task::spawn_blocking`（`:74,95`，argon2 注册/登录） |
| `main.rs` | 2 | `#[tokio::main]`(`:6)`、`tokio::net::TcpListener::bind`(`:65`) |
| `actor/authority_trace_tests.rs` | 1 | `#[tokio::test]` |
| 合计 | 78 | 与 L0 数字一致 |

**关键发现（重要，纠正"78 处都要改"的直觉）**：`actor.rs` 生产代码**已经**没有裸 `tokio::`，
全部经 `libos::native_async`（`now`/`wait`/`spawn`/`timeout`）与其重导出的
`mpsc`/`oneshot`/`broadcast`（`actor.rs:29-30`）。但**类型仍是 tokio 类型**：
`SessionCommand` 带 ~25 个 `oneshot::Sender<…>`（`actor.rs:166-284`），`cmd_tx: mpsc::UnboundedSender`
（`:548`），`event_tx: broadcast::Sender<EngineUpdate>`（`:552`），`native_async::spawn`（`:1601`），
`native_async::timeout`（`:2661`），`native_async::wait`（`:1747`）。即 server 对 tokio 的耦合有**两层**：
(a) 显式 `tokio::` 路径 78 处（本表）；(b) 经 `native_async` 重导出的隐式耦合（grep 不到，
`native_async::` 在 actor 系列约 50+ 处）。**本计划对 (a)(b) 一并治理**，否则 server 仍无法脱离 tokio 类型。

### 1.2 分类与去留

| 类别 | 处数（约） | 位置 | 处置 | 理由 |
|---|---:|---|---|---|
| A 邮箱 / 回复 / 广播（mpsc、oneshot、broadcast） | 隐式（actor 全部） | `actor.rs`、`authority_product.rs` | **必须进 LibOS 通用端口**（`libos::mailbox`、`libos::reply`、`libos::fanout`） | WASM 无 tokio；actor 的推进语义依赖其完成边界 |
| B 单调时间 / 定时 / 超时（`now`/`sleep_until`/`timeout`/`interval`/`Instant`） | actor 隐式 ~25 + routes 约 6 | `actor.rs`、`routes.rs:2025-2062,2589-2601` | **必须进 LibOS**（`libos::time`） | 与 `clock::Instant`、`wait` 同一时间线 |
| C spawn（任务） | 1（`actor.rs:1601`）+ 测试 | `actor.rs` | **必须进 LibOS**（`libos::task::spawn`） | Native=Tokio 任务；WASM=`thread_facade` 长驻 worker |
| D 阻塞 lane（`spawn_blocking`） | 2（`identity_routes.rs:74,95`）+ `spawn_io_lane` | `identity_routes.rs`、`native_async` | **进 LibOS**（`libos::task::blocking`，argon2 计算与同步 SQLite 均走它） | 平台差异：Native=线程池；WASM=专用 worker |
| E 异步文件 IO（`tokio::fs`） | 3 | `web_ui.rs` | **留 server**（Native 传输边界，`web-ui` feature） | 仅服务静态页；WASM 前端由浏览器自己加载，无此路径 |
| F HTTP/WS 传输（axum、`TcpListener`、`tokio::select!` 驱动 socket、tungstenite） | `main.rs:65`、`routes.rs:2503-2601`、`ws-parity-probe` | server | **留 server**，但**业务规则**（心跳判定 `outstanding/ping`、`ClientFrameBuffer`、观察者缺口）不得留在 socket 任务；心跳时间改用 `libos::time` 类型 | axum/WS 是 Native 部署形态，不是平台差异；"传输只搬运输入输出"（migration.md） |
| G 测试专用（`#[tokio::test]`、`start_paused`、`tokio::join!`、`time::advance`） | 约 40 | 各 `*_tests.rs` | **改为 LibOS 合同夹具**：虚拟时钟 + 手动驱动；确需真 executor 的 Native 专属传输测试留 `tokio::test` 并登记 | 铁律 TDD；`start_paused` 的语义（冻结时钟）须由 LibOS `time::TestClock` 同口径提供 |
| H 运行时入口（`#[tokio::main]`） | 2 | `main.rs`、`ws-parity-probe` | **留 server**（部署装配） | 入口只装配，不探测平台 |

**留在 server 的 Native 传输边界**：axum Router、`TcpListener`、WS 帧收发、`tokio::fs` 静态文件、
CORS（`tower-http`）、argon2 的 HTTP 路由壳。理由：WASM 后端不存在 HTTP 端口，其"传输"是
`wasm_bindgen` 导出 + Worker postMessage（已在 `apps/web-wasm` 与 `libos/browser/`）；
两者**传输不可统一**，可统一的是其下的**调度、邮箱、时间、阻塞、故障语义**。

### 1.3 开放问题（须用户裁定，本批**不做**）

**Q-SRV-WASM**：`apps/server` 本身是否要编译到 `wasm32`？
- 本计划**默认否**：目标是"推进/邮箱/时间/故障语义"两端同一合同，server 的 axum 壳不入 WASM。
- 若用户要求"同一个 server 二进制源码两端都编"，则 axum/tokio 依赖需整体隔离（`web_ui`、`routes`
  全拆），工作量与 §3 的 WS 不在同一量级，须另立计划。**在裁定前，WS-S1..S5 的验收一律以
  "actor/mailbox 核心 + 共享合同夹具"口径，不以"server 全体可编 wasm"口径**。

## 2. LibOS 目标 API 草案

> 命名遵守 AGENTS：中文说明、英文代码名；**不出现"交易/tick/会话"等业务词**（`libos/tests/terminology_guard.rs`
> 与 `generic_library_quality.rs` 会拦截）。下列为接口草案，L3 落地前先写红测试再定签名。

### 2.1 设计取向（推荐）与备选

**推荐：同步端口为公共面，Async 适配仅 Native 扩展。**
actor 本体是单所有者循环：`wait(plan)` → 处理 → `wait`。这天然是**阻塞式收件**，
与已有的 `wait::recv_deadline` / `worker_recv` 同构；WASM 侧长驻 worker（正确口径：共享内存 futex，
非"Worker 重"，见 `wasm-shared-memory-correction-20261121.md` §2）直接用同步形态，
无需在 WASM 里再造 async 执行器。Native 上 axum handler 需要 `await` 回复，
由 Native 专属适配层（`libos::native_async`，保留）把同一 Reply 转成 Future。
- 优点：WASM 零 executor；热路径无动态分发；与 `wake_epoch` 的"写入后更新世代、睡前复查"一致。
- 备选 B：两端统一 Future API，WASM 自带轻量 executor（`Atomics.waitAsync` + 手写 waker）。
  代价：WASM 新增 executor 与协程栈，热路径多一层，封装税风险高。**不推荐**，列入决策 D1。

### 2.2 模块与签名草案

| 模块（新） | 接口 | 语义与时序契约 | 错误类 |
|---|---|---|---|
| `libos::time` | `now() -> clock::Instant`；`Deadline`；`TestClock`（`advance`/冻结，仅 `verification-harness`/`cfg(test)`） | 与 `clock::Instant`、`wait` **同一单调时间线**（`native_async.rs` 注释已要求）；可冻结（取代 `start_paused`） | `ClockRegressed{previous,observed}`（沿用 `WaitFailure`） |
| `libos::mailbox` | `Mailbox<C>::{send, try_send, close}` 与 `Inbox<C>::wait(plan: WaitPlan) -> Wake<C>` | 沿用 `WaitPlan::{Idle,At,Yield}`/`Wake`；**邮件优先于 Deadline**（`native_async.rs` `biased`）；FIFO；关闭且排空才返回 `Closed`；`Yield` 让出后续 | `MailboxError::{Closed, Full}`（有界时）；`WaitFailure::{Disconnected,Deadline,HostAborted,ClockRegressed,Uninitialized}` 复用 |
| `libos::reply` | `Reply<T>::{send(T)}` / `ReplyWait<T>::{wait, wait_deadline}`（一次性） | 发送端 drop 未发送 → 接收端得 `Dropped`（对应 tokio `RecvError`）；**完成边界**：`send` 返回即值已对 `wait` 可见 | `ReplyError::{Dropped, Deadline, HostAborted}` |
| `libos::fanout` | `Fanout<E>::{publish, subscribe}` 与 `Subscriber::{try_next, wait}` | 有界、订阅者慢则 **`Lagged{missed}` 显式缺口**（对应 `broadcast::Lagged`，不静默丢）；与 `observer_mailbox` 的 `try_send` 满策略一致；写入后 `wake_epoch.notify`，睡前复查 | `FanoutError::{Lagged{missed}, Closed}` |
| `libos::task` | `spawn_long(name, f) -> TaskHandle`；`TaskHandle::{join, is_finished}`；`blocking(f)`（短阻塞 lane）；`io_lane` | Native：`thread_facade`/`std::thread` 或 tokio 阻塞池；WASM：`facade_slot` 槽协议长驻 Worker；**退出可证明**（drain + `childExit` + `join`，同 WS4） | `JoinFailure`/`WorkerDeath`（已有，`thread_facade.rs:35-94`） |
| `libos::timeout` | `with_deadline(deadline, op)`（同步）；Native 扩展有 `Future` 版本 | 超时结果由调用方解释，不带业务策略（沿用 `native_async::timeout` 注释） | `WaitFailure::Deadline{waited}` |
| `libos::native_async`（保留，Native 限定） | 现有 re-export + `ReplyWait::into_future()`/`Inbox::into_stream()` 适配 | 仅 axum/WS 传输用；**不得被 actor 核心依赖** | 同上 |

### 2.3 两端后端实现思路

| 能力 | Native 后端 | WASM 后端 |
|---|---|---|
| 邮箱等待 | `std::sync::mpsc`（或现有 `wait::native` 自旋窗口 + 阻塞）；async 适配时转 tokio | `std::sync::mpsc`（futex 队列，`group.rs:7716` 已在跑）+ `wait::wasm` 的 `Atomics.wait` |
| 唤醒/不丢唤醒 | `WakeEpoch`（tokio 后端，`native-async`）→ 同步路径用原子世代 | `WakeEpoch` 原子字后端（共享内存，`wake_epoch.rs:75 shared_memory_offset`） |
| 时间 | `clock::Instant`=`std::time::Instant` | `env.host_clock_now` 共享时间线 |
| spawn 长驻 | `thread_facade` → `std::thread` | `facade_slot` 槽协议；`SpawnJob.closure` 裸指针入共享 arena，不经 postMessage |
| 阻塞 lane | OS 线程池 | 专用长驻 worker（容量账见 blocker c） |
| 故障分类 | `WaitFailure`/`JoinFailure` | 同一枚举，`HostAborted` 由宿主 abort 字写入 |

**复用清单**：`wait`（`recv_deadline`/`worker_recv`/`WaitFailure`）、`wake_epoch`（`WakeEpoch::{load,notify,close}`）、
`clock::Instant`、`facade_slot`（槽协议）、`thread_facade`（`WorkerHandle::spawn/join`）、
`observer_mailbox`（有界 `try_send` 满策略）、`lifecycle`（永久停止）。**新增面最小化**：
`mailbox` 以 `wait` 为实现基础，`reply` 以一次性槽 + `wake_epoch` 实现，`fanout` 复用 `observer_mailbox` 满策略。

### 2.4 热路径禁令
不引入动态分发（`dyn`）、同步序列化、全量拷贝；`Mailbox<C>` 泛型单态化；Native 路径经内联与
现状同机器码（封装税 ≤5% 以 `libos-boundary-cost.mjs` 31 对 AB/BA 判定）。

## 3. 分批（WS-S 编号，避免与既有 WS1..WS5 冲突）

> 全部批次：先红后绿；每批独立可回滚；一批一提交（Conventional Commits，显式 pathspec，禁 `git add -A`）；
> 本批文件范围外不得改动。主工作区**同一时间只有一个实现 writer**；并行实施者各自 worktree。
> 测试并发：`CARGO_BUILD_JOBS` 与 `cargo test --jobs`/`-- --test-threads` 按 `nproc` 自适应取值，**不写死魔数**，
> 启动前把实际取值写入日志（AGENTS 多核条款）。

### 共用命令骨架（普通测试，单命令 ≤10s 进程树 deadline）
```sh
J="$(nproc)"                       # 实际并发参数记录到日志；可被 CPU 配额覆盖
node scripts/run-long-validation.mjs 10000 -- \
  cargo test --locked -p libos --features native-async,verification-harness \
  --jobs "$J" -- --test-threads "$J"
```
长验收一律 `scripts/run-long-validation.mjs 300000`（共享 300000ms deadline，最后 1000ms 仅终止/清理）。

### WS-S0 · 基线与边界冻结（只读 + 文档）
- 目标：冻结 78 处与隐式 `native_async::` 的**事前清单**与行为快照；不改代码。
- 产出：`agents/libos-server-decouple-20261122/inventory.md`（逐处分类，机器可复核）。
- 红测试：新增 **边界守卫** `scripts/libos-server-tokio-boundary.test.mjs`（L3 写）：断言 `apps/server/src`
  **非测试、非传输白名单**文件不得出现 `tokio::`（白名单=§1.2 的 E/F/H 类并逐行登记）与不得 `use libos::native_async`（actor 核心）。
  先红：现状必失败（`identity_routes.rs`、`actor.rs` 等）。守卫风格沿用 `libos-platform-boundary.test.mjs`。
- 验收：`node --test scripts/libos-server-tokio-boundary.test.mjs`（≤10s；先红，WS-S5 后全绿）。

### WS-S1 · `libos::time` 与 `TestClock`
- 文件：`packages/libos/src/time.rs`（新）、`lib.rs`、`packages/libos/tests/time_contract.rs`（新）。
- 红测试清单：
  1. 冻结时钟下 `now()` 不前进，`advance(d)` 恰好前进 `d`（对应 `start_paused`）。
  2. `Deadline` 先到 vs 邮件先到顺序（见 S2）。
  3. 时钟回退 → `ClockRegressed`，不得吞为 0。
  4. Native 与 WASM 同一夹具：`#[cfg(any(test, feature="verification-harness"))] pub fn verify_time_contract()`（沿用 `verify_duration_contract` 范式，`clock.rs:226`）。
- 验收：`cargo test -p libos --test time_contract`（≤10s）。

### WS-S2 · `libos::mailbox` + `libos::reply`
- 文件：`mailbox.rs`、`reply.rs`、`libos/tests/{mailbox,reply}_contract.rs`、`libos::native_async` 适配（`into_future`）。
- 红测试清单（两端同源）：
  1. **邮件优先**：邮件与 `At(deadline)` 同时就绪 → 先交付邮件（对应 `native_async` `biased`）。
  2. FIFO；`Idle` 无邮件阻塞至关闭 → `Closed`；关闭但仍有缓冲 → 先排空再 `Closed`。
  3. `Yield`：让出后邮件仍优先，无邮件返回 `Deadline`（语义见 `native_async.rs` 的 `yield_now` 分支）。
  4. `Reply`：`send` 后 `wait` 可见；发送端 drop 未发 → `Dropped`；deadline 到 → `Deadline`；`HostAborted` 由宿主 abort 字注入。
  5. 不丢唤醒：先 `send` 再睡，不得睡死（`wake_epoch` 睡前复查）。
  6. 压力：N 生产者×1 消费者，无丢失无重复（Native 多线程；WASM 在 Worker 内）。
- 验收：`cargo test -p libos --test mailbox_contract --test reply_contract`（≤10s）。

### WS-S3 · `libos::fanout` 与 `libos::task`
- 文件：`fanout.rs`、`task.rs`、对应合同测试；复用 `thread_facade`/`facade_slot`。
- 红测试清单：
  1. 慢订阅者得 `Lagged{missed}` 且**不阻塞发布者**；其余订阅者有序（migration.md "对照验证"）。
  2. 订阅在发布后创建，不见旧事件。
  3. `spawn_long` 退出可证明：`shutdown` → drain → `join`；panic 被分类为 `JoinFailure`，不静默。
  4. `blocking(f)` 不占用邮箱消费线程；argon2 样本函数在两端同结果（纯函数）。
  5. WASM 线程容量账：新增长驻 worker 的容量断言（blocker c）。
- 验收：同 S2 命令模板；WASM 侧见 §4。

### WS-S4 · server actor 核心迁移（改 server，业务语义零变化）
- 文件范围：`apps/server/src/actor.rs`、`actor/authority_product.rs`、`actor/*_tests.rs`、`publisher.rs`、
  `identity_routes.rs`（`spawn_blocking`→`libos::task::blocking`）、`Cargo.toml`。
- 做法：用新端口**机械替换**类型；`SessionCommand` 的 `oneshot::Sender` → `libos::reply::Reply`；
  `cmd_tx/cmd_rx` → `Mailbox/Inbox`；`event_tx` → `Fanout`；`native_async::spawn/timeout` → `libos::task/with_deadline`。
  **只换底座，不改控制流**：`run`/`tick_and_broadcast`/`run_fastest_batch` 逻辑逐字保留（runner 迁移另批）。
- 红测试：现有 `actor` 系列测试（correction_recovery、fatal、authority_trace、`:3117` 起）**作为回归网**，先改为
  依赖 `time::TestClock` 与新端口（编译红），再实现转绿；不得弱化、删除任何既有断言。
  另补 S0 守卫的 actor 部分转绿。
- 验收：`cargo test --locked -p server --lib --jobs "$J"`（分类：若单命令 >10s，则按套件分片并行，
  每片 ≤10s；整仓回归走长验收 300000ms）。`cargo clippy -p server -- -D warnings`。

### WS-S5 · 传输边界收口与守卫转绿
- 范围：`routes.rs` 心跳/超时 `tokio::time::Instant` → `libos::time`（仅类型与时钟来源，WS 帧与 axum 不动）；
  `main.rs`、`web_ui.rs`、`ws-parity-probe` 登记为白名单；`Cargo.toml` 中 tokio 仅保留传输所需 feature（如 `net`,`fs`,`rt-multi-thread`,`macros`）。
- 红测试：边界守卫全量转绿；心跳 4 个 `start_paused` 测试（`routes.rs:2077-2132`）迁为 `TestClock` 同断言。
- 验收：`node --test scripts/libos-server-tokio-boundary.test.mjs scripts/libos-platform-boundary.test.mjs`。

### WS-S6 · WASM 后端落地与两端合同接线（只改 `packages/libos` 与 `apps/web-wasm`）
- 范围：`packages/libos/src/{mailbox,reply,fanout,task}` 的 `target_family="wasm"` 实现；
  `apps/web-wasm` 经由 LibOS 端口（取代其专用调度的直接 `std` 使用）；
  **market_runner 的推进循环归属不在此批**（blocker a-d，需 WS5 阶段二数据后另议）。
- 红测试：WS-S2/S3 的合同夹具在真实 WASM Worker 跑（§4.2）。
- 验收：见 §4 命令；`scripts/libos-platform-boundary.test.mjs` 不得新增 `apps/web-wasm` 外的平台分支。

### WS-S7 · 性能（§5）与文档收口
- `docs/architecture.md`/`packages/libos/README.md` 平台矩阵更新；`docs/trading-rules.md` **不改**（零交易语义）。

## 4. 合同测试方案：同一份测试两端运行，如何证明"语义一致"

### 4.1 单一事实源
合同写成**纯 Rust 函数** `verify_*_contract()`，放 `packages/libos`，`#[cfg(any(test, feature="verification-harness"))]`
导出（沿用 `wait::verify_worker_delivery_contract`、`clock::verify_duration_contract` 范式）。
Native：`libos/tests/*_contract.rs` 直接调用；WASM：同一函数编进 `verification-harness` 制品，
由 Chromium DedicatedWorker 跑（`apps/web-wasm/src/libos_join_verification.rs` / `deferred_lifecycle_verification.rs` 范式）。
**不允许**在 TS/JS 重写断言；两端不得各有一份断言。

### 4.2 证明"一致"而非"都通过"
1. **事件轨迹等价**：合同函数产出**有序事实轨迹**（`Vec<ContractFact>`：邮件序号、`Wake::Command/Deadline`、
   `ReplyError` 类、`Lagged{missed}`、`WaitFailure` 变体），两端各自序列化为规范 JSON 并取 sha256；
   判定器 `scripts/libos-server-contract-parity.test.mjs` 比较两端 sha 与逐条事实，**不一致即红**（对照 `libos-product-parity.mjs`）。
2. **时序**：用 `TestClock` 的虚拟时间驱动，不靠 wall-clock sleep，消除两端调度抖动；
   真并发用例（压力、`Atomics.wait` 唤醒）只断言**不变量**（无丢失/无重复/FIFO/不睡死），不断言绝对时序。
3. **完成边界**：每个契约显式写"何时算完成"（`send` 返回→可见；`join` 返回→线程已退出且无残留邮件；
   `shutdown` 后 drain 完毕）。两端对同一边界用同一断言。
4. **错误类**：枚举**穷举测试**（每个变体至少一个触发用例；新增变体编译即红）；禁用 `_ =>` 通配。
5. **负向对照（防空转）**：夹具内置"故意破坏的参照实现"（如邮件不优先、drop 不通知），断言合同**能抓出**，证明测试有牙。
6. **不静默**：被 `skip`/未运行的 WASM 合同，判定器退出码非 0 并在报告写"跳过"，不得算通过。
- 验收命令（草案）：
  - Native：`node scripts/run-long-validation.mjs 10000 -- cargo test --locked -p libos --features native-async,verification-harness --jobs "$J"`
  - WASM：沿用仓内既有 WASM 验证入口（`scripts/` 下 `frontend-build.mjs` + Chromium 验证制品；具体脚本名由 L3 在 S6 开工前核实并写入实施记录，**我未在本次读取其内容，不作断言**）。
  - 判定：`node --test scripts/libos-server-contract-parity.test.mjs`。

## 5. 性能方案：先量后改

1. **先量（WS-S0 末尾，本地低噪声烟测，不作为验收）**：用现有工具取改动前基线——
   - 封装税：`scripts/performance/libos-boundary-cost.mjs`（同制品内 LibOS vs 同底座直连，31 对 AB/BA，中位数 ≤5%）。
   - 同目标回归：`libos-paired-performance.mjs`（baseline vs candidate，**同 target**，各端分别判）。
   - 端到端：`libos-end-to-end-performance.mjs`（Native `native-server-api-ws` vs Browser `browser-worker-shared-wasm`，
     4 个门各 30%：`throughputLossPct`/`p50RisePct`/`p95RisePct`/`cpuPerTickRisePct`；预算 `libos-end-to-end-budget-v1.json`，**先写后测，不倒推**）。
2. **后改**：每批（S2/S3/S4）后复跑封装税与同目标回归；只有端到端 30% 与 5% 同时满足才能宣布"性能相近"。
   三口径**互不替代**（`ws5-end-to-end-criteria.md` §2）。
3. **16 核独占窗口（需用户协调）**：
   - 现状：机器 load 37~57，采样无效；`ws5` §8 前提 1 未满足，**未取得窗口前严禁开跑正式基准**。
   - 写法：`taskset -c "$CPU_SET" node scripts/run-long-validation.mjs 300000 -- <采集入口>`，`CPU_SET` 恰 16 个升序无重复，
     采集器读回 `/proc/self/status Cpus_allowed_list` 校验；两侧同组 CPU、**交错** p1 N→B、p2 B→N、p3 N→B；
     期间其他 agent 全暂停；`authority` 深等，业务不同则拒比。
   - 采集器缺口：现有 `libos-collect-performance.mjs` 强制 baseline≠candidate 且 baseline 为历史 commit，
     **不能直接用于同源码树两端采集**，阶段二首先要新增/参数化采集入口（`ws5` §8.3）。**本批 L1 不写采集代码**，列入 WS-S7 的 L3 任务。
4. **已知性能风险点**：`reply` 一次性槽相对 `tokio::oneshot` 的单次开销；`Fanout` 订阅者数量放大；
   WASM 长驻 worker 数增加导致容量与 `Atomics.wait` 唤醒成本。若端到端 >30% 或税 >5%：先做**负结果归因**
   （机制是否生效/是否打中成本/测量是否公平；memory `feedback_negative_result_attribution`），与用户讨论再关闭方向，不直接放弃。
5. 性能没有分层对比数据前，不宣布"无额外开销"或"两端已统一"（沿用 migration.md 验收 3）。

## 6. 风险与 blocker、回滚点

| # | 风险 / blocker | 说明 | 缓解 |
|---|---|---|---|
| R1 | server 全体编 WASM（Q-SRV-WASM） | 若用户要，工作量放大一个量级 | §1.3：本批默认否，等裁定 |
| R2 | 同步端口 vs Future 端口（D1） | 影响所有 WS 的接口形态 | L0 先裁，S1 之前定 |
| R3 | 推进循环归属 blocker a-d（`wasm-shared-memory-correction` §3） | session 注册表 `thread_local!`（`market_runner.rs:76`）、`Drive` 单所有者、线程容量 `2×(G+N+2)→G+N+3`、退出可证明 | **本批不动**；无性能收益证据前不动 |
| R4 | `tokio::test` 迁 `TestClock` 的语义漂移 | `start_paused` 与自写冻结时钟的 `timeout/advance` 行为可能不同 | 先写 S1 对照用例，两种时钟跑同一断言再迁 |
| R5 | 隐式耦合漏网 | grep 只见 78 处显式 `tokio::` | S0 守卫同时扫 `use libos::native_async` 与 `mpsc::/oneshot::/broadcast::` 在 actor 核心 |
| R6 | 并发撮合规则 | 本批不得触及同价赢家/并发撮合语义 | 文件范围限制 + 复核清单 |
| R7 | 独立复核门禁缺可用 subagent | `step-5-preview` 被 runtime 拒绝 | 见 §7 |
| R8 | 容量/退出泄漏 | 新增长驻线程（blocking lane）使槽容量不足 | S3 的容量断言 + 退出合同 |

**回滚点**：每个 WS 一个独立提交，且每批结束处 `git tag libos-server-decouple-ws-sN`（**需用户确认再打 tag；
仅本地，不 push**）。S1-S3 为**纯增量**（新模块），回滚即 `git revert`，不影响 server；
S4 为首个改 server 的批，回滚点=S3 末 tag；S5 回滚点=S4 末 tag。任何批若 §5 的税/回归越线，回到上一 tag，不带伤前进。

## 7. 独立复核安排

AGENTS.md「大 A 语义与独立复核门禁」与细则 7 要求：**未实施该改动、且不是实施者下级**的 agent 审查完整 diff，
回答三问（大 A 语义与依据；最小范围；遗漏边界/跨层漂移/复杂度）。

- 每批流程：L3 实施（红→绿→重构）→ L1 回收原始证据并核对 → **兄弟/上级另派的复核者**出具书面结论 → 有效发现修复并再复核。
- 本批为**纯底座重构**，大 A 判定要点：`SessionCommand` 全部变体、受理/拒绝/回执顺序、日界与存档、
  `CorrectionPrepareRejected` 可恢复分类、fatal 首错、成交与结算——**diff 中这些路径只应出现类型替换**，出现控制流改动即越界。
- **`step-5-preview` 不可用时的替代（须如实登记，不得宣称已满足门禁）**：
  1. 首选：L0 派一个可用模型（如 `claude` 或 `general-purpose`）作为**只读审查者**，并在登记里写明"模型与 AGENTS 细则 1 的 `step-5-preview` 约束不一致，系用户/L0 授权的临时替代"——是否允许由 **L0/用户裁定（见 D4）**，我不自行改模型。
  2. 次选：用户直接终审（AGENTS 细则 7 对 L0 文档的口径）。
  3. 无论哪种，复核记录写入 `agents/libos-server-decouple-20261122/review-wsN.md`，包含审查者身份、输入 diff 范围、三问结论、未解决项；
     **门禁未闭合的批次，汇报中必须标注"独立复核：未闭合"**，且不得宣称改动完成（沿用 `ws5` 文档的写法）。
- 机械自检（不构成独立复核，仅作证据）：`cargo clippy -D warnings`、边界守卫、合同判定器、`libos-platform-boundary.test.mjs`。

## 8. 需要 L0 / 用户决策的问题

| # | 问题 | 推荐 |
|---|---|---|
| D1 | LibOS 公共面采用**同步端口 + Native Async 适配**（推荐）还是**两端统一 Future API + WASM 自带 executor**？ | 同步端口：WASM 零 executor，封装税风险低 |
| D2 | **Q-SRV-WASM**：`apps/server` 是否要整体编译到 `wasm32`？ | 否，只收"调度/邮箱/时间/阻塞/故障"端口；axum/WS 留 Native 传输边界 |
| D3 | 16 核独占窗口时间与选核（本机 load 37~57）；是否授权暂停其他 agent | 需用户给时段；未取得前只做 §5 第 1 步的低噪声烟测 |
| D4 | `step-5-preview` 不可用时，独立复核者用何模型？是否接受用户终审作为替代？ | 用户终审 + 可用模型只读辅助，登记"门禁未闭合"状态 |
| D5 | 是否授权在每批末打本地 tag（`libos-server-decouple-ws-sN`）作回滚点？ | 是，仅本地 |
| D6 | 是否把 `tokio::test`/`start_paused` 类测试**全部**迁到 `TestClock`，还是保留部分 Native 专属传输测试继续用 `tokio::test`（白名单登记）？ | 传输类保留并登记；actor 核心全部迁 |
| D7 | WS-S6 是否包含"推进循环搬进专用线程"（blocker a-d）？ | 不含，等 WS5 阶段二数据 |
| D8 | `Fanout` 的订阅者满策略是否沿用 `Lagged` 显式缺口（与 migration.md 的 `NeedsBaseline` 对齐）？ | 沿用，缺口必显式 |

## 9. 诚实声明（本计划未覆盖/未核实）

- 我**没有**读取 `apps/web-wasm/src/market_runner.rs` 全文（1177 行）与 `lib.rs`，仅依据导出签名行与 L0 给定事实；WASM 侧实现思路据 `wasm-shared-memory-correction` 文档证据链撰写，**签名与容量账需 L3 在 S6 前对源码核实**。
- 我**没有**运行任何测试或构建；§1.1 的分文件计数来自 `grep` 实测，分类（A..H）为读取代码后的判断，S0 的 `inventory.md` 将逐行复核。
- `native_async::` 在 actor 系列的隐式处数未精确统计（粗估 50+），S0 须精确盘点。
- WASM 合同的实际执行脚本名未核实（§4.2），不作断言。
- 性能结论：**无**。本计划不含任何测量数据，未取得 16 核独占窗口。
- 本计划的独立复核：**未闭合**。
