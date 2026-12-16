import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateAverages, crossoverSignals } from '../src/averages.ts';
import { DAY, HISTORY, INTERVAL_SECONDS, barsFor } from '../src/market.ts';
import {
  activeWorkspace, addLayout, decodeWorkspace, defaultCatalog, defaultWorkspace, DRAWING_TYPES,
  decodeLayoutCatalog, encodeLayoutCatalog, encodeWorkspace, STORAGE_KEY, updateActiveLayout,
} from '../src/workspace.ts';

const date = Date.UTC(2026, 8, 1) / 1000;
const memoryStorage = (items = new Map()) => ({
  getItem: key => items.get(key) ?? null,
  setItem: (key, value) => items.set(key, value),
});
const readLayoutCatalog = storage => decodeLayoutCatalog(storage.getItem(STORAGE_KEY));
const saveLayoutCatalog = (storage, catalog) => storage.setItem(STORAGE_KEY, encodeLayoutCatalog(catalog));
const readActive = storage => activeWorkspace(readLayoutCatalog(storage));

function fixtureDrawings(market, count) {
  const types = Object.keys(DRAWING_TYPES);
  return Array.from({ length: count }, (_, i) => {
    const type = types[i % types.length];
    return {
      id: `${market}-${i}`, type, label: `${type} ${i + 1}`,
      anchors: Array.from({ length: DRAWING_TYPES[type].points }, (_, p) => ({
        time: date + (i % 16 + p * 3) * DAY, price: (market === 'BTC' ? 65_000 : 3_900) + i + p * 12,
      })),
      style: { color: i % 2 ? '#f3d37e' : '#62d8bd', width: 1 + i % 5, dashed: i % 3 === 0 },
    };
  });
}

for (const count of [31, 100]) {
  test(`reopens and restores all ${count} drawings and preserves distinct market sets`, () => {
    const workspace = defaultWorkspace();
    workspace.drawings.BTCUSDT = fixtureDrawings('BTC', count);
    workspace.drawings.XAUUSD = fixtureDrawings('XAU', 2);
    const browser = memoryStorage();
    const freshBrowser = memoryStorage();
    saveLayoutCatalog(browser, defaultCatalog(workspace));
    const reopened = readActive(browser);
    assert.deepEqual(reopened, workspace);
    reopened.drawings.BTCUSDT[0].anchors[0].price += 33;
    reopened.drawings.BTCUSDT[0].style.color = '#236899';
    const backup = encodeWorkspace(reopened);
    assert.equal(readActive(freshBrowser).drawings.BTCUSDT.length, 0);
    saveLayoutCatalog(freshBrowser, defaultCatalog(decodeWorkspace(backup)));
    const restored = readActive(freshBrowser);
    assert.deepEqual(restored, reopened);
    assert.deepEqual(restored.drawings.XAUUSD, workspace.drawings.XAUUSD);
    assert.equal(readActive(browser).drawings.BTCUSDT[0].anchors[0].price, 65_000);
    assert.equal(restored.drawings.BTCUSDT.length, count);
  });
}

test('rejects malformed or unsupported import without replacing known-good data', () => {
  const original = defaultWorkspace();
  original.drawings.BTCUSDT = fixtureDrawings('BTC', 5);
  const backup = encodeWorkspace(original);
  const invalidCases = [
    input => { input.version = 2; },
    input => { input.workspace.market = '__proto__'; },
    input => { input.workspace.drawings.BTCUSDT[0].type = 'constructor'; },
    input => { input.workspace.drawings.BTCUSDT[1].id = input.workspace.drawings.BTCUSDT[0].id; },
    input => { input.workspace.drawings.BTCUSDT[0].anchors[0].price = null; },
    input => { input.workspace.drawings.BTCUSDT[0].anchors = []; },
    input => { input.workspace.drawings.BTCUSDT[0].style.color = 'url(https://example.test)'; },
    input => { input.workspace.averages.smoothingDays = -1; },
  ];
  let saved = backup;
  const storage = {
    getItem: key => key === STORAGE_KEY ? saved : null,
    setItem: (_, value) => { saved = value; },
  };
  for (const corrupt of invalidCases) {
    const input = JSON.parse(backup);
    corrupt(input);
    assert.throws(() => saveLayoutCatalog(storage, defaultCatalog(decodeWorkspace(JSON.stringify(input)))));
    assert.deepEqual(readActive(storage), original);
  }
  assert.throws(() => decodeWorkspace('{"format":'));
});

