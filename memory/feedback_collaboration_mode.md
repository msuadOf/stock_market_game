---
name: collaboration-mode
description: 用户要求的协作分工模式——主 agent 只对话协调，开发全部交给 subagent；层级最深四级、禁五级，subagent 统一 step-5-preview
metadata:
  node_type: memory
  type: feedback
  originSessionId: f28cd04a-805e-42cf-b943-c0b6a1ae0d82
  modified: 2026-11-17T18:40:37.000Z
---

主 agent 保留用于和用户对话，具体开发工作用 subagent 执行。**2026-11-18 用户更新**：层级最深四级——L0 主 agent（只对话协调、只写文档与沟通脚本）→ L1/L2 主控（任务/模块拆解与派发，同样不写码）→ L3/L4 具体代码实施与测试；严禁五级及更深代理。subagent 一律使用 `step-5-preview`，思考强度按任务自选。完整规则见仓库根 [AGENTS.md](../AGENTS.md)「Agent 层级与职责分工」。

**Why:** 用户在 2026-10-06 性能优化任务中明确提出"你主agent留着和我对话用，你用subagent进行开发，subagent允许使用二级agent"。

**How to apply:** 当前协作、层级与模型规则以仓库根 [AGENTS.md](../AGENTS.md)「Agent 层级与职责分工」为准（2026-11-18 用户更新），工作流纪律见 [ROLE.md](../ROLE.md)。派生长期授权仍保留，以四级上限为准；只使用工具实际支持的 agent 类型，运行环境不允许时由主会话补派，不假称权限或绕过工具限制。分片须明确文件范围，统一编译验收，独立复核由未实施者执行；其他工作区的在途修改不可触碰。

**历史注记（不作为当前路由）:** 用户于 2026-10-08 曾选择一次性原生 Haiku 做低价值探索与机械工作、不调用 Codex Luna，架构与否定复核使用 Astra；该旧模型路由已由上述当前规范取代。相关：[[subagent-model-routing]] [[engine-perf-1000x]] [[worktree-exclusivity]]
