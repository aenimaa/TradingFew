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
const port = Number(process.env.TRADINGFEW_TEST_PORT ?? 5173);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid TradingFew test port.');
const url = `http://127.0.0.1:${port}/`;
await mkdir(output, { recursive: true });

// Use the shared, pinned MCP CLI as this project's own stdio server with isolated Chrome sessions.
const server = spawn(process.execPath, [
  cli, '--browser=chrome', '--headless', '--isolated', '--sandbox',
  `--allowed-origins=${new URL(url).origin}`,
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

async function activeBackup(page) {
  await page.locator('body[data-saving="false"]').waitFor();
  return page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('tradingfew.workspace'));
    return saved?.format === 'tradingfew.layouts'
      ? { format: 'tradingfew.workspace', version: 1, workspace: saved.layouts[saved.activeId] }
      : saved;
  });
}

async function createAndExport(page, { url, count, backup, screenshot }, activeBackup) {
  page.setDefaultTimeout(8000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const stored = () => activeBackup(page);
  const status = page.getByRole('status');
  const countText = () => page.locator('#drawing-count').textContent();
  const charts = page.locator('#chart');
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  page.on('console', entry => { if (entry.type() === 'error') runtimeErrors.push(entry.text()); });
  await page.goto(url);
  await charts.locator('canvas').first().waitFor();
  check(await countText() === '0', 'The creation profile must start empty.');
  await page.locator('#rename-layout').click();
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
  await page.locator('[data-market="XAUUSD"]').click();
  check(await countText() === '0', 'BTC drawings leaked into the gold chart.');
  check(await page.getByRole('button', { name: '1W' }).getAttribute('aria-pressed') === 'true', 'Gold should start in 1W.');
  await page.getByRole('button', { name: 'Level', exact: true }).click();
  await page.mouse.click(box.x + 0.35 * box.width, box.y + 0.40 * box.height);
  await page.getByLabel('Label', { exact: true }).fill('Gold level');
  await page.getByRole('button', { name: 'Save drawing' }).click();
  await page.locator('[data-market="BTCUSDT"]').click();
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
  await page.locator('#import-new').click();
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
  await page.locator('[data-market="XAUUSD"]').click();
  check(await countText() === '1', 'Gold drawings must stay separate after adding more Bitcoin drawings.');
  await page.locator('[data-market="BTCUSDT"]').click();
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

async function restoreFresh(page, { url, count, backup, backupData }, activeBackup) {
  page.setDefaultTimeout(8000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const stored = () => activeBackup(page);
  const countText = () => page.locator('#drawing-count').textContent();
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  page.on('console', entry => { if (entry.type() === 'error') runtimeErrors.push(entry.text()); });
  await page.goto(url);
  await page.locator('#chart canvas').first().waitFor();
  check(await countText() === '0' && await stored() === null, 'The restore profile already has workspace data.');
  await page.getByLabel('Workspace backup file').setInputFiles(backup);
  await page.locator('#import-new').click();
  await page.getByRole('status').filter({ hasText: 'Workspace backup restored.' }).waitFor();
  check(await countText() === String(count), 'The restored drawing count was incorrect.');
  const restored = await stored();
  check(JSON.stringify(restored) === JSON.stringify(backupData), 'Backup lost drawing attributes or settings.');
  await page.getByLabel('Drawing object').selectOption({ label: `Editable ${count}` });
  await page.getByLabel('Anchor 1 date', { exact: true }).fill('2026-09-11');
  await page.getByLabel('Anchor 1 price', { exact: true }).fill('58999');
  await page.getByLabel('Color', { exact: true }).fill('#8ca9ff');
  await page.getByRole('button', { name: 'Save drawing' }).click();
  await page.locator('[data-market="XAUUSD"]').click();
  check(await countText() === '1', 'Restored gold drawings are not isolated.');
  check(JSON.stringify((await stored()).workspace.drawings.XAUUSD) === JSON.stringify(backupData.workspace.drawings.XAUUSD),
    'Editing Bitcoin altered gold drawing data.');
  await page.locator('[data-market="BTCUSDT"]').click();
  await page.locator('body[data-saving="false"]').waitFor();
  await page.reload();
  await page.getByLabel('Drawing object').selectOption({ label: `Editable ${count}` });
  check(await page.getByLabel('Anchor 1 price', { exact: true }).inputValue() === '58999', 'Restored anchor edit did not persist.');
  check(await page.getByLabel('Anchor 1 date', { exact: true }).inputValue() === '2026-09-11', 'Restored date edit did not persist.');
  check(await page.getByLabel('Color', { exact: true }).inputValue() === '#8ca9ff', 'Restored style edit did not persist.');
  check(await countText() === String(count), 'Restored objects disappeared after a second reload.');
  check(runtimeErrors.length === 0, runtimeErrors.join('\n'));
  return `Restored ${count} drawings in an empty profile and verified anchor and style edits across reload.`;
}

async function pilot(page, { url, screenshot }, activeBackup) {
  page.setDefaultTimeout(8000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  page.on('console', entry => { if (entry.type() === 'error') runtimeErrors.push(entry.text()); });
  const legacy = {
    format: 'tradingfew.workspace', version: 1,
    workspace: {
      name: 'Legacy pilot', market: 'BTCUSDT', intervals: { BTCUSDT: 'D', XAUUSD: 'W' },
      averages: { lengths: [20, 50, 100, 200], mode: 'chart', smoothingDays: 0 },
      drawings: {
        BTCUSDT: [{
          id: 'legacy-level', type: 'level', anchors: [{ time: Date.UTC(2026, 8, 12) / 1000, price: 54_500 }],
          label: 'Legacy level', style: { color: '#62d8bd', width: 1, dashed: false },
        }],
        XAUUSD: [],
      },
    },
  };
  await page.goto(url);
  check(await activeBackup(page) === null, 'The pilot must start in a fresh profile.');
  await page.evaluate(value => localStorage.setItem('tradingfew.workspace', JSON.stringify(value)), legacy);
  await page.reload();
  const chooser = page.getByLabel('Layouts', { exact: true });
  const layoutName = page.getByLabel('Layout name', { exact: true });
  const price = page.locator('#last-price');
  const update = page.locator('#quote-time');
  const news = page.locator('#news');
  const count = page.locator('#drawing-count');
  const object = page.getByLabel('Drawing object');
  const status = page.locator('#status');
  const btcQuote = await price.textContent();
  const btcTime = await update.getAttribute('datetime');
  const btcHeadlines = await news.textContent();
  check(await layoutName.inputValue() === 'Legacy pilot' && await count.textContent() === '1', 'Version 1 local storage did not open.');
  check(await news.locator('li').count() === 2, 'BTC headline count was incorrect.');
  check(btcHeadlines.includes('TradingFew demo desk') && await news.locator('time[datetime]').count() === 2,
    'Headlines need publisher and date.');
  check(await page.locator('#quote-status').textContent() === 'Synthetic close' && (await update.textContent()).endsWith('UTC'),
    'The quote needs a visible synthetic status and UTC timestamp.');

  async function enterDrawing({ tool, points, label, values, dashed = false }) {
    const chart = await page.locator('#chart').boundingBox();
    const dateField = i => page.getByLabel(`Anchor ${i + 1} date`, { exact: true });
    const priceField = i => page.getByLabel(`Anchor ${i + 1} price`, { exact: true });
    const start = Date.now();
    await page.getByRole('button', { name: tool, exact: true }).click();
    for (const [x, y] of points) await page.mouse.click(chart.x + x * chart.width, chart.y + y * chart.height);
    await page.getByLabel('Label', { exact: true }).fill(label);
    for (const [i, [date, anchorPrice]] of values.entries()) {
      await dateField(i).fill(date);
      await priceField(i).fill(anchorPrice);
    }
    if (dashed) await page.getByLabel('Stroke', { exact: true }).selectOption('dashed');
    await page.getByRole('button', { name: 'Save drawing' }).click();
    await status.filter({ hasText: 'Drawing changes saved.' }).waitFor();
    const saved = Date.now();

    await page.reload();
    await object.selectOption({ label });
    check(await page.getByLabel('Label', { exact: true }).inputValue() === label, `Lost label for ${label}.`);
    for (const [i, [date, anchorPrice]] of values.entries()) {
      check(await dateField(i).inputValue() === date, `Lost anchor date for ${label}.`);
      check(await priceField(i).inputValue() === anchorPrice, `Lost anchor price for ${label}.`);
    }
    if (dashed) check(await page.getByLabel('Stroke', { exact: true }).inputValue() === 'dashed', 'Lost the dashed stroke.');
    return { inputMs: saved - start, verificationMs: Date.now() - saved };
  }

  const btc = await enterDrawing({
    tool: 'Zone', label: 'Pilot BTC zone', points: [[0.35, 0.39], [0.55, 0.49]],
    values: [['2026-09-10', '56000'], ['2026-10-05', '57300']],
  });
  await page.screenshot({ path: screenshot });
  await page.locator('[data-market="XAUUSD"]').click();
  const goldQuote = await price.textContent();
  const goldTime = await update.getAttribute('datetime');
  check(await page.locator('#market-symbol').textContent() === 'XAUUSD' && goldQuote !== btcQuote && goldTime !== btcTime,
    'Gold retained the Bitcoin quote or timestamp.');
  check(await news.textContent() === 'No synthetic headlines for XAUUSD.' && await news.locator('li').count() === 0,
    'Gold must open with its intentional headline empty state.');
  check(await count.textContent() === '0', 'Gold retained Bitcoin drawings.');
  const gold = await enterDrawing({
    tool: 'Level', label: 'Pilot gold level', points: [[0.4, 0.37]],
    values: [['2026-09-21', '2450']], dashed: true,
  });
  check(await page.locator('#market-symbol').textContent() === 'XAUUSD' && await price.textContent() === goldQuote,
    'Reload lost the gold watchlist selection.');
  await page.locator('[data-market="BTCUSDT"]').click();
  check(await price.textContent() === btcQuote && await update.getAttribute('datetime') === btcTime, 'Bitcoin quote did not return.');
  check(await news.textContent() === btcHeadlines && await count.textContent() === '2', 'Bitcoin headlines or drawings did not return.');
  const original = JSON.stringify(await activeBackup(page));

  await page.getByRole('button', { name: 'New layout' }).click();
  await layoutName.fill('Second study');
  await layoutName.press('Tab');
  check(await count.textContent() === '0', 'The new layout copied drawings from the old layout.');
  await page.getByLabel('Length 1', { exact: true }).fill('27');
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.locator('[data-market="XAUUSD"]').click();
  await page.locator('body[data-saving="false"]').waitFor();
  await page.reload();
  check(await layoutName.inputValue() === 'Second study' && await page.locator('#market-symbol').textContent() === 'XAUUSD',
    'The second layout name or active symbol was lost on reload.');
  check(await page.getByLabel('Length 1', { exact: true }).inputValue() === '27', 'The second layout lost its indicator settings.');
  await chooser.selectOption({ label: 'Legacy pilot' });
  check(JSON.stringify(await activeBackup(page)) === original, 'Switching layouts changed the earlier layout.');
  await chooser.selectOption({ label: 'Second study' });
  check(await page.getByLabel('Length 1', { exact: true }).inputValue() === '27', 'Switching layouts mixed indicator settings.');
  await page.getByLabel('Workspace backup file', { exact: true }).setInputFiles({
    name: 'legacy-v1.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...legacy, workspace: { ...legacy.workspace, name: 'Restored legacy' } })),
  });
  await page.locator('#import-new').click();
  await status.filter({ hasText: 'Workspace backup restored.' }).waitFor();
  check(await layoutName.inputValue() === 'Restored legacy' && await count.textContent() === '1', 'V1 file restore failed.');
  await chooser.selectOption({ label: 'Legacy pilot' });
  check(JSON.stringify(await activeBackup(page)) === original, 'V1 restore altered the inactive layout.');

  await page.getByRole('button', { name: 'New layout' }).click();
  check(await count.textContent() === '0', 'The timeframe exercise requires a clean layout.');
  const timeframe = name => page.getByRole('button', { name, exact: true });
  for (const name of ['1m', '30m', '1h', '3h', '4h', '1D', '1W', '5m']) {
    await timeframe(name).click();
    check(await timeframe(name).getAttribute('aria-pressed') === 'true', `${name} did not open.`);
  }
  await page.getByRole('button', { name: 'Level', exact: true }).click();
  const chartBox = await page.locator('#chart').boundingBox();
  await page.mouse.click(chartBox.x + 0.45 * chartBox.width, chartBox.y + 0.42 * chartBox.height);
  await page.getByLabel('Label', { exact: true }).fill('Intraday anchor');
  const timeField = page.getByLabel('Anchor 1 time (UTC)', { exact: true });
  await timeField.fill('2026-11-26T14:35');
  await page.getByRole('button', { name: 'Save drawing' }).click();
  await timeframe('1W').click();
  await object.selectOption({ label: 'Intraday anchor' });
  check(await timeField.inputValue() === '2026-11-26T14:35', 'The weekly view discarded the intraday anchor time.');
  await timeframe('5m').click();
  await page.locator('body[data-saving="false"]').waitFor();
  await page.reload();
  check(await timeframe('5m').getAttribute('aria-pressed') === 'true', 'The intraday timeframe was lost on reload.');
  await object.selectOption({ label: 'Intraday anchor' });
  check(await timeField.inputValue() === '2026-11-26T14:35', 'The intraday anchor was lost on reload.');
  check(runtimeErrors.length === 0, runtimeErrors.join('\n'));
  return { pilot: 'Quote and headline switching, named layouts, legacy restore, and intraday controls passed.', btc, gold };
}

async function saveSafety(page, { url, originalFile, pendingFile }, activeBackup) {
  page.setDefaultTimeout(6000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const raw = () => page.evaluate(() => localStorage.getItem('tradingfew.workspace'));
  const choose = (tab, interval) => tab.locator(`[data-interval="${interval}"]`).click();
  const settled = tab => tab.locator('body[data-saving="false"]').waitFor();
  const level = async tab => {
    await tab.locator('[data-tool=level]').click();
    const box = await tab.locator('#chart').boundingBox();
    await tab.mouse.click(box.x + box.width * .4, box.y + box.height * .4);
    await tab.waitForFunction(() => document.body.dataset.saving !== 'true');
  };
  const download = async (selector, path) => {
    const event = page.waitForEvent('download');
    await page.locator(selector).click();
    await (await event).saveAs(path);
  };
  await page.goto(url);
  await level(page);
  const other = await page.context().newPage();
  other.setDefaultTimeout(6000);
  other.on('pageerror', error => errors.push(error.message));
  await other.goto(url);
  // Simulate a delayed localStorage update after another tab releases its lock.
  await other.evaluate(() => {
    const read = Storage.prototype.getItem;
    const old = localStorage.getItem('tradingfew.workspace');
    window.resumeStorage = () => { Storage.prototype.getItem = read; };
    Storage.prototype.getItem = function (key) {
      return key === 'tradingfew.workspace' ? old : read.call(this, key);
    };
  });
  await level(page);
  await choose(other, 'W');
  await other.waitForFunction(() => document.body.dataset.saving !== 'true');
  check(await other.locator('#save-copy').isVisible(), 'A stale storage read bypassed the revision check.');
  await other.locator('#save-copy').click();
  await settled(other);
  check(await other.locator('#save-copy').isVisible(), 'A copy overwrote a newer, unseen layout.');
  await other.evaluate(() => window.resumeStorage());
  check((await activeBackup(page)).workspace.drawings.BTCUSDT.length === 2, 'The stale tab erased a drawing.');
  await other.locator('#save-copy').click();
  await settled(other);
  const both = JSON.parse(await raw());
  check(both.layouts.initial.drawings.BTCUSDT.length === 2 && Object.keys(both.layouts).length === 2
    && both.layouts[both.activeId].intervals.BTCUSDT === 'W', 'Saving a copy lost a version.');
  await level(other);
  const newer = await raw();
  await choose(page, 'W');
  await settled(page);
  check(await raw() === newer && await page.locator('#save-copy').isVisible(), 'The older tab overwrote the new copy.');
  await other.close();
  await page.evaluate(() => { window.confirm = text => text.includes('Discard unsaved'); });
  await page.locator('#reload-saved').click();
  await page.locator('#save-warning').waitFor({ state: 'hidden' });

  const damaged = await page.evaluate(() => {
    const key = 'tradingfew.workspace';
    const data = JSON.parse(localStorage.getItem(key));
    data.layouts[data.activeId].intervals.XAUUSD = 'bad-data';
    const value = JSON.stringify(data, null, 2);
    localStorage.setItem(key, value);
    return value;
  });
  await page.reload();
  await choose(page, 'W');
  await settled(page);
  check(await raw() === damaged, 'Autosave replaced damaged storage.');
  check(await page.locator('#drawing-count').textContent() === '2', 'The healthy layout was not recovered.');
  await download('#download-original', originalFile);
  await page.evaluate(() => { window.confirm = () => false; });
  await page.locator('#recover-layouts').click();
  check(await raw() === damaged, 'Declining recovery changed the original.');
  await page.evaluate(() => { window.confirm = text => text.includes('Replace the damaged'); });
  await page.locator('#recover-layouts').click();
  await settled(page);
  const recovered = JSON.parse(await raw());
  check(Object.keys(recovered.layouts).length === 1 && recovered.layouts.initial.drawings.BTCUSDT.length === 2
    && recovered.layouts.initial.intervals.BTCUSDT === 'W', 'Confirmed recovery did not save the healthy layout.');

  const file = page.locator('#restore-file');
  const backup = await activeBackup(page);
  backup.workspace.name = 'Restored';
  const upload = () => file.setInputFiles({
    name: 'study.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      File.prototype.text = read;
      const contents = await read.call(this);
      return new Promise(resolve => { window.finishRead = () => resolve(contents); });
    };
  });
  await upload();
  await page.waitForFunction(() => !!window.finishRead);
  await level(page);
  await page.evaluate(() => window.finishRead());
  await page.locator('#status').filter({ hasText: 'changed' }).waitFor();
  check((await activeBackup(page)).workspace.drawings.BTCUSDT.length === 3, 'A delayed restore erased an edit.');
  await upload();
  await page.locator('#import-new').click();
  await page.locator('#status').filter({ hasText: 'Workspace backup restored.' }).waitFor();
  await settled(page);
  const restored = JSON.parse(await raw());
  check(Object.keys(restored.layouts).length === 2 && restored.layouts.initial.drawings.BTCUSDT.length === 3
    && restored.layouts[restored.activeId].name === 'Restored', 'Import did not preserve the previous layout.');
  await level(page);
  await upload();
  await page.locator('#import-replace').click();
  await page.locator('#status').filter({ hasText: 'Workspace backup restored.' }).waitFor();
  await settled(page);
  const replaced = JSON.parse(await raw());
  check(replaced.activeId === restored.activeId && Object.keys(replaced.layouts).length === 2
    && replaced.layouts[replaced.activeId].drawings.BTCUSDT.length === 2, 'Explicit replacement failed.');

  const lastGood = await raw();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.restoreWrites = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
  });
  await level(page);
  await page.locator('#retry-save').waitFor();
  check(await raw() === lastGood, 'Storage failure changed the saved catalog.');
  await download('#export-pending', pendingFile);
  await page.evaluate(() => window.restoreWrites());
  await page.locator('#retry-save').click();
  await settled(page);
  check((await activeBackup(page)).workspace.drawings.BTCUSDT.length === 3, 'Retry failed to save the pending edit.');

  // Hold the real origin lock until both tabs have staged their changes.
  const second = await page.context().newPage();
  second.setDefaultTimeout(6000);
  await second.goto(url);
  await page.evaluate(() => new Promise(ready => {
    navigator.locks.request('tradingfew.workspace', () => new Promise(release => {
      window.releaseLock = release;
      ready();
    }));
  }));
  await Promise.all([choose(page, '1h'), choose(second, '4h')]);
  const tabs = [page, second];
  await Promise.all(tabs.map(tab => tab.locator('body[data-saving="true"]').waitFor()));
  await page.evaluate(() => window.releaseLock());
  await Promise.all(tabs.map(settled));
  const conflicts = await Promise.all(tabs.map(tab => tab.locator('#save-copy').isVisible()));
  if (conflicts.filter(Boolean).length !== 1) {
    const states = await Promise.all(tabs.map(tab => tab.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('tradingfew.workspace'));
      return {
        active: document.querySelector('[data-interval][aria-pressed=true]')?.dataset.interval,
        stored: saved.layouts[saved.activeId].intervals.BTCUSDT,
        status: document.querySelector('#status').textContent,
      };
    })));
    throw new Error('Simultaneous edits must produce exactly one conflict. ' + JSON.stringify(states));
  }
  const stale = tabs[conflicts.indexOf(true)];
  await stale.locator('#save-copy').click();
  await settled(stale);
  const intervals = Object.values(JSON.parse(await raw()).layouts).map(layout => layout.intervals.BTCUSDT);
  check(intervals.includes('1h') && intervals.includes('4h'), 'The competing timeframes did not both survive.');
  await second.close();
  check(errors.length === 0, errors.join('\n'));
  return { damaged };
}

