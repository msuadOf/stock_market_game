# WS1 集成前独立复核（2026-12-04）

## 结论

**WS1 实现语义复核通过，但当前证据包尚有两项收口问题，暂不可直接提交合并。**

- deferred Queued/FIFO、饱和 FullInline、关闭、启动失败、join lifecycle、forced abort、owner-aware panic、fatal-before-close、hard trap 的实现与 Node 负控一致，未发现新的业务语义缺陷。
- Native 四合同与当前 WASM/PAL 合同在错误类、完成边界和 panic payload 上一致；有 owner 的 panic 不升级整池故障，无人接收的 panic 才发布 pool fatal，hard trap 不伪造 panic/DEAD。
- 当前 abort/unwind verification-harness 制品均晚于最新 Rust 源码与 std patch，SHA-256 与 WS1l 记录一致；abort 六场景记录态回放 6/6，unwind 默认门禁日志 30/30。
- **M4 的 PAL 全语义制品仍绑定 WS1i 的旧受控 sysroot，不是 WS1l 当前锁定摘要。** 该差异目前只影响 `panic=abort` 编译分支，但没有当前构建输入的重建/等价性证据，不能继续把 M4 表述为完整当前证据链。
- 扩展运行 `scripts/wasm-panic/*.test.mjs` 时发现一个**未由 WS1 修改的既有测试失败**：`native-wrapper.test.mjs` 创建了 sysroot 路径字符串却没有创建目录，wrapper 的 `canonicalize` 因而显式失败。不能把本次验证报告成“全部 Node 测试通过”。

本次未参与 WS1 实施。除生成本报告外，未修改实现、测试、日志或制品，未执行 Git 变更，未重跑会创建 fixture symlink 的浏览器入口。

## 必须修

### B1. PAL 全语义证据未绑定 WS1l 当前受控 sysroot

当前 PAL 全语义使用的是 `.tmp/ws1i-pal-final4/pkg`：

- WASM SHA-256：`1f5057f09baa9096f509269aac4e95fcd7d772498e4b04a80d233c3cfc346bf8`，与摘要一致；
- JS SHA-256：`2cb37328f857224b5a4d8051c910e764bae213c4bc00c986cbe3add3e3f42f84`，与摘要一致；
- 制品时间 `2026-12-05 02:39:41 +0800`，晚于当前 `thread.rs`（02:36:21）；`pal-control.mjs` 是浏览器运行时直接加载的源码，不嵌入该 WASM，其当前版本另由本轮 PAL Node 20/20 覆盖；

但其构建 sysroot 的 `panicking.rs` SHA-256 是：

```text
3730f058c0b4fb79fbf11f6ed0ddb8f21eff2b06223d8e5367953a3e33e48673
```

当前 `packages/libos/tools/prepare-pal-sysroot.mjs` 锁定及 WS1l abort/unwind sysroot 实际值均为：

```text
6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482
```

两者差异是 WS1l 新增的 `#[cfg(panic = "abort")] Payload<A>::as_str()`。PAL 默认 unwind 构建不会编译该方法，因此**未发现当前 PAL 行为因此改变**；但完整 WS1 的构建输入已经变化，原四 shard 结果不能单独证明“按当前锁定 sysroot 可复现同样制品与 68 scenario”。

**修复要求：** 用当前受控 sysroot、当前源码重建 PAL browser artifact，记录 sysroot `panicking.rs` 摘要、WASM/JS SHA-256、源码新鲜度、Chromium 版本与四 shard 原始退出码，并重跑 55 个唯一 case、68 scenario。若新 WASM 哈希与旧值相同，可保留旧运行日志作为历史证据，但仍应补录重建日志与哈希比对；若不同，必须重新执行四 shard。

### B2. 当前扩展 Node 门禁存在一个既有失败，不能宣称全绿

本次运行：

```sh
node scripts/run-with-deadline.mjs 10000 -- \
  node --test --test-timeout=10000 scripts/wasm-panic/*.test.mjs
```

结果为 **45/46 通过、1 失败**。失败用例：

```text
scripts/wasm-panic/native-wrapper.test.mjs
原生 wrapper 保留参数、固定 sysroot 并传播退出状态
rustc wrapper: 无法解析私有 sysroot：No such file or directory (os error 2)
```

