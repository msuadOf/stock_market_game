# wasm-panic 8/8 证据独立复核

- 日期：2026-12-04
- 复核者：未参与补正的独立 agent
- 范围：只读核对 `native-wrapper/current-wasm-panic-8.tap.log`、`native-wrapper/current-wasm-panic-8.tap.exit`、`native-wrapper/README.md`、`native-wrapper-brief.md`、`evidence-sha256.txt`、`ws3-evidence-review.md`，并对照当前 `scripts/wasm-panic/*.test.mjs`。未修改源码、测试或 Git 状态；仅新增本复核报告。
- 说明：题面所述 `.exit` 的实际文件名为 `current-wasm-panic-8.tap.exit`。

## 结论

**通过，无必须修项。** 当前 8/8 原始 TAP 日志记录的 8 个测试名称、顺序和数量与当前 3 个 `scripts/wasm-panic/*.test.mjs` 文件完全一致；日志内退出码与独立退出码文件均为 `0`。6/6 已明确标为历史基线且不再支持当前 8/8，46/46 已明确标为失效预期；证据清单中的 33 项 SHA-256 与字节数全部通过。

## 必须修

无。

## 建议修

1. `evidence-sha256.txt` 是 TSV 清单，不是 `sha256sum -c` 可直接消费的标准格式。建议后续补充标准 checksum 清单或逐项校验命令；本次已按 TSV 字段独立校验，不影响结论。
2. 日志中的 cwd 为路径别名 `/home/baiyifan/data1/stock_market_game`，虽已核实其 realpath 与复核工作目录 `/data1/baiyifan/workplace/stock_market_game` 完全一致，仍可在后续证据中统一使用 realpath，降低人工核验歧义。

## 可接受

### 1. 8/8 与测试文件真实对应

当前 glob 实际展开为 3 个文件，共 8 个顶层 `test()`：

| 文件 | 测试数 |
|---|---:|
| `scripts/wasm-panic/native-wrapper.test.mjs` | 1 |
| `scripts/wasm-panic/patch-std.test.mjs` | 4 |
| `scripts/wasm-panic/prepare-sysroot.test.mjs` | 3 |

按文件名排序提取测试名称后，与 TAP 的 8 条 `ok` 行逐项、顺序完全匹配。日志摘要为 `tests 8 / pass 8 / fail 0 / cancelled 0 / skipped 0 / todo 0`，退出码 `0`；独立 `.exit` 文件内容为 `0\n`。日志记录的完整命令正是 `node scripts/run-with-deadline.mjs 10000 -- node --test --test-reporter=tap --test-timeout=10000 scripts/wasm-panic/*.test.mjs`，符合当前证据口径。

### 2. 历史与失效口径

`native-wrapper/README.md` 明确：旧 6/6 对应修复当时 3 个测试文件，`full-wasm-panic-test.log` 与对应退出码文件仅为历史证据，不支持当前 8/8，且不列入当前哈希清单。`native-wrapper-brief.md` 同样明确旧 46/46 预期失效，当前实际验收为 8/8。README 中的“仍待独立复核”指向此前门禁状态；本报告即该补正的独立复核结果。

### 3. 哈希

对 `evidence-sha256.txt` 的 33 条 target 逐项重算 SHA-256 并比较字节数：**33/33 通过，0 失败**。其中当前 8/8 TAP 日志为 `254ad92670049ab16e90756187daa34ead78b2828196364d50151f0e13927bc0`、1783 字节；退出码文件为 `9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa`、2 字节。清单中旧 `full-wasm-panic-test` 当前证据条目数为 0。

### 4. 范围与语义

本批仅涉及测试 fixture 修复、证据与文档，未见交易规则、engine、存档或 API 契约变化，未发现大 A 语义漂移。本复核验证现有证据的内部一致性与当前测试定义对应关系，不替代对完整业务 diff 的审查；哈希证明文件未被改动，但不能单独证明历史执行环境或排除日志伪造。

## 可否提交

**可以提交（就本次 wasm-panic 8/8 证据独立复核范围而言）。** 未发现必须修项；上述建议修不构成提交阻塞。完整业务 diff 仍按项目既有独立复核门禁处理。
