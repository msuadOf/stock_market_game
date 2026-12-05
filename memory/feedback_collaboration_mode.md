---
name: collaboration-mode
description: 用户要求的协作分工模式——主 agent 只对话协调，开发全部交给 subagent；层级最深四级、禁五级
metadata:
  node_type: memory
  type: feedback
  originSessionId: f28cd04a-805e-42cf-b943-c0b6a1ae0d82
  modified: 2026-11-23T15:54:56.055Z
---

主 agent 保留用于和用户对话，具体开发工作用 subagent 执行。层级最深四级——L0 主 agent（只对话协调、只写文档与沟通脚本）→ L1/L2 主控（任务/模块拆解与派发，同样不写码）→ L3/L4 具体代码实施与测试；严禁五级及更深代理。完整规则见仓库根 [AGENTS.md](../AGENTS.md)「Agent 层级与职责分工」。

**Why:** 用户在 2026-10-06 性能优化任务中明确提出"你主agent留着和我对话用，你用subagent进行开发，subagent允许使用二级agent"。

**How to apply:** 当前协作与层级规则以仓库根 [AGENTS.md](../AGENTS.md)「Agent 层级与职责分工」为准，工作流纪律见 [ROLE.md](../ROLE.md)。派生长期授权仍保留，以四级上限为准；只使用工具实际支持的 agent 类型，运行环境不允许时由主会话补派，不假称权限或绕过工具限制。分片须明确文件范围，统一编译验收，独立复核由未实施者执行；其他工作区的在途修改不可触碰。

**权限边界：** L0~L2 不写业务/测试代码的规则不设长期例外。任务级临时授权须限定范围与期限并记录，不得写入长期 memory；需要细化或完善时交给实施 subagent。独立复核门禁照旧。

相关：[[engine-perf-1000x]] [[worktree-exclusivity]]
