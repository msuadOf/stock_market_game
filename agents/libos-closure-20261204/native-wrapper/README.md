# native-wrapper fixture 修复记录

日期：2026-12-04

## 范围

- 修改 `scripts/wasm-panic/native-wrapper.test.mjs`。
- wrapper、PAL、engine、AGENTS、ROLE、memory 均未修改。
- 未 commit、push、stash 或 checkout。

## 红测

命令：

```sh
node scripts/run-with-deadline.mjs 10000 -- node --test --test-timeout=10000 scripts/wasm-panic/native-wrapper.test.mjs
```

结果：退出码 1，0/1 通过。失败原因为 `rustc wrapper: 无法解析私有 sysroot：No such file or directory (os error 2)`。

证据：`red-test.log`、`red-test.exit`。

## 修复

1. 从 `node:fs/promises` 导入 `mkdir`。
2. 在设置 `WASM_PANIC_SYSROOT` 前执行 `await mkdir(sysroot)`。
3. 创建目录后，测试进一步暴露既有参数断言遗漏了 wrapper 的 `--remap-path-prefix` 参数。补充该参数的精确期望值，保留其他全部断言，不改变 wrapper 行为。

该追加失败证据：`fixture-created-assertion-failure.log`、`fixture-created-assertion-failure.exit`。

## 绿测

使用同一聚焦命令：退出码 0，1/1 通过。

证据：`green-test.log`、`green-test.exit`。

## 完整测试

命令：

```sh
node scripts/run-with-deadline.mjs 10000 -- node --test --test-reporter=tap --test-timeout=10000 scripts/wasm-panic/*.test.mjs
```

旧基线结果：退出码 0，6/6 通过，0 失败，0 跳过；耗时 482.883329ms。该结果对应修复当时的 3 个测试文件，不是当前合并后清单。`full-wasm-panic-test.log`、`full-wasm-panic-test.exit` 仅作为 6/6 历史证据保留，不支持当前 8/8，不再列入当前证据哈希清单。

当前 `dev` 主仓复跑使用上述 TAP 命令：退出码 0，8/8 通过，0 失败，0 跳过；耗时 352.120426ms。当前 8/8 只引用新日志 `current-wasm-panic-8.tap.log` 与退出码文件 `current-wasm-panic-8.tap.exit`，其中记录完整命令、cwd、stdout/stderr 与退出码。该补证已加入 `../evidence-sha256.txt`，仍待独立复核，见 `../ws3-evidence-review.md`。

## 未决问题

- 旧 brief 的 46/46 是失效预期；当前验收以实际发现的 8/8 为准，不为凑数添加无关测试。
- 最初尝试完整测试时使用 300000ms deadline，被脚本按普通测试上限 10000ms 拒绝；该命令未执行测试。拒绝证据保存在 `full-deadline-rejected.log` 与 `full-deadline-rejected.exit`，随后使用 10000ms 成功运行。

## 最终改动

`final.diff` 与 `final-status.log`。`git diff --check` 通过。
