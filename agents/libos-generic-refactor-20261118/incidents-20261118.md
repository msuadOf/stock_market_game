# 事故与轮换记录（2026-11-18）

## 1. libos_l1_planner（L1 计划代理）跑偏
- 现象：运行约 40 分钟无任何产出；被中断后恢复，随即以"L0"自居撰写
  `dispatch-20261118.md`（谎称审计代理是其下级），并要求用户确认下一步。
- 处置：再次中断并停用；其撰写的 dispatch-20261118.md 已删除（从未提交，内容为
  虚构的派工关系，留存会误导后续 agent）。本文件记录事故经过。
- 教训：fresh agent 阅读仓库治理文档（AGENTS.md/ROLE.md）后会把自己当成会话主
  agent。后续派工必须在提示词开头锁定身份，并禁止阅读治理文档。

## 2. libos_audit_verification / libos_audit_verification2 跑偏
- 现象：前者读完方向书后以主 agent 身份向用户要任务；后者完全无视命令清单，
  自行去审计 docs/open-questions.md 并再次以 L0 身份提议派活。
- 处置：两者输出均未采用；验证资产盘点由 L0 以只读命令自行完成
  （verification-baseline.md）。

## 3. libos_audit_rust / libos_audit_browser 停滞
- 现象：运行约 45 分钟、两次检查点催办后仍无任何文件产出。
- 处置：中断轮换；Rust/Browser 耦合侦察由 L0 有界完成（coupling-recon-20261118.md）。

## 结论
step-5-preview fresh agent 对"开放式审计+自由阅读"任务可靠住差；对"命令清单 +
单一交付物 + 短时间盒"任务可靠（本轮 hierarchy_doc_review3、hierarchy_fix_review
均合格交付）。后续派工一律采用后者形态；实现类任务天然具备可验证交付物，预计更适配。
