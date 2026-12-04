# WS1 独立只读复核（2026-12-04）

## 结论

**不通过，当前不可合并。** WS1 的 R+C 正常回收、饱和、关闭和提交端拒绝场景已真实跑通，ready 等待顺序和正常退出的 worker/slot/gen 断言基本正确；但仍有三个合并阻塞：

1. `poolReady:true` 只是 primary 在收到任意 `facadePrimaryConfigured` 后自行发布，并未证明回复确实包含 R+C pool；无 pool 配置也可能被当作 pool ready。
2. 消费者 panic 的严格浏览器合同仍失败，真实执行器发出普通 `childExit`，没有 `failure-pending` / `WASM_POOL_FATAL`。实施报告对此诚实登记，但 WS1 验收未完成。
3. 当前完整默认浏览器门禁在 join lifecycle 启动阶段失败；相关 join 文件不在本 diff 中，需修复或由 L0 明确记录为非 WS1 阻塞并隔离，不能把当前夹具状态称为已收束。

未发现大 A 语义影响：本批未修改交易、撮合、结算、存档或证券规则。

## 必须修

### M1. `poolReady` 门禁没有证明 R+C pool 已配置

- `agents/wasm-tombstone-followup/browser-fixture/engine.ts:34-37` 在 `handshake.configure()` 后调用 `assertConfigured()`，随后无条件发布 `{type:'ready', poolReady:true}`。
- 但 `packages/libos/browser/facade-primary-handshake.ts:57-65` 对无 `pool` 的 `facadePrimaryConfigured` 同样设置 `configured=true`；`assertConfigured()` 只检查这个布尔值。
- `packages/libos/browser/primary-supervisor.ts:455-462` 在模块没有 `env.pal_submit` 时恰恰会发送无 `pool` 的 `facadePrimaryConfigured`。

因此当前门禁证明的是“primary 配置握手完成”，不是“R+C 池 ready”。正常场景后续的真实 `childSpawn` 可以间接补强，但 `spawn-failure` 场景按设计不会产生 `childSpawn`，所以无 pool 的模块也可能得到 `PoolNotInitialized` 并通过该场景。

**修复要求：** 让 handshake 显式区分并断言 pool 已配置，例如提供 `assertPoolConfigured()`，或把 supervisor 的实际 pool 配置事实随 ready 交付；`spawn-failure` 也必须具备独立于 childSpawn 的 pool 配置证据。补充“无 pool 的 configured 回复不得发布 poolReady”的负控测试。

### M2. 消费者 panic 合同仍为真实红灯

本次复跑 `--deferred-lifecycle-contract` 得到：

- mode 1、2、4 通过；
- mode 3 观察到 `childSpawn(name=libos-executor)`、`deferred-fault-armed`、`deferred-fault-trigger`，随后是普通 `childExit`；
- 没有 `failure-pending`、`WASM_POOL_FATAL`；
- 严格断言失败：`实际 panic 必须走宿主终止路径`。

对应实现见 `agents/wasm-tombstone-followup/browser-fixture/deferred-lifecycle-contract.mjs:47-63`。这说明 Rust panic 捕获路径没有把故障送入 JS 池终止通道，不能靠夹具伪造故障或放宽断言。WS1 简报要求覆盖消费者 panic，故必须修复 PAL/池故障传播后重跑，或由 L0 正式把 WS1 拆为部分交付并明确不可宣告收束；不能以当前状态合并为“WS1 完成”。

### M3. 完整默认浏览器门禁当前失败

本次复跑无参数 `run.mjs`，在 `run.mjs:33` 调用 join lifecycle 时失败：三个 case 均停在 `{"stage":"startup"}`，8 秒等待超时。`join-lifecycle-main.ts:1,42-57` 仍走旧 `createEngineSupervisor` 接线，`join-lifecycle-engine.ts:13-25` 仍走旧 engine handshake。

这些 join 文件不在本 diff 中，因此不把根因直接归责于 WS1；但 WS1 修改了共享 Vite adapter、浏览器启动参数和主夹具架构，且计划要求最终浏览器门禁通过。合并前应修复该默认门禁，或由 L0 明确记录它为既有独立阻塞、给出归属和后续工单，并将 WS1 验收范围与完整默认门禁分开报告。

