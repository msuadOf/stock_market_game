import { chromium } from '../../../apps/web/node_modules/@playwright/test/index.mjs';
import { spawn } from 'node:child_process';
import { symlink, unlink, writeFile } from 'node:fs/promises';
import { assertChildDeathContract } from '../../wasm-tombstone-followup/browser-fixture/child-death-contract.mjs';

const pkg = process.env.WASM_PKG;
if (!pkg) throw new Error('必须提供 WASM_PKG');
const link = 'agents/wasm-tombstone-followup/browser-fixture/pkg';
await symlink(pkg, link, 'dir');
const server = spawn(process.execPath, ['apps/web/node_modules/vite/bin/vite.js', '--config', 'agents/wasm-tombstone-followup/browser-fixture/vite.config.mjs', '--port', '4179', '--strictPort'], { stdio: 'inherit' });
const serverExit = new Promise(resolve => server.once('exit', resolve));
let browser;
const records = [];
try {
  const deadline = Date.now() + 5000;
  while (true) {
    try { const response = await fetch('http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/'); if (response.ok) break; }
    catch (error) { if (Date.now() >= deadline) throw error; }
    if (Date.now() >= deadline) throw new Error('Vite 启动超时');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_BIN, args: ['--enable-features=WebAssemblyUnlimitedSyncCompilation'] });
  for (const pending of [false, true]) {
    for (const mode of [0, 1, 2]) {
      const page = await browser.newPage();
      try {
        await page.goto(`http://127.0.0.1:4179/agents/wasm-tombstone-followup/browser-fixture/?mode=${mode}&pending=${Number(pending)}`);
        await page.waitForFunction(() => window.results?.failure !== undefined, null, { timeout: 8000 });
        const result = await page.evaluate(() => window.results);
        let contract = 'pass';
        let error;
        try { assertChildDeathContract(result, mode); }
        catch (cause) { contract = 'fail'; error = String(cause); }
        const record = { mode, pending, contract, error, ...result };
        records.push(record);
        console.log(JSON.stringify(record));
      } finally { await page.close(); }
    }
  }
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  await serverExit;
  await unlink(link);
}
await writeFile(new URL('./abort-six-scenarios.json', import.meta.url), JSON.stringify(records, null, 2) + '\n');
if (records.some(record => record.contract !== 'pass')) process.exitCode = 1;