// First run creates the demo layout. The second runs in a newly isolated browser.
async function twoSessions(page, { url, backup, expected }, activeBackup) {
  page.setDefaultTimeout(6000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const saved = async () => (await activeBackup(page)).workspace;
  // The decoder rebuilds objects in schema order. Preserve array order and compare every field.
  const canonical = value => JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item);
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const select = symbol => page.locator('#symbol-picker').selectOption(symbol);
  const chart = page.locator('#chart');
  const label = page.locator('#drawing-form [name=label]');
  const save = page.locator('#drawing-form [type=submit]');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await chart.locator('canvas').first().waitFor();
  check(await activeBackup(page) === null, 'Expected a fresh profile.');

  if (!expected) {
    await page.locator('#rename-layout').click();
    await page.locator('#layout-name').fill('Short-term');
    await page.locator('#layout-name').press('Enter');
    await page.locator('#indicators').click();
    check(await page.locator('[name=length0]').evaluate(el => el === document.activeElement), 'Indicator focus failed.');
    await page.locator('[name=smoothingDays]').fill('3');
    await page.locator('#averages-form [type=submit]').click();
    const box = await chart.boundingBox();
    const candle = page.locator('#ohlc');
    const latest = await candle.innerText();
    await page.mouse.move(box.x + box.width * .42, box.y + box.height * .57);
    await settle();
    check(latest && await candle.innerText() !== latest, 'OHLC did not follow the cursor.');
    await page.mouse.move(1, 1);
    await settle();
    check(await candle.innerText() === latest, 'OHLC did not return to the last candle.');
    for (const [range, count] of [['1D', 1], ['5D', 5], ['1M', 31], ['YTD', 334], ['All', 2520], ['1Y', 365]]) {
      await page.locator('[data-range="' + range + '"]').click();
      await settle();
      check((await page.locator('#status').innerText()).startsWith(range + ' · ' + count + ' '), 'Wrong range ' + range);
    }

    async function place(tool, name, anchors, stroke = 'solid') {
      await page.locator('[data-tool=' + tool + ']').click();
      for (const [x, y] of anchors) await page.mouse.click(box.x + x * box.width, box.y + y * box.height);
      await label.fill(name);
      await page.locator('[name=stroke]').selectOption(stroke);
      await save.click();
      await page.locator('body[data-saving="false"]').waitFor();
    }
    await place('zone', 'Prior range', [[.18, .66], [.79, .71]]);
    await place('zone', 'Daily resistance', [[.25, .24], [.86, .28]]);
    const btc = (await saved()).drawings.BTCUSDT;
    const span = (btc[0].anchors[1].time - btc[0].anchors[0].time) / 86400;
    check(span > 220 && span < 260, '1Y did not adjust the displayed time scale.');
    await select('XAUUSD');
    await settle();
    await place('level', 'Weekly level', [[.52, .48]]);
    await place('trend', 'Gold support', [[.18, .76], [.82, .54]], 'dashed');
    const original = await saved();
    check(original.name === 'Short-term' && original.market === 'XAUUSD' && original.averages.smoothingDays === 3
      && original.intervals.BTCUSDT === 'D' && original.intervals.XAUUSD === 'W'
      && original.drawings.BTCUSDT.length === 2 && original.drawings.BTCUSDT.every(d => d.type === 'zone')
      && original.drawings.XAUUSD.length === 2 && original.drawings.XAUUSD[0].type === 'level'
      && original.drawings.XAUUSD[1].type === 'trend' && original.drawings.XAUUSD[1].style.dashed, 'Incomplete demo layout.');
    const download = page.waitForEvent('download');
    await page.locator('#backup').click();
    await (await download).saveAs(backup);

    // Reopen from storage after the original tab is gone, before testing portability.
    const reopened = await page.context().newPage();
    reopened.setDefaultTimeout(6000);
    reopened.on('pageerror', error => errors.push(error.message));
    await page.close();
    await reopened.goto(url);
    const compare = async () => check(canonical((await activeBackup(reopened)).workspace) === canonical(original),
      'Saved layout changed during reopen or switching.');
    await compare();
    for (const [symbol, interval] of [['BTCUSDT', 'W'], ['BTCUSDT', 'D'], ['XAUUSD', 'D'], ['XAUUSD', 'W']]) {
      await reopened.locator('[data-market="' + symbol + '"]').click();
      await reopened.locator('[data-interval=' + interval + ']').click();
      check(await reopened.locator('#drawing-count').innerText() === '2'
        && await reopened.locator('#market-symbol').innerText() === symbol
        && await reopened.locator('#market-interval').innerText() === '1' + interval, 'Wrong chart after switching.');
    }
    await compare();
    check(!errors.length, errors.join('\n'));
    return original;
  }

  await page.locator('#restore-file').setInputFiles(backup);
  await page.locator('#import-new').click();
  await page.locator('#status').filter({ hasText: 'Workspace backup restored.' }).waitFor();
  check(canonical(await saved()) === canonical(expected), 'Fresh restore altered the layout.');
  await page.locator('[data-panel="object-list"]').click();
  await page.locator('#object-list').selectOption({ label: 'Gold support' });
  await page.getByLabel('Anchor 2 price', { exact: true }).fill('2442.25');
  await label.fill('Revised support');
  await save.click();
  await page.locator('body[data-saving="false"]').waitFor();
  await page.reload();
  const changed = expected.drawings.XAUUSD[1];
  changed.anchors[1].price = 2442.25;
  changed.label = 'Revised support';
  check(canonical(await saved()) === canonical(expected), 'The recovered edit failed or changed other fields.');
  check(!errors.length, errors.join('\n'));
  return 'Fresh profile restored two BTC zones, a gold level and dashed trend. Only the edited label and price changed across reload.';
}

