import assert from 'node:assert/strict';
import { calculateAverages, crossoverSignals } from '../../src/averages.ts';
import { HISTORY } from '../../src/market.ts';

// Model the Pine candidate's request and alignment branches with completed synthetic candles.
// This program does not compile or execute Pine.
function rma(candles, length) {
  let value = null;
  return candles.map((candle, index) => {
    const price = ({ open, high, low, close }) => (open + high + low + close) / 4;
    if (index + 1 === length) value = candles.slice(0, length).reduce((sum, bar) => sum + price(bar), 0) / length;
    if (index + 1 > length) value = ((length - 1) * value + price(candle)) / length;
    return value;
  });
}

function smoother(days) {
  const window = [];
  return value => {
    if (days === 0) return value;
    if (value !== null) {
      window.push(value);
      if (window.length > days) window.shift();
    }
    return window.length === days ? window.reduce((sum, sample) => sum + sample, 0) / days : null;
  };
}

function modelLine({ daily, weekly }, chart, mode, days, length) {
  const useWeekly = mode === 'W' || (mode === 'chart' && chart === 'W');
  if (useWeekly && chart === 'W') {
    const values = rma(weekly, length);
    if (!days) return values;
    const smooth = smoother(days);
    let dailyIndex = 0;
    let last = null;
    return weekly.map((bar, index) => {
      while (dailyIndex < daily.length && daily[dailyIndex].time <= bar.time) {
        const slot = daily[dailyIndex].time === bar.time ? index : index - 1;
        last = smooth(values[slot] ?? null);
        dailyIndex++;
      }
      return last;
    });
  }
  if (useWeekly) {
    const values = rma(weekly, length);
    const smooth = smoother(days);
    let reported = 0;
    return daily.map(bar => {
      while (reported + 1 < weekly.length && bar.time > weekly[reported].time) reported++;
      // Exercise the guard with a developing weekly response even where historical merging would carry the prior bar.
      const completed = weekly[reported].time <= bar.time ? reported : reported - 1;
      return smooth(values[completed] ?? null);
    });
  }
  const smooth = smoother(days);
  const values = rma(daily, length).map(smooth);
  if (chart === 'D') return values;
  let finalDay = -1;
  return weekly.map(bar => {
    while (finalDay + 1 < daily.length && daily[finalDay + 1].time <= bar.time) finalDay++;
    return values[finalDay] ?? null;
  });
}

function modelMarkers(values, candles) {
  const markers = [];
  for (const pair of [0, 1]) {
    let previous;
    for (const [index, { time }] of candles.entries()) {
      const fast = values[pair * 2][index];
      const slow = values[pair * 2 + 1][index];
      if (fast === null || slow === null) continue;
      // Ignore roundoff smaller than the comparison tolerance at an exact tie.
      const delta = Math.abs(fast - slow) < 1e-10 ? 0 : fast - slow;
      if (previous !== undefined && delta !== 0 && (delta > 0 ? previous <= 0 : previous >= 0)) {
        markers.push({ time, pair, up: delta > 0 });
      }
      previous = delta;
    }
  }
  return markers.sort((first, second) => first.time - second.time);
}

function withShortWeeks(history) {
  const daily = history.daily.filter((_, index) => index % 7 !== 6 || index % 21 === 20);
  let start = 0;
  const weekly = history.weekly.map(({ time }) => {
    let end = start;
    while (end < daily.length && daily[end].time <= time) end++;
    const days = daily.slice(start, end);
    start = end;
    return {
      time, open: days[0].open, close: days.at(-1).close,
      high: Math.max(...days.map(bar => bar.high)), low: Math.min(...days.map(bar => bar.low)),
    };
  });
  return { daily, weekly };
}

let combinations = 0;
let samples = 0;
let markers = 0;
const fixtures = { ...HISTORY, shortWeeks: withShortWeeks(HISTORY.XAUUSD) };
for (const [fixture, history] of Object.entries(fixtures)) {
  for (const chart of ['D', 'W']) {
    const candles = chart === 'D' ? history.daily : history.weekly;
    const indices = new Map(candles.map(({ time }, index) => [time, index]));
    for (const mode of ['D', 'W', 'chart']) {
      for (const lengths of [[20, 50, 100, 200], [3, 7, 9, 13]]) {
        for (const smoothingDays of [0, 1, 5, 13, 365]) {
          const settings = { mode, lengths, smoothingDays };
          const label = `${fixture} ${chart} ${mode} ${lengths} ${smoothingDays}`;
          const values = lengths.map(length => modelLine(history, chart, mode, smoothingDays, length));
          const expected = calculateAverages(history, chart, settings);
          for (const [slot, series] of expected.entries()) {
            assert.equal(values[slot].filter(value => value !== null).length, series.length, label);
            for (const { time, value } of series) {
              const actual = values[slot][indices.get(time)];
              assert.ok(actual !== null && Math.abs(actual - value) < 1e-8, `${label} slot ${slot + 1} time ${time}`);
              samples++;
            }
          }
          const signals = crossoverSignals(expected);
          assert.deepEqual(modelMarkers(values, candles), signals, label);
          markers += signals.length;
          combinations++;
        }
      }
    }
  }
}

console.log(`Matched ${combinations} fixture cases, ${samples} completed values, and ${markers} crossover markers.`);
