# AGY Carbon 简报：LibOS 作为独立中间层的架构设计咨询（2026-11-25）

所有输出用中文，专业名词与代码名保持英文。**你是创意与设计顾问**，不是复核者：请**不要**评审、打分或挑剔任何现有方案或他人的想法（包括本简报里提到的已有进展），只负责回答"如果要把目标做到最好，设计、算法、写法该怎么想"。你的最终回复就是设计文档（由主 agent 落盘）。

## 用户的目标（原话要点，2026-11-25）

LibOS 要成为一层**比较独立的中间层**，兼容并屏蔽 Native 与 WASM 两个平台的底层差异，同时提供**接近原生的性能**：

1. **Native 端：性能不能有损失。**
2. **WASM 端：要能发挥其全部性能，不能通过增加转换层，或牺牲性能来实现兼容。**

这涉及设计、创意、细节、算法、写法或改法上的问题，请你基于调研给出**架构设计方面的意见和建议**。

补充约束（来自项目，已确认）：上层引擎/server 代码保持 Native 写法（`std::thread`、`Mutex`、`Condvar`、`mpsc`、阻塞 `recv`、时钟、等待/唤醒），LibOS 之外零平台 `cfg`；浏览器 Worker 池 = 逻辑核数的预热基数，阻塞线程超出基数时按需扩池，**不许池宽封顶**；并行度高（G+N+1 个长驻线程，N 到 50/100）；不要求跨线程确定性；允许大改、不考虑兼容旧版本；错误必须结构化上报、不静默；Engine 核心运行时零 `String`；A 股语义不在本任务范围内、不得被触动。

## 你被允许做的事

1. **读取代码**：仓库根 `/data1/baiyifan/workplace/stock_market_game`（只读，不得修改任何已有文件）。可读 `packages/libos`、`packages/engine`、`apps/`、`agents/libos-server-decouple-20261122/` 下的设计与实验记录（含你此前的 `agy-carbon-greenfield-20261123.md`）。这一次**可以**参考现有代码来贴近实际，但不要被它束缚。另有两个未合并的实验 worktree 可读：`.worktree/libos-step1-skeleton-20261123/packages/libos/src/pal/`（一个 Native 端口骨架）与 `.worktree/libos-step0-spike-20261123/spikes/libos-step0/`（浏览器 Worker 池小样及测量数据）。
2. **联网拉取与查看**在线资料或开源仓库的实现（std 的 futex/Condvar/mpsc 在 wasm32+atomics 与 Linux 上的实现、wasm-bindgen、wasm_thread、Emscripten pthread、parking_lot、crossbeam、Chromium Worker 与 `Atomics.waitAsync`/`Atomics.wait` 的行为等），引用时注明来源与版本。
3. **运行小规模代码做短测或小实验**验证想法。实验产物只写到 `/data1/baiyifan/workplace/stock_market_game/.tmp/carbon-design2-20261125/`（不用 `/tmp`、`/dev/shm`；不得写别处；不得改仓库已有文件；不得做 git 写操作；不得安装全局依赖）。单个实验命令限时 60 秒以内，机器不独占，勿占满（核数用不超过 8 个线程）。Chromium/浏览器实验若需要，复用小样现成脚本，勿长时间占用。

## 已测事实（可信，可直接用；来自项目实测，非你的推断）

- Chromium 153 绑 16 核：空/共享内存 Worker 创建 16…512 个都成功；512 个约 1.25 s，每个约 2.6 MiB RSS，唤醒 512 个约 28 ms；Worker 内可 `Atomics.wait`，主线程不可。需 COOP/COEP。
- 一个阻塞在 `recv`/`cond_wait` 的线程必须独占一个 Worker，所以池只能是预热基数。
- wasm32+atomics 的 std：Mutex/Condvar/mpsc/park 基于 futex（`memory.atomic.wait32/notify`）；`Instant::now()` 在 `wasm32-unknown-unknown` 默认不可用；`thread_local!` 析构在该目标不运行；panic=abort。产品工具链：`nightly-2026-09-05` + `-Zbuild-std=core,std`，wasm-bindgen `=0.2.93`。
- 浏览器小样（非正式，机器非独占）：Worker 复用（R）下 spawn 延迟 p50 约 0.005–0.045 ms，不复用（S，每次新建/预热）约 4–64 ms；A1 并行 spawn 在高负载下有一次停滞，原因未定。
- Native 端口骨架实测（x86_64 glibc 2.43）：有 `futex_waitv` 可在两个地址上等待；`pthread_tryjoin_np` 在 musl 上可阻塞，在 glibc 上不阻塞；glibc 退出顺序是 ELF TLS 析构→POSIX key 析构→libc 收尾→内核清 tid，物理退出前存在一段不可观测窗口；Linux 上 stderr 写失败会让 `eprintln!` panic。
- 浏览器端 `Atomics.wait` 一次只等一个 typed array 位置；主线程禁止阻塞。

