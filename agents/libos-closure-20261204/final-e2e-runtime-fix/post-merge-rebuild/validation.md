# 合并后产品 WASM/dist 重建与 E2E 验证

- 日期：2026-12-07
- 分支：`dev`
- HEAD：`88fb8943f204ef39faf93289f69e065938c35f05`
- 范围：仅重建当前 dev 的产品 WASM/dist，并运行指定 quick-load 与新游戏 E2E。
- 源码修改：无；工作树与暂存区 tracked diff 均为空。
- 结果：**PASS**。构建退出码 `0`；quick-load `2/2` 通过；新游戏 `1/1` 通过。
- 重试：0 次。构建或 E2E 均未失败，因此没有触发停止规则。

## 1. 环境与重建前状态

- Node：`v24.18.0`，来自 `/tmp/node-v24.18.0-linux-x64/bin`。
- pnpm：`11.19.0`，通过同一 Node 目录下的 Corepack 调用。
- 可用 CPU：`128`；构建显式使用 `--jobs 8`。
- 重建前 `apps/web/wasm-pkg` 文件时间戳为 `2026-11-22`。
- 完整环境、Git 状态与旧制品哈希：`01-preflight.log`。

## 2. 产品 WASM/dist 重建

工作目录：仓库根目录。

```bash
PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH \
  /tmp/node-v24.18.0-linux-x64/bin/node scripts/run-long-validation.mjs 300000 -- \
  /tmp/node-v24.18.0-linux-x64/bin/node scripts/frontend-build.mjs --jobs 8 --package-manager pnpm
```

- 进程外 supervisor：`300000ms`。
- 开始：`2026-12-07T05:17:08+08:00`。
- 结束：`2026-12-07T05:21:52+08:00`。
- 耗时：`264s`。
- 退出码：`0`。
- 结果：WASM 编译、wasm-bindgen、wasm-opt、release WASM 校验、TypeScript、Vite 构建及 dist WASM 校验均成功。
- 日志：`02-frontend-rebuild.log`。
- 产物证据：`03-post-rebuild-artifacts.log`。
- `apps/web/wasm-pkg/web_wasm_bg.wasm` 与 `apps/web/dist/assets/web_wasm_bg-Bmg5UOC5.wasm` 的 `cmp` 退出码为 `0`。
- 两者 SHA-256：`50382c955579015db76164a0788877f7d2d018a0c43e112eede56de39790f96b`。

## 3. quick-load-barrier E2E

工作目录：`apps/web`。

```bash
PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH \
  /tmp/node-v24.18.0-linux-x64/bin/node ../../scripts/run-long-validation.mjs 300000 -- \
  pnpm exec playwright test e2e/quick-load-barrier.spec.ts --workers=2
```

- 进程外 supervisor：`300000ms`；workers：`2`。
- 退出码：`0`。
- 结果：`2 passed (25.9s)`。
- 日志：`04-quick-load-barrier.log`。

## 4. 新游戏 E2E

工作目录：`apps/web`。

```bash
PATH=/tmp/node-v24.18.0-linux-x64/bin:$PATH \
  /tmp/node-v24.18.0-linux-x64/bin/node ../../scripts/run-long-validation.mjs 300000 -- \
  pnpm exec playwright test e2e/company-information.spec.ts -g "新游戏默认 2030" --workers=1
```

- 进程外 supervisor：`300000ms`；workers：`1`。
- 退出码：`0`。
- 结果：`1 passed (20.1s)`。
- 日志：`05-new-game-e2e.log`。

## 5. 最终 Git 检查

- HEAD 仍为 `88fb8943f204ef39faf93289f69e065938c35f05`。
- `git diff --name-only`：空。
- `git diff --cached --name-only`：空。
- `git status --short --untracked-files=no`：空。
- `git diff --check` 退出码：`0`。
- 日志：`06-final-git-check.log`。

## 结论

本次指定的合并后运行时修复门禁通过，旧 `wasm-bindgen initSync` 胶水不兼容问题已通过重建当前 dev 制品消除。就可推送性而言，**本次门禁可放行**；该结论不替代完整回归、性能门禁或其他已知红门的独立验收。
