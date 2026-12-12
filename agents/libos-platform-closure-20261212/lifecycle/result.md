# LibOS 生命周期与公开 API 实施记录

按 [PLAN.md](PLAN.md) 由当前 agent 实施和自查。未转派，未提交或推送。此前工作区已有变更保留。本次没有恢复完整回归的源码指纹或制品哈希检查。

## 实施与迁移

| 边界 | 结果 |
| --- | --- |
| Browser 关闭 | 最后一次在途提交回滚会唤醒 Control。正常关停等提交结清与 Control 回执，故障路径等待启动回滚或同一次 owner 清理。adapter 尚未载入时取消不会建立迟到的 owner。TLS 和实例清理各尝试一次，双错按顺序保留。强制终止的 Memory 终值仍为未知。 |
| 后台析构 | 两端都经 WorkerHandle::spawn_ready 建立消费者。try_defer 拒绝时交还原值。Native 延续进程级 owner，WASM 仅允许当前 owner 线程提交，正常关闭先禁止提交、排空再 join。满队列同步释放。移除了无生产者的 Submission::Inline。 |
| 线程、通道、停止 | JoinFailure::NativePanic 改为 PanicPayload。WorkerDied 和 Transport 仍独立，业务诊断的 wire 值未改。CoordinatorReceiver 去掉 Deref，调用方使用 recv_deadline、try_recv 或 try_iter。独立 WakeGroup 支持单组永久停止，ShutdownWake 复用相同的唤醒和发送端释放逻辑。World::drop 逐个 join，记录业务失败和 join 失败。 |
| 平台与宿主 | WASM 线程、等待与 ABI 接线移入 src/pal。生产池不运行旧槽巡检，拒绝槽命令。保留布局、tombstone、兼容 trampoline 及协议测试，旧 Worker 构造和回收放入 slot-workers.ts。Web 提供池宽度、模块 URL 和 last_committed_tick。直接接入 R+C 的宿主需要同时提供 poolAdapter 与 poolWidth。 |

## 测试证据

- red1.log、red-close.log、red-backend.log、red-import.log 分别记录最初关闭交错、关闭中清理失败、旧巡检残留、加载取消与错误丢失。green-import.log 为 107/107，Node 24、4 并发、case 和命令上限均为 10000ms。
- red-rust.log、red-wake.log、red-return.log 记录 API 缺口。lib-test.log 是中途的 158 项测试。consumer.log 为独立 workspace 3/3，包含真实线程唤醒、join、析构和断连。消费测试已有一个命名 warning。
- wasm.log 和 pal-build.log 使用 8 jobs。WASM 验证制品保留已有编译 warning，标题与上轮对照一致。pal.log 中 Chromium 的 PAL 39、40、26、38、50 全部通过。
- browser.log 记录独立夹具未传宽度，128 核机器预热过多导致超时。browser-2.log 记录调整期间 width 重复声明。修正后 browser-3.log 与 browser-final.log 完成全套夹具，32 条场景记录。正常、清理失败、强制终止三组 join 都通过 CDP 观察到剩余 executor 为 0。还覆盖 world-stop、watchdog、后台回收、故障和宿主终态。Vite 启动时对可选 esbuild 给出警告。
- Web tsc -b --force、oxlint --deny-warnings、cargo fmt --all -- --check、git diff --check 均退出 0。完整回归构建日志 build-final.log.gz 为 32 jobs、123 个 Rust 测试制品。执行时 Rust 与 Web 分配 96 和 32 核，脚本最多 4 文件并发。cpu-2.log 为进程抽样。编译和长验收由进程外 300000ms deadline 约束。
- execute.log.gz 首轮在 Cargo 依赖图检查中等待 package cache 锁超时，进程门禁 fixture 收到 SIGKILL。recheck.log 中门禁通过，缓存锁问题仍复现。使用独立、离线的 CARGO_HOME，复用现有 registry 和 git 缓存，recheck-2.log 为 17/17。未放宽超时或断言。

## 自查范围

本批只改变执行设施、边界协议、接线、诊断与测试。未改变交易日历、委托、撮合、计价、日结、存档或交易 API。无需引入新交易制度依据。可重试 Abort 没有置位永久停止标记。World 的正常 Drain 和 Final 仍由 engine 决定。Native 的进程级回收不提供逐会话关闭，WASM 的强制终止不提供成功释放证明。未运行远程性能 Action 或全游戏 UI E2E。

## 最终验收

第二次执行的 Rust 用例和脚本检查通过，切换 CARGO_HOME 使 workspace doctest 重新编译依赖，达到 300000ms 总上限，见 execute-2.log.gz。恢复原缓存后，依赖图测试 5/5 通过（cache-recheck.log），用 32 jobs 预编译并列出 doctest（doc-build.log）。第三次完整执行退出 0，见 execute-3.log.gz 和 cpu-3.log。

| 项目 | 结果 |
| --- | --- |
| 完整回归执行 | 135767ms，原时限内通过 |
| Rust | 123 个制品，5625 个普通用例，1 项长验收，workspace doctest 通过 |
| Web 和 scripts | Web 普通测试通过，脚本测试共 96 个文件通过 |
| 追加检查 | 整批启动后补充重复 close 和已知 tick 为 0 的两个断言，连同相关短测单独重跑 109/109 通过，见 green-final.log。之后 Web tsc 和 oxlint 均退出 0 |
| 自查 | workspace Clippy --all-targets -D warnings 通过（clippy-final.log），fmt 与 git diff --check 通过 |

WASM 制品构建后，Rust 侧另有 Native 专用的拒绝测试与实现整理、注释和等待初始化错误文案调整。真实 Chromium 使用本轮构建的 WASM 验证制品及更新后的 Browser 代码，没有单独验证最后的错误文案。可选远程性能项未运行。