test('upgrades a version 1 browser save and supports explicit replacement of the active layout', () => {
  const legacy = defaultWorkspace();
  legacy.name = 'Legacy layout';
  legacy.market = 'XAUUSD';
  legacy.drawings.XAUUSD = fixtureDrawings('XAU', 2);
  const v1 = encodeWorkspace(legacy);
  const storage = memoryStorage(new Map([[STORAGE_KEY, v1]]));
  const migrated = readLayoutCatalog(storage);
  assert.deepEqual(activeWorkspace(migrated), legacy);
  const twoLayouts = addLayout(migrated, 'second');
  assert.equal(activeWorkspace(twoLayouts).drawings.XAUUSD.length, 0);
  const restored = { ...decodeWorkspace(v1), name: 'Restore target', market: 'BTCUSDT' };
  restored.drawings.BTCUSDT = fixtureDrawings('BTC', 5);
  saveLayoutCatalog(storage, updateActiveLayout(twoLayouts, restored));
  const reopened = readLayoutCatalog(storage);
  assert.deepEqual(activeWorkspace(reopened), restored);
  assert.deepEqual(activeWorkspace({ ...reopened, activeId: migrated.activeId }), legacy);
  assert.deepEqual(decodeWorkspace(encodeWorkspace(activeWorkspace(reopened))), restored);
});

test('synthetic weeks aggregate seven completed daily sessions and fixtures differ by market', () => {
  for (const { daily, weekly } of Object.values(HISTORY)) {
    assert.equal(daily.length, weekly.length * 7);
    for (const [index, candle] of weekly.entries()) {
      const days = daily.slice(index * 7, index * 7 + 7);
      assert.deepEqual(candle, {
        time: days.at(-1).time, open: days[0].open, close: days.at(-1).close,
        high: Math.max(...days.map(day => day.high)), low: Math.min(...days.map(day => day.low)),
      });
    }
  }
  assert.notEqual(HISTORY.BTCUSDT.daily.at(-1).close, HISTORY.XAUUSD.daily.at(-1).close);
});

test('intraday candles use the selected interval and reconstitute the synthetic daily candle', () => {
  const history = HISTORY.BTCUSDT;
  const day = history.daily.at(-1);
  for (const [interval, seconds] of Object.entries(INTERVAL_SECONDS)) {
    if (seconds >= DAY) continue;
    const candles = barsFor(history, interval);
    const session = candles.slice(-DAY / seconds);
    assert.equal(session[0].time, day.time - DAY + seconds);
    assert.equal(session.at(-1).time, day.time);
    assert.equal(session[0].open, day.open);
    assert.equal(session.at(-1).close, day.close);
    assert.equal(Math.max(...session.map(bar => bar.high)), day.high);
    assert.equal(Math.min(...session.map(bar => bar.low)), day.low);
    for (let index = 1; index < session.length; index++) {
      assert.equal(session[index].time - session[index - 1].time, seconds);
      assert.equal(session[index].open, session[index - 1].close);
    }
  }
});

test('an intraday timeframe and minute-precision drawing anchor survive backup and reopen', () => {
  const workspace = defaultWorkspace();
  workspace.intervals.BTCUSDT = '5m';
  const [, level] = fixtureDrawings('BTC', 2);
  level.anchors[0].time += 14 * 3600 + 35 * 60;
  workspace.drawings.BTCUSDT.push(level);
  const saved = decodeWorkspace(encodeWorkspace(workspace));
  const storage = memoryStorage();
  saveLayoutCatalog(storage, defaultCatalog(saved));
  assert.deepEqual(readActive(storage), workspace);
});

