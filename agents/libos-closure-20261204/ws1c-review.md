# WS1c 独立只读复核（2026-12-04）

## 结论

**不通过，当前不可合并。**

M1 的 `poolConfigured` 核心实现正确，join lifecycle 的 normal 与 cleanup-failure 也已真实走 R+C；但 forced 模式存在实际执行器未终止、证明却声称已终止的严重问题，且故障模式对 join 结果的断言是空断言。此外，brief 要求的默认门禁仍为红灯。

## 必须修

### M1. forced 模式没有真正终止被闸门阻塞的 executor，且故障码不符合 brief

- `join-lifecycle-main.ts` 通过 `supervisor.discard(...)` 处理 forced。
- `primary-supervisor.ts` 随后 abort pool；`pal-pool.mjs` 的释放路径只 `terminate()` 了 `libos-control` Worker。
- executor 是由 `pal-control.mjs` 创建的 child Worker。Chromium 中终止父 Worker 不会自动终止其 child Worker。
- 因此 forced 的 gate 保持 `[0,1,0,0]` 不能证明 executor 已被终止；它可能只是仍阻塞在 `Atomics.wait`，最后靠 `page.close()` 隐式清理。
- `counts.workers=0` 只统计 supervisor 自持资源，不覆盖池内 executor。
- forced 故障码 `JOIN_LIFECYCLE_FIXTURE_FORCED_STOP` 也不符合 brief 要求的 `WASM_POOL_FATAL` / `incomplete:true`。

**修复要求：** forced 必须实际终止目标 executor，并取得可观察的终止证据；最终故障契约应满足 brief 的 `WASM_POOL_FATAL` / `incomplete:true`，不能只用 primary 的 `engineTerminations=1` 代替 executor 终止证明。

### M2. 故障模式的“不得伪造 join 成功”是空断言

- 故障分支没有等待 `joining`，返回对象也没有包含 `joinOutcome`。
- `joined` 始终初始化为 `undefined`，从未赋值。
- `assert.equal(joined, undefined)` 因此由夹具构造保证，不能证明运行时 join 没有成功。

**修复要求：** 返回并断言 `joinOutcome` / `joinSettled`：cleanup-failure 应明确失败且无 join 值；forced 不得产生 join 值。补充“故障模式下伪造 join 成功”的变异测试。

### M3. brief 指定的默认门禁仍未闭合

无参数 `run.mjs` 在 join 三模式通过后仍在 child-death 场景超时。根因位于 PAL/Rust panic 传播路径，可由 WS1b 修复；否则必须正式拆分为“部分交付”，不能宣称 WS1c 验收完成。

## 建议修

- **S1**：BroadcastChannel 只确认首个 adapter，缺少全 executor 屏障。应按 pool width 确认全部 ack，或让每个 adapter 启动时主动请求地址并等待回复后才能接收任务。
- **S2**：adapter 字符串替换应检测未命中，显式抛出具名错误。
- **S3**：补充 pool 正控后的 dispose / 重复消息测试。
- **S4**：README 的 spawn-failure 描述仍写旧 Worker 工厂失败，与当前 `PoolNotInitialized` 实现矛盾。
- **S5**：合并包必须与当前并发改动隔离，按 WS1c 文件范围形成独立 diff。

## 可接受

- `poolConfigured` 只由真实含 pool 的回复置位，无 pool 回复不能通过 `assertPoolConfigured()`，close/dispose 会清空状态。
- normal 与 cleanup-failure 真实使用 R+C executor；cleanup 闸门位于真实 `__wbindgen_thread_destroy` 包装器内。
- 已移除旧 join slot 读取和旧 child Worker 完成证明。
- 未发现大 A 语义影响、新依赖或不必要的业务层改动。

## 本次验证

| 检查 | 结果 |
|---|---|
| handshake 单测 | 9/9 通过 |
| join lifecycle 证据验收器单测 | 3/3 通过 |
| browser fixture API 守卫 | 4/4 通过 |
| `git diff --check`（WS1c 范围） | 通过 |
| `run.mjs --join-lifecycle-contract` | 通过；normal / cleanup-failure / forced 均 exit 0 |
| `run.mjs --deferred-contract` | 通过 |
| 无参数 `run.mjs` | 失败；join 后 child-death panic 场景 8s 超时 |
| Chromium 父/子 Worker 生命周期探针 | 父 Worker 终止后子 Worker 仍存活，证实 M1 清理风险 |

## 可否合并

**当前不可合并。** 至少必须修复 M1、M2；M3 必须修复或由 L0 正式隔离为独立阻塞。修复后应使用最终源码重建的 WASM 制品重跑三条 WS1c 验收命令及默认门禁，并再次独立复核。
