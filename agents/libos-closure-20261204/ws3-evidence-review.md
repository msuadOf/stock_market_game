# WS3/native-wrapper 证据补录独立复核

> 本文件保留原始独立复核记录。2026-12-04 证据补正已修正 R2 文档并补入当前 8/8 原始 TAP 证据；补正内容仍待未参与实施的 agent 独立复核，见文末记录。

- 日期：2026-12-04
- 复核者：未参与补录的独立 agent
- 基线：`9d9f269a037b994d7fc7656bf83956df658666ee`
- 范围：仅按 brief 复核证据清单、新补日志、Actionlint、四组 TAP 计数与文档修正；未复核完整业务 diff，不修改源码或 Git 状态。

## 结论

**证据主体有效，但文档口径修正尚未完成，暂不可提交。** 存在 2 个必须修项，均为 native-wrapper 文档仍保留旧的 6/6 或 46/46 口径。四组 TAP 计数、23 份复制日志、32 项哈希和 Actionlint v1.7.7 均核验通过；未发现新的合并阻塞性代码或证据问题。

## 必须修

1. **`agents/libos-closure-20261204/native-wrapper/README.md:45,51` 未消除旧口径。** 当前实际为 8/8，文档仍写“实际结果……6/6”及“brief 要求 46/46……需要主控确认”。应把 6/6 明确标为旧基线，把 46/46 标为失效预期，并给出当前 8/8 结果与对应证据引用，不能继续把 46/46 写成待确认的有效要求。
2. **`agents/libos-closure-20261204/native-wrapper-brief.md:15` 仍要求 46/46。** 应同步改为当前 8/8 的验收条件，并注明 46/46 失效。否则后续执行者仍可能按无效基线验收。

## 建议修

1. `evidence-sha256.txt` 是 TSV 清单而非标准 checksum 格式，直接运行 `sha256sum -c` 报“no properly formatted checksum lines found”。建议另附标准格式清单，或补充逐项校验命令；本次使用 Python 按 TSV 字段校验已全部通过。
2. WS3c 红测中的 deadline guard 用例确实以 `0 !== 1` 断言失败，但同一输出含 probe 的 `MODULE_NOT_FOUND` 等噪声。当前仍可判定是预期断言而非 import/setup 导致测试未运行；建议后续负控日志分离 probe 输出与断言输出，降低误读风险。

## 可接受

### 1. 哈希与来源工作树

自写只读解析器逐项验证 target 的 SHA-256、bytes，并将非 generated 项与 source 工作树逐字节比较：**32/32 通过，其中复制日志 23/23 字节一致，主工作区生成日志 9/9 哈希及大小通过**。清单未包含 target 自身的哈希，不构成循环问题。

### 2. 红测

- native-wrapper 两份红测均实际执行到测试断言：sysroot 缺失时为 `actual 1 / expected 0`；追加参数断言时为 `deepStrictEqual` 差一项 `--remap-path-prefix`。不是 setup/import 错误。
- ws3b 红测为 49/57 通过、8 失败，失败为缺失异常、布尔条件、字符串或数值断言。
- ws3c 红测为 5/10 通过、5 失败，失败为 workflow 正则在缺失状态下不匹配，以及 deadline guard 子进程退出码为 0 而非预期的 1。测试均被实际执行。

### 3. Actionlint v1.7.7

`ws3c/06-actionlint-rerun.log` 包含时间、cwd、git HEAD、binary 路径及 SHA-256、完整版本 stdout/stderr、配置路径及 SHA-256、配置原文、目标文件及 SHA-256、完整命令、stdout/stderr 边界和退出码。独立复跑使用同一 `/tmp/ws3c-actionlint.kyHgD4/actionlint`：

