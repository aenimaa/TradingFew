import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateAverages } from '../src/averages.ts';
import { completedKlines } from '../src/binance.ts';
import { aggregateThreeHours, BINANCE_BTC, DAY, WEEK } from '../src/market.ts';
import { decodeWorkspace, defaultWorkspace, encodeWorkspace } from '../src/workspace.ts';

const day = Date.UTC(2026, 11, 7) / 1000;
const kline = (time, duration, open = 100) => [
  time * 1000, String(open), String(open + 3), String(open - 1), String(open + 1), '0',
  (time + duration) * 1000 - 1, '0', 0, '0', '0', '0',
];

test('Binance candles retain opening timestamps and exclude the forming candle', () => {
  const rows = [kline(day + DAY, DAY, 110), kline(day, DAY), kline(day, DAY)];
  const cutoff = (day + DAY + 120) * 1000;
  assert.deepEqual(completedKlines(rows, cutoff, 'D'), [
    { time: day, closedAt: day + DAY, open: 100, high: 103, low: 99, close: 101 },
  ]);
  assert.deepEqual(completedKlines(rows, (day + DAY) * 1000 - 1, 'D'), []);
  rows[1][2] = '50';
  assert.throws(() => completedKlines(rows, cutoff, 'D'), /invalid candle range/);
});

test('three-hour candles combine complete consecutive Binance hours on UTC boundaries', () => {
  const rows = [0, 1, 2, 4, 5, 6, 7].map((offset, index) => kline(day + offset * 3600, 3600, 100 + index * 10));
  const hours = completedKlines(rows, (day + 8 * 3600) * 1000, '1h');
  assert.deepEqual(aggregateThreeHours(hours), [
    { time: day, closedAt: day + 3 * 3600, open: 100, high: 123, low: 99, close: 121 },
  ]);
});

test('fixed weekly averages on real daily candles do not use values before their close', () => {
  const cutoff = (day + 3 * WEEK) * 1000;
  const weekly = completedKlines([kline(day, WEEK), kline(day + WEEK, WEEK, 140)], cutoff, 'W');
  const daily = completedKlines([
    kline(day + 5 * DAY, DAY), kline(day + 6 * DAY, DAY), kline(day + 7 * DAY, DAY),
  ], cutoff, 'D');
  const [values] = calculateAverages({ daily, weekly, intraday: {} }, 'D', {
    lengths: [1, 2, 3, 4], mode: 'W', smoothingDays: 0,
  });
  assert.deepEqual(values, [
    { time: day + 6 * DAY, value: 100.75 },
    { time: day + 7 * DAY, value: 100.75 },
  ]);
});

test('existing backups open with separate demo and Binance drawing sets', () => {
  const legacy = defaultWorkspace();
  delete legacy.drawings[BINANCE_BTC];
  delete legacy.intervals[BINANCE_BTC];
  legacy.drawings.BTCUSDT.push({
    id: 'legacy-level', type: 'level', label: '', anchors: [{ time: day, price: 99 }],
    style: { color: '#62d8bd', width: 1, dashed: false },
  });
  const restored = decodeWorkspace(encodeWorkspace(legacy));
  assert.equal(restored.drawings.BTCUSDT[0].id, 'legacy-level');
  assert.deepEqual(restored.drawings[BINANCE_BTC], []);
  restored.market = BINANCE_BTC;
  restored.intervals[BINANCE_BTC] = '1h';
  assert.deepEqual(decodeWorkspace(encodeWorkspace(restored)), restored);
});
