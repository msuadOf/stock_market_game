# Roadmap

当前任务记录的核销与推进条件见 [work-status.md](work-status.md)。Stage 状态不是完整发布验收承诺。

2026-12-10 当前边界：LibOS 收尾分支已合并到本地 `main`；WS2 combo/reuse 已通过，
CPU v2 分宿主绝对预算与 5% boundary 已正式通过。最终正式性能
[Action `48607394677`](https://github.com/msuadOf/stock_market_game/actions/runs/48607394677)
状态为 `success`。Stage 进度不等于完整发布验收，当前结论见
[work-status.md 最终章节](work-status.md#2026-12-10-libos-收尾合并与最终门禁状态cpu-v2-与-5-boundary-正式通过)。

2026-12-08 历史快照：当时 LibOS 的 WS2 combo/reuse 与规范完整回归均已通过；性能
30% 正式 Action 未重跑、5% boundary 为 `not-asserted` 两个外部红门尚未关闭，整体仍为
**BLOCKED / 不可收口**。该快照保留当时的验证边界，不代表当前状态，详见
[2026-12-08 最终门禁台账](work-status.md#2026-12-08-libos-最终门禁状态blocked--不可收口)。

## Stage 1 — 本地可玩（已实现）

Rust/WASM Worker 权威引擎、行情与交易 UI、A 股核心竞价规则、本地/文件存档。

## Stage 2 — 可选权威后端（进行中）

已实现 actor-per-session、REST 命令和快照、WebSocket 事件、显式重同步和会话销毁。
固定请求、挂单与计划事件条数配额已按 ADR-0019 移除；资金、可卖股份与交易规则校验仍执行。
正式公网部署前仍需确定并落地真实身份认证、授权、TLS、持久化数据库、运营配额和运维指标；
运营限流不能伪装成 A 股交易规则或静默拒绝合法委托。

## Stage 3 — 桌面应用（进行中）

Tauri actor、事件桥、暂停/恢复、存档/读档已实现。后续工作是安装包签名、自动更新与平台级 E2E。
