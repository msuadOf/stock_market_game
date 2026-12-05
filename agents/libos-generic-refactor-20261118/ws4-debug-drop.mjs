// WS4 诊断夹具：复现 deferred-drop 页面，打印被 AggregateError 吞掉的原始错误。
import { chromium } from '../../apps/web/node_modules/@playwright/test/index.mjs';
import { spawn } from 'node:child_process';
import { symlink, unlink } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const pkg = process.env.WASM_PKG;
if (!pkg || !path.isAbsolute(pkg)) throw new Error('WASM_PKG 必须为绝对路径');
const link = 'agents/wasm-tombstone-followup/browser-fixture/pkg';
await symlink(pkg, link, 'dir');
const server = spawn(process.execPath, ['apps/web/node_modules/vite/bin/vite.js', '--config', 'agents/wasm-tombstone-followup/browser-fixture/vite.config.mjs', '--port', '4179', '--strictPort'], { stdio: 'inherit' });
const serverExit = new Promise(resolve => server.once('exit', resolve));
let browser;
try {
  const deadline = Date.now() + 20000;
  while (true) {
    try { const response = await fetch('http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/'); if (response.ok) break; }
    catch (error) { if (Date.now() >= deadline) throw error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error('PAGEERROR', error.name, error.message, JSON.stringify(error.errors?.map(item => ({ name: item?.name, message: item?.message, stack: item?.stack })), null, 2)));
  page.on('console', message => console.error('CONSOLE', message.type(), message.text().slice(0, 2000)));
  await page.addInitScript(() => {
    window.__captured = [];
    window.addEventListener('error', event => {
      const error = event.error;
      window.__captured.push({ kind: 'error', name: error?.name, message: String(error?.message),
        errors: error?.errors?.map(item => ({ name: item?.name, message: String(item?.message), stack: item?.stack })) });
    });
    window.addEventListener('unhandledrejection', event => {
      window.__captured.push({ kind: 'unhandledrejection', reason: String(event.reason), stack: event.reason?.stack });
    });
  });
  await page.goto('http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/?fixture=deferred-drop&mode=0&pending=0');
  await page.waitForTimeout(6000);
  const state = await page.evaluate(() => ({ captured: window.__captured, results: window.results }));
  console.log('STATE', JSON.stringify(state, null, 2).slice(0, 8000));
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM'); await serverExit; await unlink(link);
}
