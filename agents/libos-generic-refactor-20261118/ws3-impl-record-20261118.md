# WS3 通用库品质补齐 · 实施记录（2026-11-18，L0 独自实施）

> **门禁状态：独立复核门禁未闭合**（用户授权独自实施，见
> `l0-solo-exception-20261118.md`）。本记录由实施者本人撰写，须由用户终审。

## 1. 批次范围（WS3 四项，来自 `dispatch-ws3-20261118.md`）

| # | 工作项 | commit |
|---|---|---|
| W1 | `src/lib.rs` crate 级文档 + 8 个公开模块的两端差异说明，移出内部阶段名 | `660940b9` |
| W2 | `packages/libos/README.md` + Cargo 发布元数据 | `c937a784` |
| W3 | 通用库品质守卫测试 | `3c3e2784` |
| W4 | workspace 外独立消费证明 crate | `72ea279e` |
| W5 | `browser/README.md` IndexedDB 归属澄清（D2） | `3d307110` |

## 2. TDD 红绿证据

### 红
新增 `packages/libos/tests/generic_library_quality.rs`，首跑 **1 passed / 4 failed**：
- `通用库README说明平台矩阵与快速开始` FAILED（`packages/libos/README.md` 不存在）
- `模块文档不泄露本项目内部阶段名` FAILED（`clock.rs` / `thread_facade.rs` 的 `//!`
  写着「wasm 线程抽象层 R4a 阶段 1」）
- `通用库发布元数据齐备` FAILED（Cargo.toml 无 description/readme/keywords/categories/repository）
- `每个公开模块的文档同时说明通用职责与两端差异` FAILED（`native_async` 未说明两端差异）

### 绿
补齐后 **6 passed / 0 failed**（含后来追加的「独立消费证明仍在位且确实位于 workspace 之外」）。

## 3. W1 详情：公开文档去项目化

- `lib.rs` crate 级文档重写为「通用职责 / 平台矩阵表 / feature / 硬约束」四段。
- 8 个公开模块各补「两端差异」段；`clock.rs` 与 `thread_facade.rs` 的
  「wasm 线程抽象层 R4a 阶段 1」及内部设计锚（`.tmp/...design-input.md`、
  `agents/wasm-thread-r4a/`）**从 `//!` 公开 rustdoc 移为 `//` 普通注释**——
  历史证据保留在源码中，但不再进入对外 API 文档。
- `native_async` 明确「只在 Native + `native-async` feature 时编译，WASM 不使用本模块」。

## 4. W2 详情：独立消费证明（`packages/libos/consumer-probe/`）

设计要点：该 crate 的 `Cargo.toml` 带一个**空 `[workspace]` 表**，使其成为独立的
workspace 根，从而**不并入仓库根的 workspace members**、不继承仓库根的
profile/feature 解析。这是「离开本项目也能用」的结构性证明，而非仅口头声明。

实测证据（共享 `CARGO_TARGET_DIR` 以免全量重编）：

| 命令 | 结果 |
|---|---|
| `cargo metadata --no-deps`（在 consumer-probe 内） | `workspace_root = .../packages/libos/consumer-probe`，`members = libos-consumer-probe`（**只有它自己**） |
| `cargo check` | 通过 |
| `cargo test` | **2 passed / 0 failed** |
| `cargo doc`（含依赖，即含 libos） | 生成 libos 与 consumer 两份文档，**零 warning、零 broken intra-doc link** |

**该证明立刻抓到一个真实的公开面问题**：消费者写
`wake.drop_wake()` 编译不过——`ShutdownWake::drop_wake` 需要 5 个参数
（`&AtomicBool`、两个 `&mut Vec<Sender>`、两个 `fn()`）。这不是 libos 的缺陷，
但说明**只看仓内调用方会误判公开面的使用门槛**；已在 consumer 中按真实签名使用。

## 5. W5 详情：D2 README 归属澄清

`browser/README.md` 原文声称「宿主的……存档……不进入 LibOS」，但
`browser/ordered-indexeddb-write.ts` 就在 libos 内。按用户批准的 D2：
**保留在 libos，修正文档**。改为明确区分：
- 不进入 LibOS 的是**存档内容**（schema、键命名、快照结构）；
- 进入 LibOS 的是 **IndexedDB 通用原子读改写原语**（不含任何存档 schema，
  索引与值由调用方决定）。
同时把 `ordered-indexeddb-write.ts` 补进模块表。

## 6. 回归证据

| 命令 | 结果 | 对照记录基线 |
|---|---|---|
| `cargo test -p libos` | **97 / 0** | 91/0 → +6（本批新增守卫）✅ |
| `cargo test -p libos --features verification-harness` | **100 / 0** | 94/0 → +6 ✅ |
| `cargo test -p libos --test terminology_guard` | **5 / 5** | 5/5 ✅ |
| `node --test scripts/libos-browser-boundary.test.mjs` | **5 / 5** | 5/5 ✅ |
| `node --test scripts/check-web-release-wasm.test.mjs` | **20 / 20** | 20/20 ✅ |
| `cargo doc -p libos --no-deps` | 零 warning | ✅ |
| `cargo check --workspace --exclude stock-market-game` | 通过 | 仅 1 条既有 warning |

### 既有失败/既有 warning（均已用 pristine HEAD 复证，不计入本批）
1. `cargo check --workspace` 整体失败：`apps/desktop/src-tauri` 的
   `tauri::generate_context!()` proc macro panic——
   `frontendDist` 指向 `../../web/dist`，而本机未构建 web 前端（该目录不存在）。
   属**环境缺构建产物**，与本次改动无关。
2. `packages/engine/src/lib.rs:79` `unused import: thread_facade` warning：
   在 pristine HEAD 上复现（实测计数 1），**既有**。
3. `scripts/check-web-release-wasm.mjs`（脚本本身，非其测试）直接运行会
   ENOENT `apps/web/dist`——同上，需先构建前端。

## 7. 大 A 语义影响

**零影响。** 本批全部是文档（`//!` / README.md / Cargo 元数据）与一个新增的
独立消费 crate + 一个只读的品质守卫测试。未触碰任何 `src/**` 代码逻辑、
未改任何公开 API 签名、未改交易/结算/存档/撮合语义。
`lib.rs` 的 `pub mod` 声明与 cfg 属性逐字未动（已核对）。

## 8. 复核门禁

未闭合（无独立审查者）。需用户终审：
1. 公开 rustdoc 移除内部阶段名/设计锚（改为 `//` 注释）的方向是否认可；
2. Cargo 元数据（尤其 `repository` 指向本 monorepo）是否可接受；
3. `publish` 仍为 `false`——本批**未开启对外发布**（那属需人类确认的不可逆操作）。