根因是测试第 24 行只拼接 `path.join(root, "独立 sysroot")`，没有 `mkdir`；wrapper 第 29 行按契约对该路径执行 `canonicalize`。相关两个文件均不在 WS1 diff 中，`git diff` 未显示本轮改动，因此这是**仓库既有测试 fixture 缺陷**，不是 WS1 引入的回归。

**修复要求：** 由后续独立小批修复该 fixture（创建真实 sysroot 目录，或使用已存在目录并保持断言不变），再重跑完整 `scripts/wasm-panic/*.test.mjs`。在修复或正式记录基线豁免前，不能把当前门禁称为全绿，也不能批准“整个工作区直接合并”。WS1 合并包不得顺带混入该无关修复。

## 建议修

### S1. 为诊断长度增加协议上限校验

`pal-control.mjs` 与 `pal-executor.mjs` 目前只验证地址/长度不越出 WebAssembly Memory，没有验证 Rust 合同规定的 1024B 诊断上限。共享内存损坏时，超大但仍在 Memory 内的长度会触发大额复制。建议在两端共同校验 `length <= 1024`，并补越界负控；正常 Rust 写入路径不受影响。

### S2. 明确记录 PAL sysroot 差异的 unwind 等价性

B1 的源码差异已被 `#[cfg(panic = "abort")]` 排除在 PAL 默认 unwind 之外。建议在重建记录中明确写出这一事实及哈希比较结果，避免后续 reviewer 再次把“旧 sysroot”误判为行为回归，也避免只凭 mtime 宣告等价。

### S3. 保持合并包与无关工作树改动隔离

当前工作区仍含 AGENTS/ROLE/memory、WS3 性能采集器及其他未跟踪文件。WS1 合并包应只包含本报告审查的 LibOS 生命周期、panic/tombstone、验证夹具和必要接线；不得把政策文件、性能采集器、`.stepcode/`、`worktree/` 或临时制品混入提交。

## 可接受

### 1. deferred 与 join lifecycle

- 正常路径要求真实 `Queued`，提交返回时不得完成；成功结果必须晚于同 worker/slot/gen 的 `childExit` 与零资源 drain。
- 饱和样例要求实际容量 64，64 项 `queued` 加 1 项 `full-inline`；溢出资只在调用者内联一次，已接纳 64 项由 consumer 按 FIFO 完成。
- 关闭路径要求 `close-entered → gate-released → consumer-completed → close-returned`，排空并 join 后重复关闭为 `already-closed`；关闭后提交拒绝且保留所有权。
- 未启动、启动失败、重复启动、关闭后拒绝均有独立断言；启动失败使用真实 R+C 提交端的 `PoolNotInitialized`，没有伪造 Worker 构造失败或 childSpawn。
- consumer panic 要求真实 `panic-payload`、sentinel、同代 childExit、survivor=42、`incomplete:true`、`retired:false`，且没有 pool fatal 或正常 finalRelease。
- join normal 验证真实返回值、raw destroy 精确一次、同代 childExit、drain 与 released receipt；cleanup-failure 验证真实 `WASM_POOL_FATAL`、incomplete、无正常退出；forced 保持 cleanup 闸门关闭，join 明确失败且无 value，CDP 记录 executor target 销毁与 remaining=0。

### 2. panic、abort、owner 与 hard trap

- abort PAL executor 在 early hook 登记本地 panic，但不提前发布全局 DEAD；Control 在 `fatal_task` 前读取 panic 状态与诊断，先 pool fault、后 DEAD。
- `Worker.onerror` 与 executor error 回执两条 abort 路径都读取真实 payload；地址、长度、UTF-8 损坏均显式失败，截断标志有负控。
- `libos_pal_complete` 以 Arc 强引用数区分 join owner：有 owner 时进入 `PANICKED_FINISHED/TRAPPED_FINISHED` 并保留结果 packet；无 owner 时才升级 pool fatal。
- Native 与 WASM facade 都通过 `NativePanic` 返回真实 payload；`WorkerDied` 仅表示宿主死亡，不伪装可重抛 payload；传输错误保持 `Transport`。
- hard trap 保持 `FaultCode(4)` 分类，不读取或伪造 panic 消息，不请求 DEAD wake。
- fatal/abort 先到时，后到 `close()` 等待同一清理并 reject 同一个聚合 `closeError`；startup 与 messageerror 的清理错误也会 await/聚合。

### 3. Native/WASM 四合同与当前浏览器证据