async function drawingExamples(page, { url, output }, activeBackup) {
  page.setDefaultTimeout(6000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('#chart canvas').first().waitFor();
  const box = await page.locator('#chart').boundingBox();
  const click = (x, y) => page.mouse.click(box.x + x * box.width, box.y + y * box.height);
  const levels = page.locator('#fib-levels li');
  const link = page.locator('#market-news');
  const save = page.locator('#drawing-form [type=submit]');
  check(await link.getAttribute('target') === '_blank' && await link.getAttribute('rel') === 'noopener noreferrer',
    'External headlines should open separately without referrer data.');
  check((await link.innerText()).includes('Binance · BTCUSDT'), 'Missing Bitcoin link.');
  await page.locator('[data-range="1Y"]').click();
  await settle();
  await page.locator('[data-tool=fib]').click();
  await click(.32, .78);
  await click(.85, .24);
  await page.locator('[name=price0]').fill('55000');
  await page.locator('[name=price1]').fill('65000');
  await save.click();
  await page.locator('#fib-details summary').click();
  check(await levels.count() === 7 && await levels.nth(4).textContent() === '0.618 (61,180.00)',
    'The saved Fibonacci values did not reflect the new prices.');
  await settle();
  await page.screenshot({ path: output + '/retracements.png' });
  await page.locator('[data-market="XAUUSD"]').click();
  await settle();
  check(await page.locator('#fib-details').isHidden() && (await link.innerText()).includes('FOREX.com · XAUUSD'),
    'Gold retained Bitcoin settings or news.');
  await page.locator('[data-tool=channel]').click();
  await click(.1, .84);
  await click(.84, .55);
  await click(.46, .32);
  await page.locator('[name=color]').fill('#65c78a');
  await page.locator('[name=width]').fill('1');
  await save.click();
  await activeBackup(page);
  await settle();
  await page.screenshot({ path: output + '/channel.png' });
  await page.reload();
  await page.locator('#chart canvas').first().waitFor();
  await settle();
  // Weekly anchors can fall between candle centers. Verify the actual hit target
  // after reloading, not just the saved timestamps in the editor.
  await click(.46, .5);
  check(await save.isVisible(), 'The weekly channel did not cover its midpoint on reload.');
  const third = async () => (await activeBackup(page)).workspace.drawings.XAUUSD[0].anchors[2];
  const original = await third();
  await page.mouse.move(box.x + box.width * .46, box.y + box.height * .32);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .52, box.y + box.height * .37, { steps: 4 });
  await page.mouse.up();
  const moved = await third();
  check(moved.time > original.time && moved.price < original.price, 'The weekly channel handle was not draggable.');
  await page.locator('[data-panel="news"]').click();
  await settle();
  check(await page.evaluate(() => window.scrollY === 0
    && document.querySelector('#market-news').getBoundingClientRect().bottom
      <= document.querySelector('#inspector').getBoundingClientRect().bottom),
    'Opening news scrolled the chart or hid the link.');
  await page.screenshot({ path: output + '/gold-headlines.png' });
  await page.locator('[data-market="BTCUSDT"]').click();
  await page.locator('#object-list').selectOption({ index: 1 });
  check(await levels.nth(4).textContent() === '0.618 (61,180.00)', 'Retracement changed after reload.');
  check(!errors.length, errors.join('\n'));
  return 'Fibonacci prices, weekly channel, demo news labels, market switching and reload passed.';
}

