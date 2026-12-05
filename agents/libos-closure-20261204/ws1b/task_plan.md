# WS1b 实施计划（2026-12-04）

## 目标
修复 R+C 池任务 panic 的所有权分流：有 join owner 时返回本地失败且池保持健康；无人接收时才发布整池根因。覆盖 deferred consumer panic 与默认 child-death panic，并保持 public_handle_contract、PAL case 3/46/50 语义。

## 阶段
1. [x] 阅读 brief、设计修正、实现提示与相关实现；记录工作区既有改动。
2. [ ] 先改合同/夹具，构建当前源码基线并保留红态日志。
3. [ ] 最小修复 PAL/Rust panic 状态传播。
4. [ ] 重建 verification-harness WASM。
5. [ ] 重跑 deferred lifecycle、默认 run.mjs、全部 PAL 语义 case。
6. [ ] 整理证据与未决问题，核对 diff。

## 约束
- 唯一写入范围：PAL/Rust panic 路径、deferred panic 夹具与必要接线。
- 不修改 WS1c poolReady/join lifecycle 文件、engine 业务、交易规则、AGENTS/ROLE/memory。
- 不 commit/push/stash/checkout；保留所有无关工作区改动。
- 所有长验收使用进程外 300000ms deadline。

## 错误记录
| 错误 | 处理 |
|---|---|
| planning-with-files 的 session-catchup.py 路径不存在 | 不重复调用；以 brief、git status 和现有证据恢复上下文。 |
| 检查到其他 agent 正在 4179 端口运行默认夹具 | 暂缓浏览器验收，避免端口与 pkg symlink 冲突；先做独立单测和源码修改。 |
