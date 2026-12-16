import assert from 'node:assert/strict';
import test from 'node:test';
import { captureViewport, projectViewport } from '../src/viewport.ts';

const days = [10, 20, 30, 60, 70, 80, 90, 100];

test('panned views keep the same candle and fractional zoom across rolling windows and session gaps', () => {
  const prices = { from: 127, to: 169 };
  const saved = captureViewport(days, { from: 1.25, to: 5.75 }, prices);
  assert.deepEqual(saved.prices, prices);
  assert.deepEqual(projectViewport([...days.slice(1), 110], saved),
    { range: { from: 0.25, to: 4.75 }, clipped: false });
  assert.deepEqual(projectViewport([0, ...days], saved).range, { from: 2.25, to: 6.75 });
});

test('only a view reaching the newest candle follows it, keeping right padding', () => {
  const next = [...days, 110, 120];
  for (const to of [7, 9.5]) {
    const saved = captureViewport(days, { from: 3, to }, null);
    assert.deepEqual(projectViewport(next, saved).range, { from: 5, to: to + 2 });
  }
  const panned = { from: 2, to: 6.9 };
  assert.deepEqual(projectViewport(next, captureViewport(days, panned, null)).range, panned);
});

test('history that has rolled out of the window uses the nearest available candles', () => {
  const saved = captureViewport(days, { from: 0, to: 3 }, null);
  assert.deepEqual(projectViewport(days.slice(4), saved), { range: { from: 0, to: 3 }, clipped: true });
});
