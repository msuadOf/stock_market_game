import { chromium } from '../../../apps/web/node_modules/@playwright/test/index.mjs';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { assertDeferredReclamationContract, assertKnownDeferredObservation } from './deferred-contract.mjs';
import { assertDeferredLifecycleContract, deferredLifecycleModes } from './deferred-lifecycle-contract.mjs';
import { runJoinLifecycleContract } from './join-lifecycle-contract.mjs';
import { assertOwnerContract } from './owner-contract.mjs';
const args = process.argv.slice(2);
const strictDeferredContract = args.length === 1 && args[0] === '--deferred-contract';
const strictDeferredLifecycle = args.length === 1 && args[0] === '--deferred-lifecycle-contract';
const joinLifecycleOnly = args.length === 1 && args[0] === '--join-lifecycle-contract';
const abortContract = args.length === 1 && args[0] === '--abort-contract';
const deferredOnly = strictDeferredContract || strictDeferredLifecycle || (args.length === 1 && args[0] === '--deferred-observation');
const selectedOnly = deferredOnly || joinLifecycleOnly || abortContract;
if (args.length !== 0 && !selectedOnly) throw new Error('仅支持 --deferred-contract、--deferred-observation、--deferred-lifecycle-contract、--join-lifecycle-contract、--abort-contract 或不传参数');
const pkg = process.env.WASM_PKG;
if (!pkg || !path.isAbsolute(pkg)) throw new Error('WASM_PKG 必须指向绝对路径的验证构建目录');
const link = 'agents/wasm-tombstone-followup/browser-fixture/pkg';
await symlink(pkg, link, 'dir');
const server = spawn(process.execPath, ['apps/web/node_modules/vite/bin/vite.js','--config','agents/wasm-tombstone-followup/browser-fixture/vite.config.mjs','--port','4179','--strictPort'], {stdio:'inherit'});
const serverExit = new Promise(resolve => server.once('exit', resolve));
let browser;
try {
  const deadline = Date.now() + 5000;
  while (true) {
    try { const response = await fetch('http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/'); if (response.ok) break; }
    catch (error) { if (Date.now() >= deadline) throw error; }
    if (Date.now() >= deadline) throw new Error('Vite 启动超时');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  // R+C 池会在页面线程预检绑定所有权；验证制品的同步初始化大于 Chromium 默认 8MiB 限额。
  browser = await chromium.launch({headless:true,args:['--enable-features=WebAssemblyUnlimitedSyncCompilation']});
  if (!deferredOnly) await runJoinLifecycleContract(browser, 'http://127.0.0.1:4179/');
  for (const [mode,pending] of deferredOnly || joinLifecycleOnly ? [] : [[0,false],[1,false],[2,false],[0,true],[1,true],[2,true]]) {
    const page = await browser.newPage();
    page.on('pageerror', error => console.error('页面错误',error));
    await page.goto(`http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/?mode=${mode}&pending=${Number(pending)}`);
    try { await page.waitForFunction(() => window.results?.failure !== undefined, null, {timeout:8000}); }
    catch (error) { console.error('child-death 超时状态', JSON.stringify(await page.evaluate(() => window.results))); throw error; }
    if (!pending && mode !== 2) await page.waitForFunction(() => window.results.events.some(event => event.type === 'join-failed') && window.results.events.some(event => event.type === 'death-wake'), null, {timeout:8000});
    const result = await page.evaluate(() => window.results);
    console.log(JSON.stringify({mode,pending,...result}));
    assert.ok(result.events.some(event => event.type === 'ready'), '必须真实初始化共享 WASM');
    assert.ok(result.events.some(event => event.type === 'failure-pending'), '无人接收的死亡必须先通知 failurePending');
    assert.equal(result.failure.code, 'WASM_POOL_FATAL');
    assert.equal(result.failure.context.incomplete, true);
    const joinFailure = result.events.find(event => event.type === 'join-failed');
    assert.ok(joinFailure, '死亡观察必须返回明确 join 失败');
    if (mode === 2) {
      assert.match(joinFailure.message, /FACADE_DEAD_HARDTRAP/);
      assert.ok(!result.events.some(event => event.type === 'death-wake' && event.value === 'ok'),
        'hard trap 不得伪造 panic 唤醒');
    } else {
      assert.match(joinFailure.message, /FACADE_DEAD_PANIC/);
      const wake = result.events.find(event => event.type === 'death-wake' && event.value === 'ok' && event.word === 1);
      assert.ok(wake, 'panic 必须唤醒已入队的 death waiter');
      assert.ok(result.events.indexOf(result.events.find(event => event.type === 'failure-pending')) < result.events.indexOf(wake),
        'WASM_POOL_FATAL 必须先于 DEAD 唤醒');
    }
    await page.close();
  }
  const groups = joinLifecycleOnly || abortContract ? [] : strictDeferredLifecycle ? [['deferred-lifecycle', Object.values(deferredLifecycleModes)]] :
    deferredOnly ? [['deferred-drop', [0]]] : [
    ['world-stop', [0, 1, 2, 3, 4]],
    ['watchdog', [0, 1, 2]],
    ['watchdog-contract', [1, 2, 4, 5, 11]],
    ['deferred-drop', [0]],
    ['deferred-lifecycle', Object.values(deferredLifecycleModes)],
  ];
  for (const [fixture, modes] of groups) {
    const cases = await Promise.allSettled(modes.map(async mode => {
      const page = await browser.newPage();
      page.on('pageerror', error => console.error('合同页面错误', error));
      page.on('console', message => { if (message.type() === 'error') console.error('合同 Worker console', message.text(), message.location()); });
      page.on('response', response => { if (response.status() >= 400) console.error('合同 HTTP 错误', response.status(), response.url()); });
      try {
        const pending = fixture === 'deferred-lifecycle' && mode === deferredLifecycleModes.consumerPanic;
        await page.goto(`http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/?fixture=${fixture}&mode=${mode}&pending=${Number(pending)}`);
        try {
          await page.waitForFunction(({fixture,mode}) => window.results?.failure !== undefined ||
            window.results?.events.some(event => typeof event.type === 'string' &&
              (event.type.startsWith('verification-') || event.type === 'deferred-submissions-observed'
                || (fixture === 'deferred-lifecycle' && mode === 3 && event.type === 'childExit'))), {fixture,mode}, {timeout:8000});
        } catch (error) {
          console.error('合同超时状态', JSON.stringify(await page.evaluate(() => window.results)));
          throw error;
        }
        const evidence = await page.evaluate(() => window.results);
        console.log(JSON.stringify({fixture,mode,...evidence}));
        if (fixture === 'deferred-lifecycle') {
          assertDeferredLifecycleContract(evidence, mode);
          return;
        }
        assert.equal(evidence.failure, undefined, '正常回收/有类型的失败不得出现 supervisor fatal');
        const result = evidence.events.find(event => typeof event.type === 'string' && event.type.startsWith('verification-'));
        assert.equal(result?.type, 'verification-result', result?.message);
        assert.equal(result.children, 0);
        assert.equal(result.protocolEntries, 0);
        assert.equal(result.pendingRecovery, 0);
        if (fixture === 'deferred-drop') {
          if (deferredOnly && !strictDeferredContract) assertKnownDeferredObservation(evidence);
          else assertDeferredReclamationContract(evidence);
          return;
        }
        const [reportedMode, stage, observed, handles] = result.observation;
        assert.equal(reportedMode, mode);
        assert.equal(stage, 60, '必须从被测 Rust 路径完成所有内部断言');
        if (fixture === 'world-stop') {
          assert.equal(handles, 4);
          assert.deepEqual(result.observation.slice(4, 8), [0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff],
            'R+C WorkerHandle 不持有 arena join 槽，四个句柄必须统一报告无槽索引');
          assert.deepEqual(result.observation.slice(8, 12), [0, 1, 65536, 65537]);
          assert.equal(observed, mode === 4 ? 1 : 0);
        } else if (fixture === 'watchdog') assert.equal(observed, 2, '真实 watchdog 必须按 FIFO 收到两个消息');
      } finally {
        await page.close();
      }
    }));
    const failed = cases.filter(result => result.status === 'rejected').map(result => result.reason);
    if (failed.length > 0) throw new AggregateError(failed, `${fixture} 独立浏览器验收失败`);
  }
  for (const role of selectedOnly ? [] : ['engine','ingress']) {
    const page = await browser.newPage();
    page.on('pageerror', error => console.error('主 Worker 页面错误', error));
    page.on('console', message => console.error('主 Worker console', message.text()));
    await page.goto(`http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/primary.html?role=${role}`);
    try { await page.waitForFunction(() => window.result?.tombstone !== undefined && window.result.events.some(event => event.type === 'wake'), null, {timeout:8000}); }
    catch (error) { console.error('primary 当前状态', JSON.stringify(await page.evaluate(() => window.result))); throw error; }
    const result = await page.evaluate(() => window.result);
    console.log(JSON.stringify({role,...result}));
    assert.deepEqual(result.tombstone,{state:'live',kind:'panic',phase:0,message:'WASM_PRIMARY_TOMBSTONE_PROBE',truncated:false});
    assert.ok(result.events.some(event => event.type === 'identity-rejected'));
    assert.ok(result.events.some(event => event.type === 'wake' && event.value === 'ok' && event.word === 1));
    if (role === 'ingress') assert.ok(result.events.some(event => event.type === 'bound' && event.invalidIdentity && event.invalidAddress && event.duplicate));
    await page.close();
  }
  if (!selectedOnly || abortContract) {
    const page = await browser.newPage();
    page.on('pageerror', error => console.error('owner 页面错误',error));
    await page.goto('http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/owner.html');
    try { await page.waitForFunction(() => window.result?.events.some(event => event.type === 'fixtureOwnerTerminated'),null,{timeout:8000}); }
    catch (error) { console.error('owner 当前状态',JSON.stringify(await page.evaluate(() => window.result))); throw error; }
    const result = await page.evaluate(() => window.result);
    console.log(JSON.stringify({owner:result}));
    assertOwnerContract(result);
    await page.close();
  }
} finally { if (browser) await browser.close(); server.kill('SIGTERM'); await serverExit; await unlink(link); }
