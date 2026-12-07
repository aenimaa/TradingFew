import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, '.playwright-mcp');
const cli = process.env.TRADINGFEW_PLAYWRIGHT_CLI
  ?? 'D:/Codex/tools/playwright-mcp/node_modules/@playwright/mcp/cli.js';
const url = 'http://127.0.0.1:5173/';
await mkdir(output, { recursive: true });

// Use the shared, pinned MCP CLI as this project's own stdio server with isolated Chrome sessions.
const server = spawn(process.execPath, [
  cli, '--browser=chrome', '--headless', '--isolated', '--sandbox',
  '--viewport-size=1440x950', `--output-dir=${output}`, '--snapshot-mode=none',
], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
const lines = createInterface({ input: server.stdout });
const pending = new Map();
let sequence = 0;
lines.on('line', line => {
  const response = JSON.parse(line);
  const handlers = pending.get(response.id);
  if (!handlers) return;
  pending.delete(response.id);
  clearTimeout(handlers.timeout);
  if (response.error) handlers.reject(new Error(response.error.message));
  else handlers.resolve(response.result);
});
server.on('close', code => {
  for (const { timeout, reject } of pending.values()) {
    clearTimeout(timeout);
    reject(new Error(`TradingFew's Playwright MCP exited with code ${code}.`));
  }
  pending.clear();
});

function request(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out waiting for ${method}.`));
    }, 75_000);
    pending.set(id, { resolve, reject, timeout });
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

async function call(name, args = {}) {
  const result = await request('tools/call', { name, arguments: args });
  const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
  const summary = text.split('\n### Ran Playwright code', 1)[0].trim();
  assert.ok(!result.isError && !/^### Error/m.test(text), summary);
  return summary;
}

async function createAndExport(page, { url, count, backup, screenshot }) {
  page.setDefaultTimeout(8000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('tradingfew.workspace')));
  const status = page.getByRole('status');
  const countText = () => page.locator('#drawing-count').textContent();
  const charts = page.locator('#chart');
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  page.on('console', entry => { if (entry.type() === 'error') runtimeErrors.push(entry.text()); });
  await page.goto(url);
  await charts.locator('canvas').first().waitFor();
  check(await countText() === '0', 'The creation profile must start empty.');
  await page.getByRole('textbox', { name: 'Layout' }).fill(`Recovery ${count}`);
  await page.getByRole('textbox', { name: 'Layout' }).press('Tab');

  const placements = [
    ['Zone', [[0.24, 0.38], [0.42, 0.52]]],
    ['Level', [[0.36, 0.31]]],
    ['Trend line', [[0.28, 0.65], [0.52, 0.45]]],
    ['Fibonacci', [[0.52, 0.54], [0.64, 0.25]]],
    ['Channel', [[0.49, 0.67], [0.72, 0.54], [0.61, 0.75]]],
  ];
  const box = await charts.boundingBox();
  for (const [tool, anchors] of placements) {
    await page.getByRole('button', { name: tool, exact: true }).click();
    for (const [x, y] of anchors) await page.mouse.click(box.x + x * box.width, box.y + y * box.height);
  }
  check(await countText() === '5', 'Each of the five chart tools must create an object.');
  const dragStart = (await stored()).workspace.drawings.BTCUSDT[4].anchors[2];
  await page.mouse.move(box.x + 0.61 * box.width, box.y + 0.75 * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + 0.65 * box.width, box.y + 0.81 * box.height, { steps: 4 });
  await page.mouse.up();
  const dragEnd = (await stored()).workspace.drawings.BTCUSDT[4].anchors[2];
  check(dragStart.time !== dragEnd.time && dragStart.price !== dragEnd.price, 'Chart anchor drag did not update time and price.');

  for (let index = 0; index < placements.length; index++) {
    await page.getByLabel('Drawing object').selectOption({ index: index + 1 });
    await page.getByLabel('Label', { exact: true }).fill(`BTC ${placements[index][0]}`);
    await page.getByLabel('Color', { exact: true }).fill('#62d8bd');
    await page.getByLabel('Width', { exact: true }).fill('3');
    await page.getByLabel('Stroke', { exact: true }).selectOption('dashed');
    await page.getByLabel('Anchor 1 price', { exact: true }).fill(String(57_000 + index * 80));
    await page.getByRole('button', { name: 'Save drawing' }).click();
  }
  await page.getByRole('button', { name: /XAUUSD/ }).click();
  check(await countText() === '0', 'BTC drawings leaked into the gold chart.');
  check(await page.getByRole('button', { name: '1W' }).getAttribute('aria-pressed') === 'true', 'Gold should start in 1W.');
  await page.getByRole('button', { name: 'Level', exact: true }).click();
  await page.mouse.click(box.x + 0.35 * box.width, box.y + 0.40 * box.height);
  await page.getByLabel('Label', { exact: true }).fill('Gold level');
  await page.getByRole('button', { name: 'Save drawing' }).click();
  await page.getByRole('button', { name: /BTCUSDT/ }).click();
  check(await countText() === '5', 'Bitcoin needs its own drawing set after market switching.');

  const input = page.getByLabel('Workspace backup file', { exact: true });
  const data = await stored();
  const drawings = data.workspace.drawings.BTCUSDT;
  // Seed the remaining synthetic objects through Restore and cross the limit by creating one more on the chart.
  for (let index = 5; index < count - 1; index++) {
    const drawing = structuredClone(drawings[index % 5]);
    drawing.id = `fixture-${index}`;
    drawing.label = `Synthetic ${index}`;
    drawing.anchors = drawing.anchors.map(anchor => ({ ...anchor, price: anchor.price + index * 3 }));
    drawings.push(drawing);
  }
  await input.setInputFiles({
    name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  await status.filter({ hasText: 'Workspace backup restored.' }).waitFor();
  check(await countText() === String(count - 1), 'The seeded drawing count was incorrect.');
  await page.getByRole('button', { name: 'Level', exact: true }).click();
  await page.mouse.click(box.x + 0.4 * box.width, box.y + 0.4 * box.height);
  check(await countText() === String(count), `Chart did not reach ${count} drawings.`);
  await page.getByLabel('Label', { exact: true }).fill(`Editable ${count}`);
  await page.getByRole('button', { name: 'Save drawing' }).click();

  for (const mode of ['Daily', 'Weekly', 'Chart timeframe']) {
    await page.getByLabel('Calculate on').selectOption({ label: mode });
    await page.getByLabel('Length 1', { exact: true }).fill('21');
    await page.getByLabel('Smoothing days').fill('5');
    await page.getByRole('button', { name: 'Apply' }).click();
    const expectedMode = { Daily: 'D', Weekly: 'W', 'Chart timeframe': 'chart' }[mode];
    check((await stored()).workspace.averages.mode === expectedMode, `Could not select ${mode}.`);
  }
  await page.getByRole('button', { name: '1W', exact: true }).click();
  await page.getByRole('button', { name: '1D', exact: true }).click();
  await page.getByRole('button', { name: /XAUUSD/ }).click();
  check(await countText() === '1', 'Gold drawings must stay separate after adding more Bitcoin drawings.');
  await page.getByRole('button', { name: /BTCUSDT/ }).click();
  const before = await stored();
  await page.reload();
  check(await countText() === String(count), 'Drawing count changed after reload.');
  check(JSON.stringify(await stored()) === JSON.stringify(before), 'Persisted contents changed after reload.');
  check(await page.getByLabel('Smoothing days').inputValue() === '5', 'Smoothing was not restored after reload.');
  await page.getByLabel('Drawing object').selectOption({ label: 'BTC Trend line' });
  check(await page.getByLabel('Anchor 1 price', { exact: true }).inputValue() === '57160', 'Reloaded anchor did not match.');
  check(await page.getByLabel('Color', { exact: true }).inputValue() === '#62d8bd', 'Reloaded style did not match.');
  const expectedDate = new Date(before.workspace.drawings.BTCUSDT[2].anchors[0].time * 1000).toISOString().slice(0, 10);
  check(await page.getByLabel('Anchor 1 date', { exact: true }).inputValue() === expectedDate, 'Reloaded date did not match.');
  await input.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await status.filter({ hasText: 'Restore failed.' }).waitFor();
  check(JSON.stringify(await stored()) === JSON.stringify(before), 'Malformed restore replaced saved data.');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export backup' }).click();
  await (await downloading).saveAs(backup);
  if (screenshot) await page.screenshot({ path: screenshot });
  check(runtimeErrors.length === 0, runtimeErrors.join('\n'));
  return `Created ${count} drawings, edited all five tool types, dragged a channel anchor, reloaded, and exported.`;
}

async function restoreFresh(page, { url, count, backup, backupData }) {
  page.setDefaultTimeout(8000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('tradingfew.workspace')));
  const countText = () => page.locator('#drawing-count').textContent();
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  page.on('console', entry => { if (entry.type() === 'error') runtimeErrors.push(entry.text()); });
  await page.goto(url);
  await page.locator('#chart canvas').first().waitFor();
  check(await countText() === '0' && await stored() === null, 'The restore profile already has workspace data.');
  await page.getByLabel('Workspace backup file').setInputFiles(backup);
  await page.getByRole('status').filter({ hasText: 'Workspace backup restored.' }).waitFor();
  check(await countText() === String(count), 'The restored drawing count was incorrect.');
  const restored = await stored();
  check(JSON.stringify(restored) === JSON.stringify(backupData), 'Backup lost drawing attributes or settings.');
  await page.getByLabel('Drawing object').selectOption({ label: `Editable ${count}` });
  await page.getByLabel('Anchor 1 date', { exact: true }).fill('2026-09-11');
  await page.getByLabel('Anchor 1 price', { exact: true }).fill('58999');
  await page.getByLabel('Color', { exact: true }).fill('#8ca9ff');
  await page.getByRole('button', { name: 'Save drawing' }).click();
  await page.getByRole('button', { name: /XAUUSD/ }).click();
  check(await countText() === '1', 'Restored gold drawings are not isolated.');
  check(JSON.stringify((await stored()).workspace.drawings.XAUUSD) === JSON.stringify(backupData.workspace.drawings.XAUUSD),
    'Editing Bitcoin altered gold drawing data.');
  await page.getByRole('button', { name: /BTCUSDT/ }).click();
  await page.reload();
  await page.getByLabel('Drawing object').selectOption({ label: `Editable ${count}` });
  check(await page.getByLabel('Anchor 1 price', { exact: true }).inputValue() === '58999', 'Restored anchor edit did not persist.');
  check(await page.getByLabel('Anchor 1 date', { exact: true }).inputValue() === '2026-09-11', 'Restored date edit did not persist.');
  check(await page.getByLabel('Color', { exact: true }).inputValue() === '#8ca9ff', 'Restored style edit did not persist.');
  check(await countText() === String(count), 'Restored objects disappeared after a second reload.');
  check(runtimeErrors.length === 0, runtimeErrors.join('\n'));
  return `Restored ${count} drawings in an empty profile and verified anchor and style edits across reload.`;
}

try {
  await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tradingfew', version: '0.1.0' } });
  server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const { tools } = await request('tools/list');
  const run = tools.find(tool => /^browser_run_code(?:_unsafe)?$/.test(tool.name));
  assert.ok(run, 'The configured Playwright MCP has no browser code tool.');
  for (const count of [31, 100]) {
    const backup = join(output, `feasibility-${count}.json`);
    const screenshot = count === 31 ? join(output, 'feasibility.png') : '';
    const runScenario = (scenario, settings) => call(run.name, {
      code: `async (page) => (${scenario.toString()})(page, ${JSON.stringify(settings)})`,
    });
    console.log(await runScenario(createAndExport, { url, count, backup, screenshot }));
    await call('browser_close');
    const backupData = JSON.parse(await readFile(backup, 'utf8'));
    console.log(await runScenario(restoreFresh, { url, count, backup, backupData }));
    await call('browser_close');
  }
} finally {
  server.stdin.end();
}