// Independent reference uses a closed-form weighted sum for each requested completed value.
function referenceSmma(bars, length, time) {
  const values = bars.filter(bar => bar.time <= time).map(bar => (bar.open + bar.high + bar.low + bar.close) / 4);
  if (values.length < length) return undefined;
  const retain = (length - 1) / length;
  const remaining = values.length - length;
  const seed = values.slice(0, length).reduce((a, b) => a + b) / length;
  return values.slice(length).reduce((sum, value, index) => sum + value / length * retain ** (remaining - 1 - index),
    seed * retain ** remaining);
}

test('the chart MA uses intraday candles and fixed daily mode waits for completion', () => {
  const history = HISTORY.BTCUSDT;
  const lengths = [20, 50, 100, 200];
  const bars = barsFor(history, '5m');
  const beforeClose = bars.at(-2).time;
  const [chart] = calculateAverages(history, '5m', { lengths, mode: 'chart', smoothingDays: 0 });
  const [daily] = calculateAverages(history, '5m', { lengths, mode: 'D', smoothingDays: 5 });
  assert.ok(Math.abs(chart.at(-2).value - referenceSmma(bars, lengths[0], beforeClose)) < 1e-8);
  const dailyCloses = history.daily.filter(day => day.time <= beforeClose).slice(-5);
  const expected = dailyCloses.reduce((sum, day) => sum + referenceSmma(history.daily, lengths[0], day.time), 0) / 5;
  assert.ok(Math.abs(daily.at(-2).value - expected) < 1e-8);
  assert.notEqual(daily.at(-2).value, daily.at(-1).value);
});

test('all four displayed averages agree with independent daily and weekly completed-bar calculations', () => {
  const lengths = [20, 50, 100, 200];
  for (const history of Object.values(HISTORY)) {
    for (const chart of ['D', 'W']) {
      const chartBars = chart === 'D' ? history.daily : history.weekly;
      for (const mode of ['D', 'W', 'chart']) {
        const bars = (mode === 'chart' ? chart : mode) === 'D' ? history.daily : history.weekly;
        for (const smoothingDays of [0, 5]) {
          const output = calculateAverages(history, chart, { lengths, mode, smoothingDays });
          for (const [index, length] of lengths.entries()) {
            for (const { time } of chartBars.slice(-12)) {
              const closes = smoothingDays
                ? history.daily.filter(day => day.time <= time).slice(-smoothingDays).map(day => day.time) : [time];
              const expected = closes.map(close => referenceSmma(bars, length, close))
                .reduce((sum, value) => sum + value, 0) / closes.length;
              const actual = output[index].find(sample => sample.time === time).value;
              assert.ok(Math.abs(expected - actual) < 1e-8, `${chart} ${mode} length ${length} smoothing ${smoothingDays}`);
            }
          }
        }
      }
    }
  }
});

test('a weekly MA is unavailable before its first completed sample and waits for all smoothing days', () => {
  const history = HISTORY.BTCUSDT;
  const [unfiltered] = calculateAverages(history, 'D', { lengths: [2, 4, 8, 16], mode: 'W', smoothingDays: 0 });
  const [filtered] = calculateAverages(history, 'D', { lengths: [2, 4, 8, 16], mode: 'W', smoothingDays: 3 });
  assert.equal(unfiltered[0].time, history.weekly[1].time);
  assert.equal(unfiltered[1].value, unfiltered[0].value);
  assert.equal(filtered[0].time, history.weekly[1].time + DAY * 2);
  assert.ok(Math.abs(filtered[0].value - unfiltered[0].value) < 1e-8);
});

test('markers pair the two adjacent slots and only compare shared, completed timestamps', () => {
  const samples = (values, start = 1) => values.map((value, i) => ({ time: i + start, value }));
  assert.deepEqual(crossoverSignals([
    samples([1, 2, 3, 1, 0]),
    samples([2, 2, 2, 2, 2]),
    samples([10, 5, 6, 7], 2),
    samples([8, 8, 6, 6], 2),
  ]), [
    { time: 3, pair: 0, up: true }, { time: 3, pair: 1, up: false },
    { time: 4, pair: 0, up: false }, { time: 5, pair: 1, up: true },
  ]);
});
