# native-wrapper fixture 修复独立复核

日期：2026-12-04
复核者：独立复核 agent（未参与实施）
被审 worktree：`.worktree/libos-native-wrapper-fixture-20261204`
基线 commit：`388f7f8bdbd6a88b83d06768efd438ae9330df3f`

## 结论

通过独立复核，未发现必须修复项。该改动是最小的测试 fixture 修复，并同步加强了既有参数断言；未修改 wrapper 或业务代码。红测失败原因、追加断言失败原因、绿测结果及完整测试基线均可核对，当前独立复跑也为 6/6 通过。**可以合并。**

## 必须修

无。

## 建议修

无阻塞性建议。若主控原先的验收要求确实包含 46 个测试，应在基线清单或任务范围中单独澄清；当前 `scripts/wasm-panic/` 实际只有 3 个测试文件、6 个测试，不能把 46/46 作为本 diff 的通过条件，也不应为了凑数添加无关测试。

## 可接受

1. **`mkdir` 是最小 fixture 修复。** wrapper 在 `rustc-wrapper.rs:29-30` 对 `WASM_PANIC_SYSROOT` 执行 `canonicalize`，原测试只构造路径但未创建目录。补上 `await mkdir(sysroot)` 直接满足 wrapper 的既有前置条件，没有放宽 wrapper 校验，也没有改变产品行为。
2. **未修改 wrapper。** `git diff --name-only` 仅列出 `scripts/wasm-panic/native-wrapper.test.mjs`；`rustc-wrapper.rs` 不在 diff 中。其余未跟踪内容为实施证据目录。
3. **新增 `--remap-path-prefix` 断言是加强而非弱化。** 新断言仍使用完整数组的 `deepEqual`，精确校验首个参数为 `--remap-path-prefix=${sysroot}=/rust/libos-sysroot`，其后继续精确校验原有 `--sysroot`、特殊字符和空参数；既未删除也未模糊任何原断言，还固定了 wrapper 的实际参数顺序。
4. **红测确实因目录缺失失败。** `red-test.log` 显示退出码 1、0/1 通过，失败位于状态断言，stderr 为 `rustc wrapper: 无法解析私有 sysroot：No such file or directory (os error 2)`；这与 fixture 未创建目录的根因一致。
5. **追加失败证明断言修正必要。** `fixture-created-assertion-failure.log` 显示创建目录后，唯一差异是实际输出多出 wrapper 已实现的 `--remap-path-prefix` 参数；随后补充精确期望值，没有修改 wrapper 来迎合测试。
6. **绿测与完整基线成立。** 实施证据 `green-test.log` 为 1/1，通过；`full-wasm-panic-test.log` 为 6/6，0 失败、0 跳过。复核者独立复跑聚焦测试为 1/1，独立复跑 `scripts/wasm-panic/*.test.mjs` 为 6/6（1126.774776ms）。
7. **范围与领域语义。** 改动仅涉及 Node 测试 fixture 和断言，不触及交易制度、engine、web、server、desktop 或存档/API 契约，对大 A 业务语义无影响。

## 验证

复核者执行：

```sh
node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/wasm-panic/native-wrapper.test.mjs
# tests 1, pass 1, fail 0

node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/wasm-panic/*.test.mjs
# tests 6, pass 6, fail 0, cancelled 0, skipped 0
```

同时执行 `git diff --check`，无输出；`git status --short` 显示仅目标测试文件被修改，另有未跟踪的 `agents/libos-closure-20261204/` 证据目录。

## 合并判断

**可否合并：可以。** 无需修改 wrapper，无需补充本 diff 的阻塞测试。