## 请你给出设计意见（不限于下面问题；你认为更重要的问题请直接提）

围绕"**Native 零损失 + WASM 全性能 + 无转换层**"回答：

1. **"无转换层"到底该怎么落地**：门面应该是 `std` 的同形替换（同名同签名，由 LibOS 在 WASM 上提供实现、在 Native 上直接重导出 std）、泛型静态分发、还是别的形态？在 Native 上如何保证**编译后与直接用 std 的机器码一致**（零成本重导出的具体写法与验证办法）？在 WASM 上如何避免多一层间接，并把 `memory.atomic.wait/notify`、共享内存、Worker 的全部能力直接暴露给热路径？
2. **哪些原语应该直接使用 std，哪些必须自带**：对 Mutex/Condvar/mpsc/barrier/park/channel 等，给出"Native 用 std、WASM 用 std 还是自带"的取舍依据，并提出如何在不增加层的前提下获得熔断（fault-abort）、可中断等待、有限超时等待等语义。如果"熔断可中断"与"零损失"冲突，提出消解思路（例如在边缘而不是热路径做处理、用同一个事件字、让等待天然带 epoch 等），而不只是指出冲突。
3. **线程子系统的创意解法**：Worker 池 + pthread 形态 `spawn` 的最优结构；任务交接与空闲唤醒协议；复用与不复用（TLS 污染、`thread_local!` 析构不运行、栈生命周期）的**根本解法**；扩池的宿主（Control Worker 还是主线程）；N=100 超订阅时的调度与唤醒风暴如何设计（屏障形态、spin-then-park 的自适应、每核分组唤醒等）。
4. **两阶段 tick 屏障与同步**：让 Native 和 WASM 都以接近硬件极限的方式同步的算法与数据布局（缓存行、sense-reversing/分层屏障、批量唤醒），以及哪些东西在两端能共用同一份代码、哪些必须由 LibOS 内部以零开销方式分流。
5. **时间与定时、内存/分配、延迟释放**：各自在两端的最佳做法；`Instant`、sleep、timeout 的统一与可注入测试时钟；分配器与跨线程释放对性能的影响。
6. **LibOS 自身的架构与边界**：它作为"独立中间层"的最小接口集合、crate 切分、依赖方向、feature 设计；如何让"平台差异只存在于 LibOS"成为可被静态守卫检查的不变量；Server 与 tokio/axum（仅 Native 边缘）、浏览器 postMessage 边缘的边界。
7. **证明"零开销"的方法**：怎样用微基准、汇编对比（`cargo asm`/`wasm-objdump`）、端到端测量来**可证伪**地验证"Native 无损失、LibOS 自身 ≤5%、WASM 端到端 ≤30% 差距"；预算怎么拆；最小可证伪实验清单（每个 ≤1 天）。
8. **你认为用户没想到、但会显著改变结果的创意点**：例如更好的线程模型、更好的任务/屏障形态、利用 `Atomics.waitAsync`、`SharedArrayBuffer` 布局、让 Native 与 WASM 共用同一份无锁结构等。每个创意点请给出：核心想法、预期收益、怎么用小实验验证、风险。

## 输出格式

先给**一页结论**（推荐架构一张图；最重要的三条设计决策；三个最大风险；第一个最小可证伪实验），再按 1–8 展开；每条建议标"已验证（附你的小实验日志路径）/ 来自资料（附链接与版本）/ 未确认"。不要编造 API、库源码细节或数字；引用项目实测时注明来自"已测事实"。长度不限，先结论后细节。
