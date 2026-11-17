# LibOS 耦合侦察（2026-11-18，L0 有界侦察）

> 原定派 L1 审计代理执行，两个执行代理停滞/跑偏（见 incidents-20261118.md），
> 由 L0 用有界只读命令完成。结论均附证据。

## 1. 公开 API 面（packages/libos/src/lib.rs）

`allocator` / `clock` / `deferred_drop` / `lifecycle` / `native_async`（native+
feature）/ `observer_mailbox` / `thread_facade` / `wait` / `wake_epoch`；
`facade_slot` 与 `wasm_tombstone` 仅 wasm/test 编译。lib.rs 头注释自述
"只处理时钟、线程、阻塞和死亡通知，不依赖撮合、游戏会话或具体宿主"——
抽象层次本身已是通用的。

## 2. 消费面（谁在用、用什么）

grep `libos::` 于 engine/server/web-wasm/native-store/desktop，实际消费：
- `thread_facade::Builder::new()` ×5、`WorkerHandle<Result<(), RuntimeError>>` ×3、
  `sleep_current` ×2、`facade_layout` ×2
- `native_async::spawn_io_lane` ×4、`oneshot::channel` ×2、`now` ×2、`WaitPlan/Wake`
- `clock::Instant` ×4（含 `Instant::now` ×3）
- `lifecycle::ShutdownWake` ×3、`wake_epoch::WakeEpoch` ×3
- `deferred_drop::defer` ×3
- `wait` 合同验证入口若干（verify_worker_delivery_contract 等）

结论：消费面全部是通用执行原语，**无任何业务类型泄漏进 libos API**。

## 3. 耦合项分类

### 3.1 必须解耦（"engine" 作为宿主角色名泄漏）

| 位置 | 内容 | 建议 |
|------|------|------|
| src/clock.rs:42,57 | wasm import `engine_clock_now` | 改名 `host_clock_now`（Rust extern + TS env 模块同步） |
| src/clock.rs:75,83,152,160 | 错误消息 `engine::clock ...` | 改 `libos::clock ...`（错误文本属于公开契约，需同步测试断言） |
| src/facade_slot/platform.rs:56-57,207 | trait 方法 `seam_engine_fail_seen` | 改 `seam_host_fail_seen` |
| src/facade_slot/roles.rs:26,225,324 | `engine_cancel` 及注释 | 改 `host_cancel` |
| src/facade_slot/arena.rs:450,620；codec.rs:27-31；test_supervisor.rs:96,260,265 | 注释/内部名提 "engine ACK/自回收" | 改 host 术语 |
| src/thread_facade.rs:273 | "engine/ingress/publisher 记录，engine TLS" | 改 host TLS |
| src/deferred_drop.rs:108 | 线程名 `engine-deferred-drop` | 改 `libos-deferred-drop` |
| src/wasm_tombstone.rs:223 | 字段 `engine: TombstoneRecord` | 改 `host:` |
| browser/engine-clock-env.ts | `env` import 模块，导出 `engine_clock_now` | 改名 host-clock-env.ts / `host_clock_now`（vite alias `/^env$/` 与产物白名单同步） |
| browser/engine-supervisor.ts、facade-engine-handshake.ts、facade-engine-protocol.ts | engine=宿主 wasm 模块角色 | 改名 host-supervisor.ts / host-handshake / host-protocol |
| scripts/libos-browser-boundary.test.mjs | required 模块清单硬编码上述 TS 文件名 | 同步更新 |
| 构建/产物门 | wasm import 白名单按 `engine_clock_now` "恰 1 次"断言（engine-clock-env.ts:9） | 同步更新 |

### 3.2 可接受接缝（保留，属通用原语或宿主注入点）

- `browser/ordered-indexeddb-write.ts`：通用 IndexedDB 原子读改写（"调用方决定索引和值"），
  自洽通用；但 browser/README.md 声称"宿主的 IndexedDB 不进入 LibOS"与此文件存在
  **文档不一致**，需在 README 补一句说明或将该文件移出——列入决策项。
- `worker-task-scheduler.ts`、`shared-substrate-publisher.ts`、`browser-transport.ts`：
  通用机制，宿主通过参数注入（timers/ports/factory），保留。
- `wasm_tombstone`、`facade_slot` 的 OK/FAIL/CANCELLED/ACK/join 槽协议：通用 worker
  槽机制，保留（仅术语去 engine 化）。

### 3.3 保留（历史证据，不改写）

- agents/libos-contract/ 全部文档中的 engine 表述（历史台账）。
- docs/architecture.md 中 "engine 决定交易相位"等描述（业务层事实）。

## 4. 结论

重构主体是**术语与命名去项目化 + 文档/守卫测试补齐 + 语义缺口修复 + 性能口径落地**，
不涉及机制重写。消费面无需改动（除 import 名同步外引擎侧零改动——`engine_clock_now`
只在 libos 内部 extern 声明与 TS env 模块之间对齐，引擎不直接引用该 import 名）。
