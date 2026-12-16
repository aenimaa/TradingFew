import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTwelveData } from '../server/twelve-data.ts';
import { TWELVE_GOLD } from '../src/market.ts';
import { decodeWorkspace, defaultWorkspace, encodeWorkspace } from '../src/workspace.ts';

const bar = datetime => ({ datetime, open: '101', high: '103', low: '100', close: '102' });
const weeks = [];
for (let time = Date.UTC(2014, 0, 6); time <= Date.UTC(2026, 8, 28); time += 7 * 86400_000) {
  weeks.push(new Date(time).toISOString().slice(0, 10));
}
const rows = {
  '1day': ['2026-10-02', '2026-10-03', '2026-10-04'],
  '1week': weeks,
  '1h': ['2026-10-04 09:00:00', '2026-10-04 10:00:00', '2026-10-04 11:00:00', '2026-10-04 12:00:00'],
};
const timestamp = (text) => Date.parse(text) / 1000;
const quoteTime = timestamp('2026-10-04T12:59:00Z');
const now = Date.parse('2026-10-04T12:59:59Z');
const key = 'synthetic-server-key';
const signal = new AbortController().signal;

function provider(series = rows, timezone = 'Australia/Sydney') {
  return async (url, options) => {
    assert.equal(url.origin, 'https://api.twelvedata.com');
    assert.equal(url.searchParams.get('symbol'), 'XAU/USD');
    assert.equal(url.searchParams.has('apikey'), false);
    assert.equal(options.headers.Authorization, `apikey ${key}`);
    const interval = url.searchParams.get('interval');
    if (url.pathname === '/quote') {
      assert.equal(interval, '1min');
      return Response.json({ symbol: 'XAU/USD', close: '102.75', timestamp: quoteTime - 60, last_quote_at: quoteTime });
    }
    assert.equal(url.pathname, '/time_series');
    assert.equal(url.searchParams.get('outputsize'), '5000');
    if (interval === '1h') assert.equal(url.searchParams.get('timezone'), 'UTC');
    return Response.json({
      meta: { symbol: 'XAU/USD', interval, exchange_timezone: timezone },
      values: series[interval].map(bar).reverse(),
    });
  };
}

test('gold keeps 2014 weekly labels, waits for session close across DST, and uses the quote timestamp', async () => {
  const { history, quote } = await loadTwelveData(key, '3h', signal, now, provider());
  assert.deepEqual(history.weekly.map(candle => candle.time), weeks.slice(0, -1).map(date => timestamp(date + 'T00:00:00Z')));
  assert.equal(history.daily.at(-1).time, timestamp('2026-10-03T00:00:00Z'));
  assert.deepEqual(history.intraday['3h'], [{
    time: timestamp('2026-10-04T09:00:00Z'), closedAt: timestamp('2026-10-04T12:00:00Z'),
    open: 101, high: 103, low: 100, close: 102,
  }]);
  assert.deepEqual(quote, { price: 102.75, timeMs: quoteTime * 1000 });
  const afterSydneyMidnight = await loadTwelveData(key, 'W', signal, now + 1000, provider());
  assert.equal(afterSydneyMidnight.history.weekly.at(-1).closedAt, now / 1000 + 1);
});

test('gold requires every completed Monday, including the latest exchange-local week', async () => {
  const load = (weekly, at = now) => loadTwelveData(key, 'W', signal, at, provider({ ...rows, '1week': weekly }));
  await assert.rejects(load(['2014-01-06', '2026-09-21']), /Missing week of 2014-01-13/);
  await assert.rejects(load(weeks.filter(date => date !== '2024-12-30')), /Missing week of 2024-12-30/);
  await load(weeks.slice(0, -1));
  await assert.rejects(load(weeks.slice(0, -1), now + 1000), /Missing week of 2026-09-28/);
  await assert.rejects(load([...weeks, '2026-09-21']), /duplicate/);
  await assert.rejects(load([...weeks, '2025-03-04']), /opening date/);
  await assert.rejects(loadTwelveData(key, 'W', signal, now, provider(rows, '')), /timezone/);
  await assert.rejects(loadTwelveData(key, 'W', signal, now, provider(rows, 'Bogus')), /timezone/);
});

test('gold reports truncated history and entitlement errors with no provider diagnostic text', async () => {
  await assert.rejects(loadTwelveData(key, 'W', signal, now, provider({ ...rows, '1week': rows['1week'].slice(1) })),
    /back to January 2014/);
  const denied = async () => Response.json({ status: 'error', code: 403, message: key });
  await assert.rejects(loadTwelveData(key, 'W', signal, now, denied),
    error => error.status === 403 && !error.message.includes(key));
});

test('old layouts gain an independent gold timeframe and drawing set', () => {
  const legacy = defaultWorkspace();
  delete legacy.intervals[TWELVE_GOLD];
  delete legacy.drawings[TWELVE_GOLD];
  legacy.drawings.XAUUSD.push({
    id: 'demo-gold', type: 'level', label: '', anchors: [{ time: timestamp('2014-01-06T00:00:00Z'), price: 99 }],
    style: { color: '#62d8bd', width: 1, dashed: false },
  });
  const restored = decodeWorkspace(encodeWorkspace(legacy));
  assert.equal(restored.intervals[TWELVE_GOLD], 'W');
  assert.deepEqual(restored.drawings[TWELVE_GOLD], []);
  assert.equal(restored.drawings.XAUUSD[0].id, 'demo-gold');
  restored.market = TWELVE_GOLD;
  assert.deepEqual(decodeWorkspace(encodeWorkspace(restored)), restored);
});
