import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateAverages } from '../src/averages.ts';
import { completedKlines, loadBinance } from '../src/binance.ts';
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

test('one-minute smoothing requests only reachable extra history and stops on a short page', async () => {
  const cutoff = day + DAY / 2;
  const run = async (smoothingDays, mode = 'chart', size = 1000, lengths = [20, 50, 100, 200]) => {
    let pages = 0;
    const request = async url => {
      if (url.pathname.endsWith('/time')) return Response.json({ serverTime: cutoff * 1000 });
      if (url.pathname.endsWith('/trades')) return Response.json([{ price: '105', time: cutoff * 1000 }]);
      assert.equal(url.searchParams.get('limit'), '1000');
      const interval = url.searchParams.get('interval');
      if (interval === '1w') return Response.json([kline(day - WEEK, WEEK)]);
      if (interval === '1d') return Response.json(Array.from({ length: 40 }, (_, i) => kline(day - (40 - i) * DAY, DAY)));
      assert.equal(interval, '1m');
      const last = Math.floor(Number(url.searchParams.get('endTime')) / 60000) * 60;
      assert.equal(last, cutoff - pages * size * 60);
      pages++;
      return Response.json(Array.from({ length: size }, (_, i) => kline(last - (size - i - 1) * 60, 60)));
    };
    const settings = { mode, lengths, smoothingDays };
    const { history } = await loadBinance('1m', new AbortController().signal, settings, request);
    return { pages, points: calculateAverages(history, '1m', settings).map(line => line.length) };
  };
  assert.equal((await run(5)).pages, 10);
  assert.deepEqual(await run(10), { pages: 14, points: [721, 721, 721, 721] });
  assert.equal((await run(10, 'D')).pages, 10);
  assert.equal((await run(10, 'chart', 300)).pages, 1);
  assert.deepEqual(await run(365), { pages: 10, points: [0, 0, 0, 0] });
  assert.deepEqual(await run(11, 'chart', 1000, [20, 50, 200, 1000]),
    { pages: 16, points: [721, 721, 721, 0] });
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
