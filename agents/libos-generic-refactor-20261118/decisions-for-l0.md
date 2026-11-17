# 待决策项（2026-11-18）

## D1 · "性能相近 30%" 的口径（建议按此执行，用户可纠正）
理解为：**16 核 taskset 下，端到端 Native 与 WASM（经 LibOS）性能差距 ≤30%**，
测量负载复用 scripts/fixtures/libos-product-scenario.mjs；同时**维持既有
"封装税 ≤5%"工程线不变**（同底座直连对照，31 对 AB/BA）。两个口径分别测量、
分别判定，不互相替代。若用户本意是别的（如"相对直连 ≤30%"），以用户为准，
WS5 口径文档需相应修改。

## D2 · browser/ordered-indexeddb-write.ts 的归属
该文件是通用 IndexedDB 原子读改写（自注释"调用方决定索引和值"），但
browser/README.md 声称"宿主的 IndexedDB 不进入 LibOS"，文档与事实不一致。
建议：**保留在 libos 并修正 README**（它是自洽通用原语；移到 apps/web 会牵连
save/worker-checkpoint-repository.ts 且无收益）。

## D3 · "离开本项目可用" 的范围
建议：**同仓库 crate + 可独立消费证明**（workspace 外最小 crate cargo check、
cargo doc 无断裂、发布级文档），不拆独立 git 仓库（拆库是不可逆组织决策，
且当前无发布需求；若用户要求拆，需先确认发布通道与版本策略）。

## D4 · WS4（deferred reclamation WASM 语义对齐）的降级策略
若时间盒内无法让 WASM 端达到 Native 的 Queued/FIFO 口径：建议**显式豁免登记**
（在 docs/trading-rules.md 或对应契约文档登记"该契约 WASM 侧简化为 Inline，
附原因与影响"）并如实汇报，而非无限深挖或静默跳过。是否升级为必修，由用户定。