async function desktop(page, { url, output }) {
  page.setDefaultTimeout(6000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const size = async (width, height) => {
    await page.setViewportSize({ width, height });
    await settle();
  };
  const inspect = async () => page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const chart = rect('#chart');
    const save = rect('#drawing-form [type=submit]');
    const side = rect('.inspector');
    const overflow = ['body', '.workspace', '.study', '.topbar', '.inspector', '.statusbar'].filter(selector => {
      const node = document.querySelector(selector);
      return node.scrollWidth > node.clientWidth + 1;
    });
    return {
      width: innerWidth, height: innerHeight, overflow,
      share: +(100 * chart.width * chart.height / innerWidth / innerHeight).toFixed(1),
      accessible: save.bottom <= side.bottom && save.bottom <= innerHeight && save.top >= side.top
        && save.right <= innerWidth && rect('#status').bottom <= innerHeight && rect('#status').top >= chart.bottom - 1,
    };
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/twelve-data/xauusd?*', route => route.fulfill({
    status: 503, json: { error: 'Twelve Data is unavailable. Check your commodity data permissions and refresh the chart.' },
  }));
  await page.goto(url);
  await size(1920, 1000);
  const chart = page.locator('#chart');
  const menu = page.locator('#saved-layouts');
  const name = page.locator('#layout-name');
  await menu.selectOption({ label: 'Rename layout…' });
  await name.fill('Short-term');
  await name.press('Enter');
  check(await menu.evaluate(el => el === document.activeElement && el.selectedOptions[0].text === 'Short-term'), 'Rename or focus failed.');
  await page.locator('#rename-layout').click();
  await name.fill('Canceled');
  await name.press('Escape');
  check(await menu.evaluate(el => el.selectedOptions[0].text === 'Short-term'), 'Escape saved a canceled rename.');
  const point = async (x, y) => {
    const box = await chart.boundingBox();
    await page.mouse.click(box.x + x * box.width, box.y + y * box.height);
  };
  await page.locator('[data-tool=channel]').click();
  await point(.22, .61);
  await page.locator('#cancel-placement').click();
  check(await page.locator('#drawing-count').textContent() === '0', 'Canceled channel created a drawing.');
  const box = await chart.boundingBox();
  await page.mouse.move(box.x + box.width * .86, box.y + box.height * .5);
  for (let i = 0; i < 13; i++) { await page.mouse.wheel(0, 100); await settle(); }
  for (const [label, x, y, color] of [['Prior range', .13, .57, '#77dec3'], ['Daily resistance', .39, .18, '#eac878']]) {
    await page.locator('[data-tool=zone]').click();
    await point(x, y);
    await point(.87, y + .04);
    await page.locator('#drawing-form [name=label]').fill(label);
    await page.locator('#drawing-form [name=color]').fill(color);
    await page.locator('#drawing-form [name=width]').fill('1');
    await page.locator('#drawing-form [type=submit]').click();
  }
  await page.mouse.move(1, 1);
  const sizes = [];
  for (const [w, h] of [[1920, 1000], [1440, 950], [1366, 768], [1093, 614], [390, 844], [320, 640]]) {
    await size(w, h);
    const result = await inspect();
    sizes.push(result);
    check(!result.overflow.length, JSON.stringify(result));
    if (w >= 1366) check(result.share > 60 && result.accessible, JSON.stringify(result));
    if (w === 1093) check(result.accessible, 'Save fell below the 125% equivalent viewport.');
    if ([1920, 1366, 390].includes(w)) await page.screenshot({ path: output + '/workspace-' + w + '.png' });
  }
  await size(1366, 768);
  await page.locator('#toggle-panel').click();
  check(await page.locator('#inspector').isHidden(), 'Inspector did not collapse.');
  await page.locator('#legend').press('Enter');
  const length = page.locator('[name=length0]');
  check(await length.evaluate(el => document.activeElement === el), 'Legend failed to open and focus settings.');
  await length.fill('1000');
  await page.locator('[name=mode]').selectOption('W');
  await page.locator('[name=smoothingDays]').fill('365');
  await page.locator('#averages-form [type=submit]').click();
  const legend = await page.locator('#legend').innerText();
  check(legend.includes('Weekly') && legend.includes('365d') && legend.includes('1000'), 'Legend retained old settings.');
  await page.locator('[data-tool=channel]').click();
  await point(.2, .75);
  await point(.7, .35);
  await point(.75, .6);
  await page.locator('[name=price2]').fill('62500');
  await page.locator('#drawing-form [type=submit]').click();
  await page.locator('[data-market="TWELVEDATA:XAUUSD"]').click();
  await page.locator('#status').filter({ hasText: 'commodity data' }).waitFor();
  check((await chart.getAttribute('data-empty'))?.includes('XAUUSD'), 'Missing empty chart warning.');
  for (const [w, h] of [[1366, 768], [1093, 614], [390, 844]]) {
    await size(w, h);
    const result = await inspect();
    check(!result.overflow.length, JSON.stringify(result));
    if (w === 1366) await page.screenshot({ path: output + '/workspace-provider.png' });
  }
  check(!errors.length, errors.join('\n'));
  return sizes;
}

