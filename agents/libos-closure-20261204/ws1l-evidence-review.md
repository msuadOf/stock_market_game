# WS1l unwind 证据修复独立复核（2026-12-04）

## 结论

**通过，未发现必须修问题。** `unwind-direct-bindgen.log` / `.exit` / `.json` 已形成可复核的 direct bindgen 证据链：最终成功命令、输入 WASM SHA-256、四项输出 SHA-256、退出码及起止时间相互一致；WASM/JS 输出与 `artifacts.json` 的 unwind 记录逐字节一致。`report.md` 已明确区分失败的 wasm-pack 尝试与成功的独立 bindgen 步骤，不再保留“成功段追加到同一日志、unwind-build 最终 exit 0”的矛盾表述。既有 `unwind-build.log` 的行数、mtime 和失败结尾与上一轮独立复核记录一致，未发现修改迹象。

复核者未参与 WS1l 实施。本次仅生成本报告，未修改实现、测试、既有日志、JSON、退出码或制品。

## 必须修

无。上一轮复核的 B1（unwind 构建成功证据与报告、日志不一致）已关闭。

## 建议修

### S1. 复核完成后补充报告交叉引用

`ws1l/report.md:7、57` 仍保留“独立复核尚未执行”的历史状态。本次复核已完成，建议后续在该报告追加本复核文件引用，避免读者把历史陈述理解为当前门禁状态。这不影响本次证据修复的真实性，也不是合并阻塞。

## 可接受

### 1. direct bindgen 命令、版本、时间和退出码一致

最终成功段记录：

- 工具：`wasm-bindgen 0.2.122`，与 `unwind-bindgen-version.log` 一致。
- 命令：`wasm-bindgen .tmp/ws1l-unwind-target2/wasm32-unknown-unknown/release/web_wasm.wasm --target web --typescript --keep-lld-exports --out-dir .tmp/ws1l-unwind-direct-bindgen`。
- 开始：`2026-12-05T03:50:27,931888347+08:00`。
- 结束：`2026-12-05T03:50:47,368397798+08:00`，日志耗时 `19.436529s`。
- 退出码：日志和 JSON 均为 `0`；`.exit` 内容为 `0`，mtime 为 `03:50:47.435334116 +0800`，与命令结束后写入退出码的时间关系合理。
- `.json` mtime 为 `03:51:02.441286830 +0800`，晚于命令结束，符合随后追加 `artifacts.json` 比较结果的时间关系。

日志还保留了此前的 orchestration timeout 和未带 `--keep-lld-exports` 的尝试，均明确标注为先前尝试；JSON 只描述最终成功调用，没有把早期失败输出冒充最终结果。

### 2. 输入和输出 SHA-256 实测一致

| 对象 | 实测 SHA-256 | 核对结果 |
|---|---|---|
| 输入 target WASM | `143fb99d9e261b2ed393c7377aba37492bf860de260ffd6e46aa49a8b6d958d6` | 与日志、JSON 一致 |
| 输出 `web_wasm_bg.wasm` | `c2d3f91d420a544b7e36b246f98a589bf03351569a4638509dd4c915ba00f6c7` | 与 JSON、`artifacts.json`、既有 unwind 包一致 |
| 输出 `web_wasm.js` | `25c5ed25697f2d88191c98a6aff5c46ecb733109899bef8233d22f6eca6a9105` | 与 JSON、`artifacts.json`、既有 unwind 包一致 |
| 输出 `web_wasm.d.ts` | `3c10df4590a6d3b8c9cd650d226f2a32c141a5fb1fb9009151b70f4d6c0b7938` | 与 JSON、既有 unwind 包一致；`artifacts.json` 未记录此项 |
| 输出 `web_wasm_bg.wasm.d.ts` | `7d396925230c3a3ea4904c8fb9af0addb8c10603a47d0b0d12e5b9a9ecf81288` | 与 JSON、既有 unwind 包一致；`artifacts.json` 未记录此项 |

JSON 中 `allArtifactsJsonRecordedOutputsMatch: true` 和 `artifactComparison` 的 `matches: true` 与实测结果一致。`artifacts.json` 的 unwind WASM/JS 时间仍为既有制品的 `03:36:58 +0800`，早于本次 direct bindgen；两者内容相同，因此“复现既有制品”而非“生成更晚的新制品”的表述准确。

### 3. 报告如实区分失败与成功

`report.md:50` 现在明确写出：

- `unwind-build.log` 只记录失败的 wasm-pack 尝试；
- Rust 编译完成后，wasm-pack 在安装 wasm-bindgen 阶段触发 deadline；
- 原日志结尾是 `wasm-pack exited SIGKILL` 和 `bounded command exited with 1`；
- 成功包装由独立的 `unwind-direct-bindgen.log` / `.exit` / `.json` 证明；
- 成功命令使用 `--keep-lld-exports`，exit 0，输出与既有制品一致。

实际 `unwind-build.log` 共 582 行，结尾与上述描述完全一致。报告中不再出现“成功段追加到同一日志”或把该失败日志称为最终 exit 0 的表述。

### 4. 既有原始日志未被发现修改

- `unwind-build.log`：582 行，mtime `2026-12-05 03:36:19.229225620 +0800`，当前 SHA-256 `8def69db23ded422a893d7b634c3918e58b4908de88be0937f35f6792fa2ab1d`。
- 上一轮独立复核 `ws1l-review.md:25-26` 已记录同一日志为 582 行、mtime `03:36:19 +0800`，且结尾为相同失败信息。
- `unwind-build.exit` mtime 仍为 `03:36:59.937343137 +0800`，与上一轮记录的 `03:36:59` 一致。

由于该目录当前整体未被 Git 跟踪，无法用 Git 历史做密码学意义上的“从未修改”证明；但当前内容、时间属性与修复前独立复核证据吻合，未发现原始日志被改写的迹象。

### 5. 范围与语义

本次证据修复不涉及 PAL 行为、engine、交易规则、存档或 API 契约，不改变大 A 语义。修复方式保留了失败原始日志，并新增独立成功证据，没有静默覆盖或伪造构建结果，符合防御式编程和诚实汇报要求。

## 本次验证

- 使用 `stat`、`sha256sum`、`wc`、`cat`/文件读取完成只读核对。
- 直接读取并解析 `unwind-direct-bindgen.json`、`artifacts.json`，核对命令、时间、退出码及全部 SHA 字段。
- 对实际输入 WASM、四项 direct bindgen 输出及既有 unwind 包中的对应四项文件执行 `sha256sum`，全部与记录一致。
- 核对 `report.md` 与 `unwind-build.log` 尾部，并对照上一轮独立复核记录确认失败表述和原始日志状态。

## 可否合并

**可以合并本次证据修复。** B1 已关闭，未发现必须修问题。S1 可在后续报告收尾时补充；本结论不扩大为对工作区其他无关改动的合并批准。
