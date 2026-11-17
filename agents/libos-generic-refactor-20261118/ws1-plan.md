# WS1 执行计划：术语去项目化（engine→host），Rust+TS 一体（2026-11-18）

> 范围决策：wasm import 名 `engine_clock_now` 在 Rust extern 与 TS env 模块两端必须
> 一致，故 Rust 与 TS 改名放在同一实施任务内一次完成，避免中间状态破坏浏览器路径。
> 依据 coupling-recon-20261118.md 3.1/3.2。

## 命名表（旧 → 新）

### Rust（packages/libos/src/）
| 旧 | 新 | 位置 |
|----|----|------|
| `engine_clock_now`（extern import + 调用） | `host_clock_now` | clock.rs:42,57 |
| 错误文本前缀 `engine::clock` | `libos::clock` | clock.rs:75,83,152,160 |
| `seam_engine_fail_seen`（trait 方法+分发+注释） | `seam_host_fail_seen` | facade_slot/platform.rs:56-57,207-208；roles.rs:225 |
| `engine_cancel`（pub fn+注释） | `host_cancel` | facade_slot/roles.rs:26,324 |
| 注释中的 engine ACK/自回收/TLS 等 | host 对应词 | facade_slot/arena.rs:450,620；codec.rs:27-31；test_supervisor.rs:96,260,265；thread_facade.rs:273 |
| 线程名 `engine-deferred-drop` | `libos-deferred-drop` | deferred_drop.rs:108 |
| 字段 `engine: TombstoneRecord` | `host:` | wasm_tombstone.rs:223 及构造点 |

### TS（packages/libos/browser/）
| 旧 | 新 | 同步点 |
|----|----|--------|
| engine-clock-env.ts（导出 `engine_clock_now`） | host-clock-env.ts（导出 `host_clock_now`） | vite alias `/^env$/` 精确匹配（按文件内容匹配，需确认匹配机制是否依赖文件名）；产物 import 白名单断言 |
| engine-supervisor.ts | host-supervisor.ts | 被 facade-engine-handshake.ts 等 import |
| facade-engine-handshake.ts | host-handshake.ts | import 方 |
| facade-engine-protocol.ts | host-protocol.ts | import 方 |
| scripts/libos-browser-boundary.test.mjs required 清单 | 更新为新文件名 | 测试先行：先改测试期望 |

### 不动的
- `ordered-indexeddb-write.ts` 等通用原语（D2 待用户定，默认保留+修 README）。
- 槽协议状态机名词（OK/FAIL/CANCELLED/ACK/join）本就是通用的。
- agents/libos-contract/、docs/ 的历史表述。

## TDD 顺序（先红后绿）
1. **守卫测试先写**：`packages/libos/tests/terminology_guard.rs`——用 std::fs 遍历
   `CARGO_MANIFEST_DIR/src`，断言旧名清单（engine_clock_now / seam_engine_fail_seen /
   engine_cancel / engine-deferred-drop / "engine::clock"）零出现；TS 侧守卫加进
   scripts/libos-browser-boundary.test.mjs 的 required 清单（先更新为新文件名，
   让它在重命名前失败）。
2. 确认守卫失败（红）。
3. 按命名表重命名（Rust + TS），同步全部 import、注释、错误文本、测试断言。
4. 全绿：`cargo test -p libos`、`--features verification-harness`、
   wasm32 构建、`cargo check -p libos -p engine -p server -p web-wasm -p native-store`、
   `node --test --test-timeout=10000 scripts/libos-browser-boundary.test.mjs`。

## 验收命令（全部必须过）
1. `cargo test -p libos`（≥86 通过 + 守卫测试）
2. `cargo test -p libos --features verification-harness`（≥89 通过 + 守卫测试）
3. `cargo +nightly-2026-09-05 build -p libos --target wasm32-unknown-unknown`
4. `cargo check -p libos -p engine -p server -p web-wasm -p native-store`
5. `node --test --test-timeout=10000 scripts/libos-browser-boundary.test.mjs`（5/5）
6. `grep -rn "engine_clock_now\|seam_engine_fail_seen\|engine_cancel\|engine-deferred-drop" packages/libos/src packages/libos/browser` 无命中

## 风险
- vite alias 对 `/^env$/` 的匹配若依赖文件名/路径，重命名 host-clock-env.ts 需同步
  alias 配置（apps/web/vite.config.*）——实施前先 grep 确认匹配机制。
- 错误文本 `engine::clock` → `libos::clock` 可能被既有测试断言，需同步改测试
  （允许，属重命名一部分；不得删断言）。
- wasm import 名两端不一致会在浏览器运行期才炸——必须同批改完并跑 wasm 构建。
