# native-wrapper fixture 独立修复

- 实施者：`step/step-5`。
- 工作树：`.worktree/libos-native-wrapper-fixture-20261204`
- 分支：`fix/libos-native-wrapper-fixture-20261204`
- 唯一 writer 范围：`scripts/wasm-panic/native-wrapper.test.mjs` 与本工作树 `agents/libos-closure-20261204/native-wrapper/**`。

## 目标
修复既有测试 fixture：测试拼接 `独立 sysroot` 路径但未创建目录，导致 wrapper 的 `canonicalize` 显式失败。不得弱化断言或修改 wrapper 行为。

## TDD 要求
1. 先记录红测：`node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/wasm-panic/native-wrapper.test.mjs`。
2. 最小修复：导入 `mkdir` 并在使用前创建真实 sysroot 目录。
3. 记录绿测。
4. 运行完整 `scripts/wasm-panic/*.test.mjs`，当前实际验收为 8/8；旧 46/46 预期已失效。6/6 仅是修复当时 3 个测试文件的旧基线，不支持当前 8/8。
5. 证据写 `agents/libos-closure-20261204/native-wrapper/`。当前 8/8 只引用 `current-wasm-panic-8.tap.log` 与 `current-wasm-panic-8.tap.exit`；旧 `full-wasm-panic-test.log`、`full-wasm-panic-test.exit` 仅保留为 6/6 历史证据，并从当前证据哈希清单移除。

## 禁止
- 不得修改 wrapper、PAL、engine、交易规则、AGENTS/ROLE/memory。
- 不得 commit/push/stash/checkout。
