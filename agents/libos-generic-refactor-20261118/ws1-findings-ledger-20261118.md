# WS1 发现台账（L0 汇总，2026-11-18 07:20）

> 汇总各方只读核查发现，作为修复派工与提交门禁的输入。
> 来源：guard_fix3 只读核查报告（06:51 落盘）、L0 本会话抽样核验、
> ws1_review_fresh 独立复核（进行中，结论到达后并入）。

## F1 · 验收命令选不中守卫用例（证据链断裂，非代码缺陷）
- `cargo test -p libos terminology_guard` 匹配测试二进制名，选出 0 个用例
  （4 个用例名为中文）。正确形式 `cargo test -p libos --test terminology_guard`。
- 「守卫 4/4 绿」结论本身成立（guard_fix3 与 L0 均以正确形式复跑通过）。
- 处置：ws1-plan.md 验收命令表已由 L0 订正（显式 `--test terminology_guard`）。
  提交前按订正形式复跑并记录。

## F2 · 守卫 `REGISTERED_RESIDUE` 死代码，残留登记名不副实（WS1 新引入 warning）
- `terminology_guard.rs:41` 常量声明后无人使用；`登记残留仍在原处未被误改`
  用例把三个名字硬编码在断言体里，与文件注释承诺的"单一清单"不符。
- ws1-impl-record 的"警告集与基线逐条相同、零新增"只覆盖 wasm32 build
  （不编译 tests/），未覆盖 test target，该 warning 当时未登记。
- 处置：派实施层修复——让 REGISTERED_RESIDUE 成为唯一残留清单（用例遍历它），
  消除 dead_code；顺带把守卫仅覆盖 packages/libos 的范围限制写进文档注释。

## F3 · "全仓库旧名清零"陈述失实（文档口径，代码本身无罪）
- 6 个旧名确实仓库级清零；`engine-clock-env` 在宿主侧约 20 处命中属**登记保留**
  （宿主文件名按计划不变）。
- 原计划自检口径与"宿主文件名不变"自相矛盾；已由 L0 订正为按名字分两类的口径。
- 附带发现：守卫 scan_all 只覆盖 packages/libos，不构成仓库级清零证明
  （计划明令禁止的"只 grep libos"假绿口径）。处置同 F2（注释显式登记范围）。

## F4 · clock.rs 注释指向不存在的文件（WS1 新引入，注释失真）
- `packages/libos/src/clock.rs:38` 注释称 glue 由
  `vite alias 'env' → apps/web/src/host/host-clock-env.ts` 提供；
  实测 alias 目标仍是 `apps/web/src/host/engine-clock-env.ts`（宿主文件名未改），
  该路径不存在。原文（HEAD）为 `engine-clock-env.ts`，改名批机械套用了新文件名。
- 注意：不能简单改回 `engine-clock-env.ts`——守卫 BANNED 清单含该字符串，
  会直接把守卫打红。正确修法是改写措辞（不点名宿主文件名，
  例如"vite alias 'env' 指向的宿主门面（其再导出本模块）"）。
- 证据：`git diff HEAD -- packages/libos/src/clock.rs`；
  `apps/web/vite.config.ts:43-45`（alias 经 ENGINE_ENV_BROWSER_URL）；
  `apps/web/config/diagnostics-glue.ts:6`。

## F5 · 本机既有失败（pristine HEAD 复现，不属本批；建议单独立账派修）
1. `apps/web/src/host/remote-restore.ts:3` TS1294：parameter property 违反
   项目自身 `erasableSyntaxOnly`——真实代码缺陷。
2. `apps/web/src/host/tauri-host.ts:815` TS2349：第 810 行已断言两个 unlisten
   非 null 否则 throw，814-815 行却仍 `release?.()`——cleanup 逻辑死代码，
   真实缺陷（需先定语义，不应由实施层单方面决定）。
3. Node 24.18 缺失（本机 25.8.2）致 7 个 web 测试文件失败——环境问题。
4. wasm-pack 本机产物不完整致 2 个脚本测试失败——环境问题。

## 状态
- ws1_review_fresh 独立复核进行中（25 分钟时间盒，约 07:29 到期）。
- 修复派工待复核结论到达后一次性派出（F2+F4 一批，均为守卫测试与注释，
  零行为变更；F5 另行排期）。