- binary SHA-256：`9f7dedb4e23f89f2922073d1a6720405b7b520d4f5832ebb96f0d55a2958886c`
- 版本：`1.7.7`，版本命令退出码 0
- 配置 SHA-256：`ea58eb22fb57459d6383654f9b0e0599d07417441b856ec53ef8e7068a4ca083`
- 目标 SHA-256：`ab0cd9110d1a786e6839b2473d9b56306b4530d66b0262352e1bae781112215e`
- 目标 workflow 复跑退出码 0，stdout/stderr 均为空；与补录日志一致。

### 4. TAP 计数与文件范围

四组日志头部均记录命令、`file_count`、HEAD、stdout/stderr 边界及退出码，解析结果如下：

| 计数 | 文件范围 | tests/pass/fail | suites | ok 行 | 结果 |
|---|---|---|---|---|---|
| 69/69 | 7 个 workflow 相关文件 | 69/69/0 | 0 | 69 | 通过 |
| 72/72 | 上述 7 文件 + performance-window | 72/72/0 | 0 | 72 | 通过 |
| 73/73 | 上述 8 文件 + collect-performance | 73/73/0 | 0 | 73 | 通过 |
| 109/109 | performance 全目录 11 文件 | 109/109/0 | 5 | 101 | 通过 |

109 组比 73 组多出的条目为 market-ui-report 的 5 个 suite 和 8 个叶子测试（合计 13），另有 runtime-sync-policy 的 23 个测试。Node 的 `# tests 109` 未把 5 个 suite 重复计入，109 = 101 个 `ok` 叶子/suite 项 + 5 个 suite 项中的 8 个额外 tests；该口径与 `market-ui-report.test.mjs` 的 5 个 describe 及其测试结构相符。报告已明确“不是 4 个文件”。

### 5. 文档修正现状

- `integration-brief.md` 已改为当前 8/8，并说明 6/6 是旧基线、46/46 失效。
- `ws3c/report.md` 已纠正为 9 个 `libos-*.test.mjs`、73/73，不再声称 4 文件。
- 上述“必须修”是本次补正前的复核状态；native-wrapper README 与 brief 现已同步修正，当前 8/8 已补主仓原始 TAP 证据，但仍待独立复核，见文末补正记录。

### 6. 范围与语义

本批证据仅涉及测试、性能工作流和文档；未见交易规则、engine、存档/API 契约变化，未发现大 A 语义漂移。本结论不替代完整 diff 的独立审查，也不构成真实性能达标证据。

## 可否提交

**暂不可提交。** 修复上述 2 个必须修文档项后，应由主控确认当前 8/8 证据引用并再次核对；就本次证据复核范围而言，其余项目可通过，未发现其他合并阻塞。

## 2026-12-04 证据补正记录（待独立复核）

- 实施者未修改源码、测试或 workflow，未执行 commit/push/stash/checkout/reset。
- 在主仓运行完整命令：`node scripts/run-with-deadline.mjs 10000 -- node --test --test-reporter=tap --test-timeout=10000 scripts/wasm-panic/*.test.mjs`。
- 原始证据：`native-wrapper/current-wasm-panic-8.tap.log` 保存完整命令、cwd、stdout/stderr 与退出码；`native-wrapper/current-wasm-panic-8.tap.exit` 保存退出码 `0`。
- TAP 结果：`tests 8`、`pass 8`、`fail 0`、`cancelled 0`、`skipped 0`、`todo 0`，退出码 0；耗时 352.120426ms。
- **R2 文档已修正**：`native-wrapper/README.md` 明确 `full-wasm-panic-test.log`、`full-wasm-panic-test.exit` 仅为 6/6 历史证据、不支持当前 8/8；当前 8/8 只引用上述新日志。`native-wrapper-brief.md` 同步注明 8/8 验收口径、6/6 旧基线与 46/46 失效。
- **8/8 已补证**：`evidence-sha256.txt` 已移除旧 `full-wasm-panic-test.log` 当前证据条目，并加入新 TAP 日志与退出码文件的 SHA-256、字节数和 mtime。
- 当前状态：上述文档修正与补证**仍待独立复核**；本记录不宣称关闭原始复核门禁，也不替代完整业务 diff 的独立审查。
