import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateStudy, crossoverSignals } from '../src/averages.ts';
import { DAY, MINUTE } from '../src/market.ts';

const midnight = Date.UTC(2026, 11, 10) / 1000;
const settings = { lengths: [20, 50, 100, 200], mode: 'chart', smoothingDays: 5 };
function bars(count, span, end) {
  return Array.from({ length: count }, (_, i) => {
    const time = end - (count - i) * span;
    return { time, closedAt: time + span, open: 100, high: 102, low: 98, close: 100 };
  });
}
const daily = bars(150, DAY, midnight);
function study(count, days) {
  const minutes = bars(count, MINUTE, midnight + DAY / 2);
  return calculateStudy({ daily, weekly: [], intraday: { '1m': minutes } }, '1m', { ...settings, smoothingDays: days });
}

test('one-minute history reports exactly how many completed daily samples can be used', () => {
  const short = study(5000, 5);
  assert.deepEqual(short.coverage.map(c => c.availableDays), [3, 3, 3, 3]);
  assert.deepEqual(short.coverage.map(c => c.requiredDays), [5, 5, 5, 5]);
  assert.deepEqual(short.lines.map(line => line.length), [0, 0, 0, 0]);
  assert.deepEqual(crossoverSignals(short.lines), []);
  assert.deepEqual(study(10000, 5).coverage.map(c => c.points), [3601, 3601, 3601, 3601]);
  assert.deepEqual(study(10000, 10).coverage.map(c => c.availableDays), [7, 7, 7, 7]);
  assert.deepEqual(study(10000, 10).coverage.map(c => c.points), [0, 0, 0, 0]);
  assert.deepEqual(study(5000, 0).coverage.map(c => c.points), [4981, 4951, 4901, 4801]);
});

test('a late seed can miss a daily boundary independently for each length', () => {
  const result = study(720 + 50, 1);
  assert.deepEqual(result.coverage.map(c => c.availableDays), [1, 1, 0, 0]);
  assert.deepEqual(result.coverage.map(c => c.requiredBars), settings.lengths);
  assert.deepEqual(result.coverage.map(c => c.points), [721, 721, 0, 0]);
});

test('only trading sessions through the last chart close count, with no weekend fill', () => {
  const sessions = daily.filter(bar => ![0, 6].includes(new Date(bar.time * 1000).getUTCDay()));
  const weekly = bars(4, 7 * DAY, Date.UTC(2026, 11, 7) / 1000);
  const result = calculateStudy({ daily: sessions, weekly }, 'W',
    { mode: 'D', lengths: [1, 2, 100, 200], smoothingDays: 5 });
  const count = sessions.filter(bar => bar.closedAt <= weekly.at(-1).closedAt).length;
  assert.ok(count < sessions.length);
  assert.deepEqual(result.coverage.map(c => c.availableBars), [count, count, count, count]);
  assert.deepEqual(result.coverage.map(c => c.availableDays), [count, count - 1, count - 99, 0]);
  assert.equal(result.coverage[3].points, 0);
  assert.equal(result.lines[0].at(-1).time, weekly.at(-1).time);
});
