# WS1 集成前最终复核

- 复核者：`step/step-5`，未参与 WS1 实施。
- 只读，不修改文件；可运行验证。
- 范围：当前主工作区中所有 WS1 业务代码、测试、夹具与 `agents/libos-closure-20261204/ws1*` 证据；排除 AGENTS/ROLE/memory、WS3 性能脚本、生成产物和其他历史文件。

## 必答问题
1. 完整 WS1 diff 是否符合大 A 语义，是否保持最小范围。
2. deferred Queued/FIFO、饱和、关闭、panic、启动失败、join lifecycle、forced abort、owner-aware panic、fatal-before-close、hard trap 合同是否一致。
3. Native/WASM 四合同与当前浏览器证据是否闭合；abort/unwind 制品是否对应当前源码。
4. 是否存在跨层语义漂移、遗漏边界测试或不必要复杂度。
5. 是否仍有合并阻塞。

## 输出
`agents/libos-closure-20261204/ws1-integration-review.md`：先结论，分必须修/建议修/可接受，最后给可否提交合并。
