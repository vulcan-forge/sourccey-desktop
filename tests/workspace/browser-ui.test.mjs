// Run after bun run build. Tests the static bundle with mocked native IPC, never real keys or packages.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { existsSync } from 'node:fs';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  try {
    const file = join(process.cwd(), 'out', pathname.endsWith('/') ? `${pathname}index.html` : pathname);
    response.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
    response.end(await readFile(file));
  } catch { response.writeHead(404); response.end('Not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const executablePath = process.env.CHROME_PATH || chromium.executablePath();
const browser = await chromium.launch({ ...(existsSync(executablePath) ? { executablePath } : { channel: process.platform === 'win32' ? 'msedge' : 'chrome' }), headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(() => {
  const state = window.__workspaceTest = { calls: [], connected: false, installed: false, installAttempts: 0 };
  const connection = () => ({ connected: true, provider: 'local', model: 'local-test', connections: [{ provider: 'local', model: 'local-test', models: [{ id: 'local-test', name: 'Local test model' }] }], tools: [] });
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => 1, unregisterCallback: () => {},
    invoke: async (command, args = {}) => {
      state.calls.push({ command, args });
      if (command === 'workspace_info') return { origin: 'http://127.0.0.1:9999', endpoint: 'ws://127.0.0.1:9999/ws', socketEndpoint: 'ws://127.0.0.1:9999/ws?token=test' };
      if (command === 'workspace_request') {
        if (args.area === 'robots') return { ok: true, data: { bridges: [] } };
        if (args.action === 'connect') { state.connected = true; return { ok: true, data: connection() }; }
        if (args.action === 'disconnect') { state.connected = false; return { ok: true, data: { connected: false } }; }
        if (args.action === 'chat') return { ok: true, data: { message: 'Hello from the test model.', tools: [] } };
        return { ok: true, data: state.connected ? connection() : { connected: false, connections: [] } };
      }
      if (command === 'list_packages') return { schemaVersion: 1, packages: [
        { id: 'lerobot', name: 'LeRobot', description: 'Calibration and teleoperation.', platforms: ['linux', 'macos', 'windows'], driver: 'lerobot', status: state.installed ? 'installed' : 'available' },
        { id: 'harness', name: 'Sourccey Harness', description: 'Harness tools.', platforms: ['linux', 'macos', 'windows'], driver: null, status: 'planned' },
        { id: 'slam', name: 'SLAM tools', description: 'Mapping tools.', platforms: ['linux', 'macos', 'windows'], driver: null, status: 'planned' },
      ] };
      if (command === 'install_package') {
        state.installAttempts++;
        if (state.installAttempts === 1) throw new Error('Test installer is offline. Retry.');
        state.installed = true;
        return;
      }
      if (command === 'desktop_setup_progress') return { running: false, status: state.installed ? 'success' : null, percent: state.installed ? 100 : 0, log: [] };
      if (command.startsWith('plugin:event|')) return 1;
      if (command === 'get_desktop_environment_settings') throw new Error('No custom settings');
      return null;
    },
  };
  class MockSocket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor() { super(); setTimeout(() => this.onopen?.(), 0); }
    send(raw) {
      const data = JSON.parse(raw);
      if (data.type === 'discover') setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'discovered', robots: [] }) }), 0);
    }
    close() { this.readyState = 3; }
  }
  window.WebSocket = MockSocket;
});
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.getByRole('button', { name: 'Discover robots', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Message your robot' }).count(), 0);
  const startup = await page.evaluate(() => window.__workspaceTest.calls.map(c => c.command));
  assert(!startup.some(c => ['setup_check', 'setup_run', 'install_package', 'desktop_update_check'].includes(c)), 'No installation or update gate on startup');
  await page.screenshot({ path: '/tmp/sourccey-workspace.png' });
  await page.getByRole('button', { name: 'Discover robots', exact: true }).click();
  await page.getByRole('heading', { name: 'No robots found' }).waitFor();
  await page.getByRole('button', { name: 'Search again' }).click();
  await page.getByRole('heading', { name: 'No robots found' }).waitFor();
  console.log('PASS first launch and empty discovery with retry');
  await page.getByRole('button', { name: 'Packages', exact: true }).click();
  const packages = page.getByRole('dialog');
  await packages.getByRole('heading', { name: 'Packages', exact: true }).waitFor();
  assert.equal(await packages.getByText('Coming soon', { exact: true }).count(), 2);
  await packages.getByRole('button', { name: 'Install', exact: true }).click();
  await packages.getByRole('alert').filter({ hasText: 'Test installer is offline' }).waitFor();
  await packages.getByRole('button', { name: 'Install', exact: true }).click();
  await packages.getByText('Installed', { exact: true }).waitFor();
  await page.screenshot({ path: '/tmp/sourccey-packages.png' });
  await packages.getByRole('button', { name: 'Close packages' }).click();
  console.log('PASS package slots, failed installation, retry, and installed state');
  await page.getByRole('button', { name: 'Add AI connection' }).click();
  await page.getByRole('combobox', { name: 'AI provider' }).selectOption('local');
  await page.getByRole('button', { name: 'Connect Local', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message your robot' }).fill('Hello');
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByText('Hello from the test model.', { exact: true }).waitFor();
  assert(await page.evaluate(() => window.__workspaceTest.calls.some(c => c.command === 'workspace_request' && c.args.action === 'chat')));
  assert.deepEqual(errors, [], 'No browser runtime errors');
  console.log('PASS native provider connection and chat');
  await page.setViewportSize({ width: 840, height: 650 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  console.log('PASS compact desktop layout');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
