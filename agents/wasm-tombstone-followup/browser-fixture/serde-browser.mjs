import assert from 'node:assert/strict';
import path from 'node:path';
import { symlink, unlink, access } from 'node:fs/promises';
import { chromium } from '../../../apps/web/node_modules/@playwright/test/index.mjs';
import { createServer } from '../../../apps/web/node_modules/vite/dist/node/index.js';
import viteConfig from './vite.config.mjs';
import { validateSerdeInventory, SERDE_TEST_NAMES } from './serde-contract.mjs';

const root = process.cwd();
const pkg = process.env.WASM_PKG;
if (!pkg || !path.isAbsolute(pkg)) throw new Error('WASM_PKG 必须为绝对路径');
const link = path.join(root, 'agents/wasm-tombstone-followup/browser-fixture/pkg');
let linked = false;
let browser;
let server;
const logs = [];
const tests = [];
let discovery;
let failure;
let cleanupFailure;
let sequence = 0;
function log(phase, type, detail = {}) {
  logs.push({ sequence: sequence++, phase, type, ...detail });
}
function text(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? value.message;
  try { return JSON.stringify(value); } catch (error) { return `无法序列化日志：${String(error)}；原值 ${String(value)}`; }
}
function fixturePlugin() {
  return {
    name: 'serde-browser-fixture',
    enforce: 'pre',
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/src/host/engine-control-worker.ts')) return;
      return `import worker from '/@fs${root}/agents/wasm-tombstone-followup/browser-fixture/serde-control.ts?worker&url'; export default worker;`;
    },
  };
}
async function withTimeout(promise, label, page) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} 超过 8000ms`)), 8000); }),
    ]);
  } catch (error) {
    if (page !== undefined && !page.isClosed()) {
      try {
        const body = await page.locator('body').innerText({ timeout: 1000 });
        const state = await page.evaluate(() => window.serdeFixture);
        log(label, 'timeout-state', { body, state });
      } catch (diagnosticError) { log(label, 'timeout-diagnostic-error', { message: text(diagnosticError) }); }
    }
    throw error;
  } finally { clearTimeout(timer); }
}
async function runPage(command, index) {
  const suffix = command === 'discover' ? '' : `&index=${index}`;
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(8000);
  const phase = command === 'discover' ? 'discovery' : `test:${index}`;
  const pageErrors = [];
  page.on('pageerror', error => { pageErrors.push(text(error)); log(phase, 'pageerror', { message: text(error) }); });
  page.on('console', message => log(phase, 'console', { level: message.type(), message: text(message.text()) }));
  page.on('requestfailed', request => log(phase, 'requestfailed', { url: request.url(), message: request.failure()?.errorText }));
  page.on('worker', worker => {
    log(phase, 'worker-created', { url: worker.url() });
    worker.on('close', () => log(phase, 'worker-closed', { url: worker.url() }));
  });
  try {
    const response = await page.goto(`${server.resolvedUrls.local[0]}@fs${path.join(root, 'agents/wasm-tombstone-followup/browser-fixture/serde.html')}?command=${command}${suffix}`);
    if (response === null || !response.ok()) throw new Error(`serde 页面加载失败：HTTP ${String(response?.status())}`);
    assert.equal(await page.evaluate(() => crossOriginIsolated), true, 'Chromium 必须启用 COOP/COEP 隔离');
    const result = await withTimeout(page.evaluate(() => window.serdeFixtureDone), `${phase} 完成`, page);
    const state = await page.evaluate(() => ({ result: window.serdeFixture.result, events: window.serdeFixture.events, failure: window.serdeFixture.failure }));
    if (state.failure !== undefined) throw new Error(`${phase} 页面报告失败：${text(state.failure)}`);
    if (state.result === undefined) throw new Error(`${phase} 页面缺少结果`);
    assert.deepEqual(pageErrors, [], `${phase} 不得出现 page error`);
    assert.equal(state.events.some(event => event?.type === 'nativeError'), false, `${phase} 不得出现 Worker error`);
    const release = state.result.release;
    assert.equal(release?.kind, 'released', `${phase} final release 必须为 released`);
    assert.equal(release.growthStopped, true);
    assert.equal(release.referencesDropped, true);
    log(phase, 'complete', { result });
    return state;
  } finally {
    if (!page.isClosed()) await page.close();
    await page.context().close();
  }
}
try {
  await access(path.join(pkg, 'web_wasm.js'));
  await access(path.join(pkg, 'web_wasm_bg.wasm'));
  await symlink(pkg, link, 'dir');
  linked = true;
  server = await createServer({
    ...viteConfig,
    configFile: false,
    plugins: [fixturePlugin(), ...(viteConfig.plugins ?? [])],
    root: path.join(root, 'apps/web'),
    server: { ...viteConfig.server, host: '127.0.0.1', port: 0, fs: { allow: [root, pkg] } },
  });
  await server.listen();
  browser = await chromium.launch({ headless: true });
  log('runner', 'ready', { pkg, concurrency: 1 });
  const found = await runPage('discover');
  const names = validateSerdeInventory(found.result.count, found.result.names);
  discovery = { count: found.result.count, names, release: found.result.release };
  for (let index = 0; index < names.length; index++) {
    const state = await runPage('run', index);
    assert.equal(state.result.index, index, `测试 ${index} 返回 index 不匹配`);
    assert.equal(state.result.name, names[index], `测试 ${index} 返回 name 不匹配`);
    assert.equal(state.result.status, 'pass', `Rust js_serde 测试失败：${names[index]}：${text(state.result.error)}`);
    tests.push({ index, name: names[index], status: state.result.status, release: state.result.release });
  }
  assert.deepEqual(tests.map(test => test.name), SERDE_TEST_NAMES, '必须逐条执行原七个 Rust js_serde wasm 测试');
} catch (error) {
  failure = error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : { message: text(error) };
  process.exitCode = 1;
} finally {
  const steps = [
    ['browser.close', () => browser === undefined ? undefined : browser.close()],
    ['server.close', () => server === undefined ? undefined : server.close()],
    ['unlink WASM pkg', () => linked ? unlink(link) : undefined],
  ];
  for (const [label, action] of steps) {
    try { await action(); }
    catch (error) {
      cleanupFailure ??= { step: label, message: text(error) };
      process.exitCode = 1;
    }
  }
}
console.log(JSON.stringify({ ok: failure === undefined && cleanupFailure === undefined, expectedTests: SERDE_TEST_NAMES,
  discovery, tests, failure, cleanupFailure, logs }, null, 2));
if (failure !== undefined || cleanupFailure !== undefined) process.exitCode = 1;