async function indicatorHistory(page, { url, output }) {
  page.setDefaultTimeout(8000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const notice = page.locator('#average-history');
  const short = page.locator('#legend [data-short]');
  const mode = page.locator('[name=mode]');
  const days = page.locator('[name=smoothingDays]');
  const apply = async () => {
    await page.locator('#averages-form [type=submit]').click();
    await page.locator('body[data-saving="false"]').waitFor();
  };
  await page.goto(url);
  await page.locator('[data-interval="1m"]').click();
  await days.fill('15');
  await apply();
  check(await short.count() === 4 && (await notice.innerText()).includes('14 of 15 required daily samples'),
    'Short intraday series failed to explain missing smoothing samples.');
  await page.reload();
  await notice.waitFor();
  check(await short.count() === 4 && await days.inputValue() === '15', 'History warning did not survive reload.');
  await page.locator('#legend').click();
  await page.screenshot({ path: output + '/indicator-history.png' });
  await mode.selectOption('D');
  await apply();
  check(await short.count() === 0 && await notice.isHidden(), 'Daily mode did not clear the intraday shortage.');
  await mode.selectOption('W');
  await page.locator('[name=length3]').fill('500');
  await apply();
  check(await short.count() === 1 && await short.textContent() === '500'
    && (await notice.innerText()).includes('360 of 500 required weekly bars'), 'Wrong per-line shortage.');
  await page.locator('[data-market="XAUUSD"]').click();
  check((await notice.innerText()).includes('359 of 500') && !await page.locator('#news li').count(),
    'Gold retained Bitcoin coverage or demo headlines.');
  check(!errors.length, errors.join('\n'));
  return 'Indicator history counts, chart and fixed modes, reload and symbol isolation passed.';
}

async function marketFeeds(page, { url }, activeBackup) {
  page.setDefaultTimeout(8000);
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const day = 86_400_000;
  const monday = Date.UTC(2026, 11, 7);
  let now = monday + 3 * day + 45_000;
  let holdClock;
  await page.clock.setFixedTime(new Date(now));
  let blocked = false;
  const requests = [];
  const goldRequests = [];
  const unexpected = [];
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  let goldUnavailable = false;
  await page.route('**/api/twelve-data/xauusd?*', async route => {
    const request = route.request();
    const interval = new URL(request.url()).searchParams.get('interval');
    goldRequests.push(interval);
    check(request.headers()['x-tradingfew-local'] === '1' && !request.headers().authorization,
      'The browser did not use the local gold route without credentials.');
    if (goldUnavailable) {
      return route.fulfill({ status: 503, json: { error: 'Set TWELVE_DATA_API_KEY in .env.local, then restart TradingFew.' } });
    }
    const candles = (first, count, duration) => Array.from({ length: count }, (_, index) => {
      const time = (first + index * duration) / 1000;
      return { time, closedAt: time + duration / 1000, open: 100, close: 103, low: 98, high: 105 };
    });
    return route.fulfill({ json: {
      history: {
        daily: candles(monday - 10 * day, 12, day),
        weekly: candles(Date.UTC(2014, 0, 6), 674, 7 * day),
        intraday: {},
      }, quote: { price: 109.85, timeMs: now - 45_000 },
    } });
  });
  await page.route('https://data-api.binance.vision/api/v3/**', async route => {
    const request = new URL(route.request().url());
    const endpoint = request.pathname.split('/').at(-1);
    requests.push(request);
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (blocked) return route.fulfill({ status: 451, json: {}, headers });
    if (endpoint === 'time') {
      if (holdClock) await holdClock;
      return route.fulfill({ json: { serverTime: now }, headers });
    }
    check(request.searchParams.get('symbol') === 'BTCUSDT', 'The public client requested a different pair.');
    if (endpoint === 'trades') return route.fulfill({ json: [{ price: '150.25', time: now - 1000 }], headers });
    const interval = request.searchParams.get('interval');
    if (endpoint !== 'klines' || !['1d', '1w', '1h'].includes(interval)) {
      unexpected.push(request.pathname + request.search);
      return route.fulfill({ status: 400, json: {}, headers });
    }
    const duration = interval === '1w' ? 7 * day : interval === '1d' ? day : day / 24;
    const newest = interval === '1w' ? monday : Math.floor(now / day) * day;
    const rows = Array.from({ length: 240 }, (_, index) => {
      const start = newest - (239 - index) * duration;
      const price = (100 + index / 10).toFixed(2);
      return [start, price, '145.00', '95.00', price, '0', start + duration - 1, '0', 0, '0', '0', '0'];
    });
    return route.fulfill({ json: rows, headers });
  });

  await page.goto(url);
  const btn = market => page.locator(`[data-market="${market}"]`);
  const timeframe = name => page.getByRole('button', { name, exact: true });
  const chart = page.locator('#chart');
  await chart.locator('canvas').first().waitFor();
  check(requests.length === 0 && goldRequests.length === 0, 'The demo requested provider prices.');
  const placeLevel = async () => {
    await page.getByRole('button', { name: 'Level', exact: true }).click();
    const box = await chart.boundingBox();
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
  };
  await placeLevel();
  await btn('BINANCE:BTCUSDT').click();
  const quoteStatus = page.locator('#quote-status');
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  check(await page.locator('#last-price').textContent() === '150.25', 'The real chart missed the returned trade price.');
  check(await page.locator('#quote-time').getAttribute('datetime') === new Date(now - 1000).toISOString(), 'The real quote timestamp changed.');
  check(await page.locator('#drawing-count').textContent() === '0', 'The Binance view included the demo drawing.');
  check(await page.locator('#news').getByRole('listitem').count() === 0, 'The Binance view showed synthetic headlines.');
  const link = page.locator('#market-news');
  check(await link.getAttribute('href') === 'https://www.tradingview.com/symbols/BTCUSDT/news/?exchange=BINANCE'
    && (await link.innerText()).includes('Binance · BTCUSDT'), 'Incorrect Bitcoin news destination.');
  await placeLevel();

  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const refresh = async (label = 'Last Binance trade') => {
    await page.locator('#refresh-market').click();
    await quoteStatus.filter({ hasText: label }).waitFor();
    await settle();
  };
  const levelId = await page.locator('#object-list').inputValue();
  const label = page.locator('#drawing-form [name=label]');
  const prepare = async () => {
    await page.locator('#object-list').selectOption(levelId);
    await label.fill('Pending BTC label');
    await page.locator('#drawing-form [name=width]').fill('4');
  };
  const checkDraft = async () => {
    check(await page.locator('#object-list').inputValue() === levelId && await label.inputValue() === 'Pending BTC label'
      && await page.locator('#drawing-form [name=width]').inputValue() === '4', 'Selection or unsaved drawing changes were lost.');
  };
  // Read the chart's actual time and price at a fixed pixel via a temporary level.
  const measure = async () => {
    await settle();
    await placeLevel();
    const drawings = (await activeBackup(page)).workspace.drawings['BINANCE:BTCUSDT'];
    check(drawings.length === 2, 'The viewport probe could not place a level.');
    await page.locator('#delete-drawing').click();
    return drawings[1].anchors[0];
  };
  const move = async (x, y, dx, dy) => {
    const box = await chart.boundingBox();
    const left = box.x + box.width * x;
    const top = box.y + box.height * y;
    await page.mouse.move(left, top);
    await page.mouse.down();
    await page.mouse.move(left + dx * box.width, top + dy * box.height, { steps: 20 });
    await page.mouse.up();
    await settle();
  };
  const initial = await measure();
  await move(.23, .6, .48, 0);
  await move(.97, .35, 0, .25);
  const prior = await measure();
  check(prior.time < initial.time && prior.price !== initial.price, 'Pan or manual price scaling was ineffective.');
  const verifyView = async context => {
    await checkDraft();
    const current = await measure();
    check(current.time === prior.time && Math.abs(current.price - prior.price) < .02,
      `${context} moved the view from ${JSON.stringify(prior)} to ${JSON.stringify(current)}`);
    await prepare();
  };
  await prepare();
  await refresh();
  await verifyView('Unchanged refresh');
  now += day;
  await page.clock.setFixedTime(new Date(now));
  await refresh();
  await verifyView('Rolling history');
  check((await page.locator('#bar-close').textContent()).includes('2026-12-11 00:00 UTC'), 'Wrong completed candle time.');
  check((await page.locator('#quote-time').textContent()).includes('00:00:44 UTC'), 'Quote time was confused with candle time.');
  blocked = true;
  await refresh('Refresh failed');
  await verifyView('Failed refresh');
  await btn('XAUUSD').click();
  check(await timeframe('1W').getAttribute('aria-pressed') === 'true', 'Expected weekly gold.');
  check((await btn('BINANCE:BTCUSDT').innerText()).includes('Refresh failed'), 'Inactive quote lost its failure warning.');
  blocked = false;
  await btn('BINANCE:BTCUSDT').click();
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  await verifyView('Return from weekly gold');
  await timeframe('1W').click();
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  await timeframe('1D').click();
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  await verifyView('Return from 1W');
  const layoutId = await page.locator('#saved-layouts').inputValue();
  await page.locator('#new-layout').click();
  await btn('BINANCE:BTCUSDT').click();
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  check(await page.locator('#drawing-count').textContent() === '0', 'The second layout inherited BTC drawings.');
  await page.locator('#saved-layouts').selectOption(layoutId);
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  await verifyView('Return from another layout');
  await page.locator('[data-tool=zone]').click();
  const area = await chart.boundingBox();
  await page.mouse.click(area.x + area.width * .35, area.y + area.height * .38);
  await refresh();
  await btn('XAUUSD').click();
  await btn('BINANCE:BTCUSDT').click();
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  check((await page.locator('#drawing-guide').textContent()).includes('anchor 2 of 2'), 'In-progress zone was lost.');
  await page.keyboard.press('Escape');
  await page.locator('#reset-view').click();
  const recent = await measure();
  check(recent.time > prior.time && recent.price === initial.price, 'Reset failed to return to the latest auto-scaled view.');
  now += day;
  await page.clock.setFixedTime(new Date(now + 16 * 60_000));
  await refresh();
  check((await measure()).time === recent.time + day / 1000, 'Latest view did not follow the new candle.');
  let release;
  holdClock = new Promise(resolve => { release = resolve; });
  const started = page.waitForRequest('**/api/v3/time');
  await page.locator('#refresh-market').click();
  await started;
  check((await btn('BINANCE:BTCUSDT').innerText()).includes('Loading')
    && (await page.locator('#news').innerText()).includes('BINANCE:BTCUSDT'), 'Loading state lost its market identity.');
  await btn('XAUUSD').click();
  release();
  holdClock = null;
  await settle();
  check(await page.locator('#market-symbol').textContent() === 'XAUUSD' && await quoteStatus.textContent() === 'Synthetic close',
    'Late Binance response replaced gold.');
  check((await btn('BINANCE:BTCUSDT').innerText()).includes('Old quote'), 'An aged inactive quote was unmarked.');
  await btn('BINANCE:BTCUSDT').click();
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  const oldRequestCount = requests.length;
  await timeframe('3h').click();
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  check(requests.slice(oldRequestCount).some(request => request.searchParams.get('interval') === '1h'), 'The 3h chart did not request 1h candles.');
  const saved = await activeBackup(page);
  check(saved.workspace.drawings.BTCUSDT.length === 1 && saved.workspace.drawings['BINANCE:BTCUSDT'].length === 1,
    'Demo and live drawing sets were not isolated.');
  check(saved.workspace.intervals['BINANCE:BTCUSDT'] === '3h', 'The Binance timeframe did not persist.');
  check(!JSON.stringify(saved).includes('150.25'), 'Provider prices were written into the layout.');

  await timeframe('1D').click();
  await quoteStatus.filter({ hasText: 'Last Binance trade' }).waitFor();
  blocked = true;
  await timeframe('3h').click();
  await quoteStatus.filter({ hasText: 'Refresh failed' }).waitFor();
  check((await page.locator('#bar-close').textContent()).includes('Candle closed'), 'Failed return discarded cached intraday history.');
  await measure();
  await page.getByRole('button', { name: 'Refresh Binance' }).click();
  await page.getByRole('status').filter({ hasText: 'HTTP 451' }).waitFor();
  check((await quoteStatus.textContent()).includes('Refresh failed'), 'The last successful price was not marked as stale.');
  await page.reload();
  await quoteStatus.filter({ hasText: 'Binance unavailable' }).waitFor();
  check(await page.locator('#last-price').textContent() === '—', 'A failed live read showed fake or cached prices.');
  await btn('BTCUSDT').click();
  check(await quoteStatus.textContent() === 'Synthetic close', 'The demo did not reopen after the Binance failure.');
  check(await page.locator('#drawing-count').textContent() === '1', 'The demo drawing was lost.');

  await btn('TWELVEDATA:XAUUSD').click();
  await quoteStatus.filter({ hasText: 'Latest Twelve Data minute' }).waitFor();
  check((await page.locator('#news').innerText()).includes('TWELVEDATA:XAUUSD')
    && !await page.locator('#news li').count(), 'Gold news did not follow the selected provider.');
  check(await link.getAttribute('href') === 'https://www.tradingview.com/symbols/XAUUSD/news/?exchange=FOREXCOM'
    && (await link.innerText()).includes('FOREX.com · XAUUSD')
    && (await page.locator('#market-source').innerText()).includes('Twelve Data'), 'News and chart sources were confused.');
  check(goldRequests.join() === 'W', 'Twelve Data gold did not open on a weekly chart.');
  check(await page.locator('#last-price').textContent() === '109.85', 'Gold did not display the new provider price.');
  check(await page.locator('#quote-time').getAttribute('datetime') === new Date(now - 45_000).toISOString(),
    'Gold did not display the provider timestamp.');
  await placeLevel();
  await timeframe('1D').click();
  await quoteStatus.filter({ hasText: 'Latest Twelve Data minute' }).waitFor();
  check(goldRequests.at(-1) === 'D' && await page.locator('#drawing-count').textContent() === '1',
    'Gold did not reopen its drawing on the selected chart timeframe.');
  const goldSaved = await activeBackup(page);
  check(goldSaved.workspace.drawings.XAUUSD.length === 0 && goldSaved.workspace.drawings['TWELVEDATA:XAUUSD'].length === 1,
    'The replacement gold feed shared the demo drawing set.');
  check(!JSON.stringify(goldSaved).includes('109.85'), 'Gold prices were written into the layout.');
  goldUnavailable = true;
  await page.getByRole('button', { name: 'Refresh Twelve Data' }).click();
  await quoteStatus.filter({ hasText: 'Refresh failed' }).waitFor();
  await page.reload();
  await page.getByRole('status').filter({ hasText: 'Set TWELVE_DATA_API_KEY' }).waitFor();
  check(await page.locator('#last-price').textContent() === '—', 'A missing gold key showed a saved or fake price.');
  check(await page.locator('#average-history').isHidden() && (await btn('TWELVEDATA:XAUUSD').innerText()).includes('Unavailable'),
    'Unavailable data was confused with insufficient history.');
  check(unexpected.length === 0, unexpected.join('\n'));
  check(runtimeErrors.length === 0, runtimeErrors.join('\n'));
  return { feeds: 'Mocked quote age, late responses, drafts, view restoration and latest-bar following passed.', initial, prior, recent };
}

try {
  await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tradingfew', version: '0.1.0' } });
  server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const { tools } = await request('tools/list');
  const run = tools.find(tool => /^browser_run_code(?:_unsafe)?$/.test(tool.name));
  assert.ok(run, 'The configured Playwright MCP has no browser code tool.');
  const runScenario = (scenario, settings) => call(run.name, {
    code: `async (page) => (${scenario.toString()})(page, ${JSON.stringify(settings)}, ${activeBackup.toString()})`,
  });
  console.log(await runScenario(drawingExamples, { url, output }));
  await call('browser_close');
  const demo = join(output, 'short-term.json');
  const firstSession = await runScenario(twoSessions, { url, backup: demo });
  await call('browser_close');
  const exported = JSON.parse(await readFile(demo, 'utf8')).workspace;
  assert.deepEqual(exported, JSON.parse(firstSession.replace(/^### Result\s*/, '')));
  console.log('Named layout matched its export after tab reopen, symbol switches and interval changes.');
  console.log(await runScenario(twoSessions, { url, backup: demo, expected: exported }));
  await call('browser_close');
  console.log(await runScenario(indicatorHistory, { url, output }));
  await call('browser_close');
  console.log(await runScenario(desktop, { url, output }));
  await call('browser_close');
  console.log(await runScenario(marketFeeds, { url }));
  await call('browser_close');
  const originalFile = join(output, 'damaged-original.json');
  const pendingFile = join(output, 'pending-layout.json');
  const damaged = await runScenario(saveSafety, { url, originalFile, pendingFile });
  const expected = JSON.parse(damaged.replace(/^### Result\s*/, '')).damaged;
  assert.equal(await readFile(originalFile, 'utf8'), expected);
  assert.equal(JSON.parse(await readFile(pendingFile, 'utf8')).workspace.drawings.BTCUSDT.length, 3);
  console.log('Concurrent saves, conflict copy, recovery, imports and quota failure passed.');
  await call('browser_close');
  for (const count of [31, 100]) {
    const backup = join(output, `feasibility-${count}.json`);
    const screenshot = count === 31 ? join(output, 'feasibility.png') : '';
    console.log(await runScenario(createAndExport, { url, count, backup, screenshot }));
    await call('browser_close');
    const backupData = JSON.parse(await readFile(backup, 'utf8'));
    console.log(await runScenario(restoreFresh, { url, count, backup, backupData }));
    await call('browser_close');
  }
  console.log(await runScenario(pilot, { url, screenshot: join(output, 'pilot.png') }));
  await call('browser_close');
} finally {
  server.stdin.end();
}
