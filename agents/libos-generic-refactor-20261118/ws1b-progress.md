# WS1b 实施进度（2026-11-18）

> 实施代理身份登记：本代理经框架注册为 `/root/libos_ws1b_impl/ws1b_impl2`（嵌套在已停滞的
> `/root/libos_ws1b_impl` 名下，系 L0 已登记的协作工具路径解析异常；不影响本自洽任务书执行）。

## 07:40 启动
- 已完整读取派工单 ws1b-plan.md（217 行）。
- 下一步：读取全部待改文件（libos 三 TS 文件 + Rust + 宿主同步清单）。
- 尚未做任何改动。

## 08:05 绿步完成，进入验收
- libos：3 个 TS 文件 git mv + 符号/wire/角色/注释改名；Rust wasm_tombstone.rs 与
  thread_facade.rs 注释；术语守卫重写（F2 修复 + WS1b 名单 + 1 个新落盘用例，共 5 例）。
- 宿主：29 个文件全局同步 + 3 个 shim/适配器显式改写；收回 1 处越界
  （engine-control-owner.ts workerEventFailure 的角色类型是宿主自产 where 标签），
  补齐 1 处遗漏（facade-thread-binding.test.ts fixture 默认角色值）。
- 范围外必要改动（待上报 L0）：apps/web-wasm/src/lib.rs 的 TombstonePrimaryLayout.engine
  → primary。它是 primary 布局 JSON 的**真正生产者**（serde 序列化给 JS），只改 TS 消费端
  会在运行期炸；属 ws1b-plan 规则 C「禁止只改一端」。
- 下一步：跑第 5 节全量验收命令。

## 08:25 完成
- 全部验收命令实测完毕，记录写入 ws1b-impl-record-20261118.md。
- 关键数字：libos 91/0 与 94/0（基线 90/93，+1 新守卫用例）；守卫 5/5；
  wasm32 与 check --all-targets 的警告集与 pristine HEAD 同构对照（后者消除 F2 死代码
  警告，其余 9 条为既有）；全量 web 338 文件 327 过/11 挂，**失败集 ⊆ 基线失败集
  （11 ⊂ 12），零新增失败**；tsc 回到基线 2 error；脚本测试 98 过/2 挂（既有）。
- 过程中发现并修复 2 个计划枚举遗漏（engine-control-client.ts、error-details.ts，
  见实施记录 §4.2）与 4 个自引入类型错误（§4.3），收回 1 处越界改名（§4.4）。
- 基线工作树 /tmp/ws1b-base 已移除；调试用临时测试文件已删除；工作区无杂物。
- 未提交（git mv 的 3 个 rename 在索引中，提交须用显式 pathspec）。