## 建议修

### S1. 保留真正的 Worker 构造失败覆盖，或明确重命名当前负控

`vite.config.mjs:20-21` 关闭的是真实 R+C 提交端，最终得到 `PoolNotInitialized`；这确实经过生产提交路径，不是假 adapter。但它不再执行 `pal-control.mjs` 的 `new Worker(...)` 构造失败分支，也不再覆盖旧断言要求的 `WORKER_CONSTRUCT` / `SPAWN_WORKER_FAILED`（见 `deferred-lifecycle-contract.mjs:117-124`）。

建议保留当前“提交端关闭”负控，同时另行恢复一个真实 executor Worker 构造失败用例；若暂不覆盖，应将模式、README 和报告明确改名为“提交端未初始化/关闭”，避免让读者误以为已覆盖 Worker 构造失败。

### S2. panic 断言仍可加强故障与执行器的关联

新断言校验了 `WASM_POOL_FATAL`、sentinel、`incomplete=true` 和事件顺序（`deferred-lifecycle-contract.mjs:58-63`），但不再像旧断言那样把故障记录绑定到 spawn 的 worker/slot/gen。建议在池故障载荷中保留并断言实际执行器身份，至少断言 `failure-pending.failure` 与最终 failure 属于同一故障且包含 sentinel，避免其他来源的池故障在极端构造下误通过。

### S3. adapter 的字符串替换应检测未命中

`vite.config.mjs:15-22` 依赖 `productAdapter()` 输出中的精确函数签名。若该签名变化，`.replace()` 会静默不命中，最终可能以难懂的合同失败收场。建议显式检查替换命中并抛出带上下文错误，符合项目“不静默 fallback”原则。

### S4. API 守卫只是文本匹配

`scripts/libos-browser-fixture-api.test.mjs:57-70` 能防止明显回退，但只能证明源码包含若干字符串，不能证明控制流顺序或 pool 事实。建议保留该守卫，同时以 M1 的运行时负控作为真正门禁。

## 可接受

- `deferred-contract.mjs:22-37` 要求真实 `libos-executor` spawn，并按 worker/slot/gen 核对唯一 `childExit`，且退出和零资源 drain 必须先于结果；没有把普通成功布尔值当退出证明。
- `deferred-lifecycle-contract.mjs:16-39` 对正常饱和/关闭使用同身份退出和零资源证据，FIFO、FullInline、关闭后拒绝等既有断言未被删除或弱化。
- `main.ts:30-35` 在 primary ready 后检查 `poolReady !== true` 才发送 `go`，不存在当前正常路径提前 `go` 的问题；但该标志本身的可信度仍需按 M1 修复。
- `vite.config.mjs` 从当前 verification-harness bindings 生成 adapter，并调用生产 `productAdapter`；不是另写一套假执行器。
- 消费者 panic 没有被伪造通过：严格断言仍为红灯，README 和实施报告也明确记录了阻塞，符合诚实汇报要求。
- 未发现无关业务改动、大 A 语义漂移或不必要的新依赖。

## 本次验证

使用 `.tmp/libos-closure-verify/pkg` 与 `.tmp/libos-closure-playwright`：

| 命令 | 结果 |
|---|---|
| deferred/lifecycle 断言单测 | 16/16 通过 |
| `scripts/libos-browser-fixture-api.test.mjs` | 3/3 通过 |
| `run.mjs --deferred-contract` | 通过，exit 0；真实 executor spawn/exit，零资源 |
| `run.mjs --deferred-lifecycle-contract` | 失败，exit 1；仅 consumer panic 场景 |
| `run.mjs`（完整默认门禁） | 失败，exit 1；join lifecycle 三例 startup 超时 |
| `git diff --check`（WS1 文件范围） | 通过，无输出 |

## 可否合并

**不可合并。** 至少必须关闭 M1、M2；M3 需修复或由 L0 明确记录归属并隔离。修复后应重跑三条 WS1 验收命令及完整默认浏览器门禁，并由独立复核者再次确认。
