## WASM PAL 的独立验证

从仓库根执行以下命令。`build.sh` 的参数必须是尚不存在的目录。指定实际 Chromium 和 Playwright 路径；CPU 集合为本次样本的亲和集。

```sh
probe=packages/libos/tests/pal-browser
out=$(mktemp -d)/pal
node scripts/run-long-validation.mjs 300000 -- sh "$probe/build.sh" "$out"
node scripts/run-long-validation.mjs 300000 -- taskset -c 8,36,37,39,42,43,49,50,51,52,53,54,55,58,59,63 \
  node "$probe/run.mjs" "$out/pkg/pal_browser_contract_bg.wasm" \
  "$HOME/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome" apps/web/node_modules/@playwright/test/index.mjs
```

每个合同使用全新页面和共享内存。Linux 原有的 procfs、POSIX key、SIGABRT、stderr 管道观测继续在 Linux 执行。浏览器在对应边界检查共享根因、注册失败、退出回执丢失、诊断出口不可用、TLS 析构与栈释放顺序。故障 41 模拟首个回执丢失且备用通道可用；42 使两个回执都失败；43 使注册实例失败。浏览器不可恢复时由页面终止整个池并弃用共享域。

性能组在同一实例内交替直连和 PAL，31 对，以每对相对差的中位数判定 5% 预算。直连 spawn/join 同样经过 Control Worker、创建独立实例、执行任务、销毁 TLS 和栈，收到回执后，用裸共享字解除等待。冷队列使用一槽 sync_channel，校验每个载荷及唤醒人数；100 Desk 压测包含额外一名 Group 参与者，观测每拍末位到达。二者分别运行 64 拍。

公共门面的第 52 项将关停分开计量。独立探针的私有 std 暴露当前线程 parker 的真实等待字地址。Chromium 测试入口用 V8 的 AtomicsNumWaitersForTesting 只读观察：已阻塞组须在两个不同等待字上各看到一个 waiter；未阻塞组须看到两个零，且两名接收者在发送完停机消息后才获准进入收件。两组都从发布停机前计时至收到两名接收者的退出回执，线程 join 在计时窗外。每臂每对平均 16 次独立关停，原始纳秒值随收据输出。该测试专用 intrinsic 只在本地 Chromium 合同运行器开启。

### 宿主接线

`wasm-pal-host` 启用冷路径宿主 ABI，`pal-probe` 另启用独立验证导出。RawThread 的闭包和完成槽始终在同一份共享内存中，传给宿主的是由 Rust 转移一次的执行引用。适配器负责为每个逻辑任务提供新的 wasm-bindgen 实例、同一共享内存以及独立的导入环境。Worker 可以执行多项任务，成功 join 以前必须完成 std TLS 析构和实例栈回收。池使用独立的 Control Worker，达到并发需求时扩池，空闲溢出 Worker 在 1 秒后回收。

宿主必须用固定工具链的受控 std，并在构建时使用 `packages/libos/tools/prepare-pal-sysroot.mjs` 准备私有副本。它先验证既有 rust-src 摘要，再为该副本导出 TLS 析构入口。普通 wasm32 std 和单独的 `__wbindgen_thread_destroy` 都无法履行用户 TLS 析构合同。创建池的页面需要处理返回的 `terminated` Promise，在故障时清理整个会话的外部使用者。不可恢复的 trap 后，不能针对状态不明的栈再执行用户析构；遗留的共享内存随失败会话释放。
