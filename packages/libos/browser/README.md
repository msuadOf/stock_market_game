# LibOS 浏览器执行后端

这里保存 Rust `libos` WASM 后端所需的 TypeScript 执行机制。产品选择 Worker 入口、加载哪个 WASM 模块、分配多少 Memory，LibOS 管理共享槽位、启动/关闭、等待、时钟与故障观测。

| 接口 | 职责 |
| --- | --- |
| `browser-transport.ts` | 构造普通 Worker、可转交 MessageChannel、WebSocket，管理端口引用与定时器。入口代码和 wire 状态机仍由调用方选择。 |
| `host-clock-env.ts` | 每 Worker 唯一的 `env` import 绑定，提供时钟、futex、spawn 与 exit。 |
| `facade-wasm-module.ts` | 由调用者提供内存页数与隔离状态，创建共享 Memory；验证用同一份 Memory 实例化与提供清理导出。 |
| `primary-supervisor.ts` | 由调用者提供 Worker 工厂与结构化错误解析，管理同一实例的 Worker、槽代际、退出回执和排空。 |
| `facade-child-bootstrap.ts` | 装载同一 Module/Memory，验证槽位，调用 trampoline，清理 TLS/stack 后发布退出。 |
| `wasm-wait-abort.ts`、`wasm-wait-death.ts`、`wasm-tombstone.ts` | 验证与读取共享内存协议，不解释业务消息。 |
| `ordered-indexeddb-write.ts` | 通用 IndexedDB 单对象仓库的原子读改写；调用方决定索引和值。 |

Web 宿主的旧模块路径保留为重导出或很薄的装配适配器；尤其不能为裸 `env` import 构造第二份绑定。宿主的**存档内容**（schema、键命名、快照结构）、业务协议错误、前端状态、
内存配额及 WASM 文件路径不进入 LibOS。但 **IndexedDB 的通用原子读改写原语**
（`ordered-indexeddb-write.ts`）属于 LibOS：它是自洽的存储原语，不包含任何
存档 schema 或业务键名，索引与值由调用方决定。Native 不使用本目录。

`scripts/libos-browser-boundary.test.mjs` 隔离校验导入闭包、同一 `env` 绑定与共享 Memory 配置。槽状态编码、Worker 消息及回收仍由原单测与真实浏览器 fixture 验证。

## Worker 提交错误

`pal_submit(token, stack, namePtr, nameLen, errorPtr, capacity)` 成功返回 1，提交端缺失或已关闭时返回 0。
同步异常会撤销本次在途计数，并把 UTF-8 诊断写入 Rust 为本次调用提供的 512 字节缓冲区。
返回负值时，绝对值表示诊断长度，超过容量则由 Rust 标记 `truncated`。调用方只在成功时移交执行引用。
旧制品未提供缓冲区时，宿主记录原始异常并返回 0，不写共享内存。

## R+C 池的生命周期

宿主向 `createPrimarySupervisor` 传入 `poolAdapter(diagnostics)` 和 `poolWidth()`。前者返回模块 URL，后者返回预热 Worker 数量。预热宽度不限制同时运行的阻塞任务数。Web 宿主负责选定这两个值、解析应用错误并补充业务上下文。

- primary 登记共享 Memory、布局与死亡通知字。supervisor 根据模块的 `env.pal_submit` 导入选择 R+C 池。兼容槽位路径由 `slot-workers.ts` 实现。池模式不启动槽位巡检，也不接受槽位创建、终止或退出消息。
- `pal-pool.mjs` 持有 owner 和 Control Worker。Control 预热 executor 后，supervisor 才向 primary 交付提交端口。每个任务使用独立实例和 TLS。任务返回、实例清理完成、executor 退出是不同事件。
- 正常关停先由宿主停止生产、关闭后台析构并确认 primary 静止。池的 `close()` 禁止新提交，等待已认领的提交完成或回滚。Control 退出后再清理 owner。重复关闭共用同一次清理。全部角色停止后，宿主才可调用 `dispose()` 领取最终释放结果。
- 发生故障时，`terminated` 只报告异常。supervisor 撤销启动或提交权限，通过 `abort(reason)` 等待清理。Control 确认终止 executor 后才可释放 owner。若确认超时，仍尝试终止并报告错误。强制终止无法证明 Memory 已停止增长，最终释放结果为未知。