- Native：`cargo test --locked -p libos --features verification-harness -- --test-threads=8` **153/153 通过**，覆盖 wait、construction cleanup、deferred reclamation、worker handle 及 PAL 合同。
- WASM/PAL：PAL Node **20/20**；WS1i 四 shard 原始退出码均 0，日志解析得到 68 scenario、55 个唯一 case，caseIds 与摘要完全一致，仅排除性能 case 7/52。B1 是构建输入绑定问题，不是已发现的合同失败。
- 当前浏览器：WS1l unwind 默认门禁日志 **exit 0**，解析得到 30 条 JSON 结果，包含 join lifecycle、child-death、world-stop、watchdog、deferred、primary/ingress 与 owner；日志明确引用 `ws1l-unwind-pkg2`，owner 记录以 `fixtureOwnerTerminated` 结束。
- 当前 abort：`abort-six-scenarios.json` 独立送入当前 `assertChildDeathContract` **6/6 通过**；mode 0/1 保留真实 payload 与 token，panic 场景先 failure-pending 后 DEAD wake，mode 2 保持 hard trap 且无伪造 panic/DEAD。

### 4. 制品与证据完整性

| 对象 | 实测结果 |
|---|---|
| abort WASM | `8b751464041e3d20a28397919acdfebb5c7f57b828a4910040fa9657d4507df4` |
| abort JS | `24b01fb3b6da45c7eecc0f6489f97e0b9309cf1ca621b850d8be70d9b6dfd8dc` |
| unwind WASM | `c2d3f91d420a544b7e36b246f98a589bf03351569a4638509dd4c915ba00f6c7` |
| unwind JS | `25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105` |
| abort/unwind sysroot `panicking.rs` | 均为 `6ed8c1fe01fb6a8c6317cb60b4c01e41818d98ef19b121ba7c9f004e88048482` |
| 源码新鲜度 | 两类制品均晚于最新 Rust 源码 02:36:21 与 patch 03:28:26 |
| PAL artifact | WASM/JS 与 WS1i 摘要一致，但 sysroot 摘要见 B1 |
| scoped `git diff --check` | 通过，无输出 |
| JS/MJS `node --check` | 通过，无输出 |

### 5. 大 A 语义与最小范围

本批未修改撮合、资金/股份、T+1、税费、涨跌幅、委托受理、存档、沪深交易日历或生产交易相位。改动限于 LibOS 生命周期、panic/tombstone、verification-harness 导出、浏览器合同夹具及必要接线，**未发现大 A 语义影响**。跨层术语保持一致：业务 `Err` 是成功 join 的 `T`，任务 panic 是 `NativePanic`，宿主死亡是 `WorkerDied`，传输失败是 `Transport`；未发现把 Inline、普通 childExit 或成功布尔值冒充完整 deferred 合同的情况。

## 本次验证

| 检查 | 实际结果 |
|---|---|
| PAL Node `packages/libos/tests/pal-browser/*.test.mjs` | **20/20 通过** |
| WS1 Node 合并门禁（PAL + fixture + API guard） | **58/58 通过** |
| `scripts/wasm-panic/*.test.mjs` 扩展门禁 | **45/46 通过；既有 native-wrapper fixture 失败** |
| `cargo test --locked -p libos --features verification-harness -- --test-threads=8` | **153/153 通过** |
| abort 六场景记录态回放 | **6/6 通过** |
| WS1l unwind 默认门禁记录解析 | **30 条 JSON；引用当前 unwind 制品；owner 已终止** |
| PAL 四 shard 记录解析 | **4 个 exit 0；68 scenario；55 唯一 case；caseIds 一致** |
| PAL 当前 sysroot 绑定 | **不通过：旧 sysroot 摘要，见 B1** |
| scoped diff check / JS syntax | **通过** |
| 浏览器实跑 | 按只读约束未重跑；结论基于原始日志、退出码、JSON 与制品 SHA/mtime 交叉核对 |

## 可否提交合并

**暂不可。**

实现本身没有发现必须修改的 WS1 语义缺陷；但提交前必须关闭 B1 的 PAL 当前构建输入证据绑定。B2 是无关的仓库既有失败，应单独修复或由项目负责人明确记录基线豁免，不能静默忽略，也不能混入 WS1 提交。完成上述处理后，应由独立复核者再次核对 PAL 重建证据与完整 Node 门禁。
