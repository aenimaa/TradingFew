import { barsFor, candleCloseTime, type Candle, type History, type Interval, type SessionInterval } from './market.ts';

export type AverageMode = 'chart' | SessionInterval;
export type AverageSettings = {
  lengths: [number, number, number, number];
  mode: AverageMode;
  smoothingDays: number;
};
export const MAX_LENGTH = 1000;
export const MAX_SMOOTHING_DAYS = 365;
export const AVERAGE_COLORS = ['#f44353', '#f69114', '#dfc522', '#47a854'];
export type Sample = { time: number; value: number };
export type LineCoverage = {
  interval: Interval;
  availableBars: number;
  requiredBars: number;
  availableDays: number;
  requiredDays: number;
  points: number;
};

function smma(bars: Candle[], length: number): Sample[] {
  let total = 0;
  let average = 0;
  const samples: Sample[] = [];
  for (const [index, bar] of bars.entries()) {
    const price = (bar.open + bar.high + bar.low + bar.close) / 4;
    if (index < length) {
      total += price;
      if (index + 1 < length) continue;
      average = total / length;
    } else {
      average += (price - average) / length;
    }
    samples.push({ time: candleCloseTime(bar), value: average });
  }
  return samples;
}

function sampleAtCloses(samples: Sample[], bars: Candle[], timestamp: (bar: Candle) => number): Sample[] {
  const aligned: Sample[] = [];
  let next = 0;
  for (const bar of bars) {
    const closedAt = candleCloseTime(bar);
    while (next < samples.length && samples[next].time <= closedAt) next++;
    if (next > 0) aligned.push({ time: timestamp(bar), value: samples[next - 1].value });
  }
  return aligned;
}

function meanOfDays(samples: Sample[], days: number): Sample[] {
  const smoothed: Sample[] = [];
  let sum = 0;
  for (const [index, sample] of samples.entries()) {
    sum += sample.value;
    if (index >= days) sum -= samples[index - days].value;
    if (index + 1 >= days) smoothed.push({ time: sample.time, value: sum / days });
  }
  return smoothed;
}

export function calculateStudy(history: History, interval: Interval, settings: AverageSettings) {
  const basis = settings.mode === 'chart' ? interval : settings.mode;
  const chartBars = barsFor(history, interval);
  const last = chartBars.at(-1);
  const cutoff = last ? candleCloseTime(last) : -Infinity;
  // Counts must describe what can actually appear on the last closed chart bar.
  // A new daily close may still be ahead of the latest completed weekly candle.
  const throughChart = (bar: Candle) => candleCloseTime(bar) <= cutoff;
  const calculationBars = basis === interval ? chartBars : barsFor(history, basis).filter(throughChart);
  const daily = settings.smoothingDays ? history.daily.filter(throughChart) : [];
  const coverage: LineCoverage[] = [];
  const lines = settings.lengths.map(length => {
    const base = smma(calculationBars, length);
    const days = sampleAtCloses(base, daily, candleCloseTime);
    const samples = settings.smoothingDays ? meanOfDays(days, settings.smoothingDays) : base;
    const displayed = sampleAtCloses(samples, chartBars, bar => bar.time);
    coverage.push({
      interval: basis, availableBars: calculationBars.length, requiredBars: length,
      availableDays: days.length, requiredDays: settings.smoothingDays, points: displayed.length,
    });
    return displayed;
  });
  return { lines, coverage };
}

export function calculateAverages(history: History, interval: Interval, settings: AverageSettings) {
  return calculateStudy(history, interval, settings).lines;
}

export function crossoverSignals(displayed: Sample[][]) {
  const signals: { time: number; pair: number; up: boolean }[] = [];
  for (const pair of [0, 1]) {
    const fast = displayed[pair * 2];
    const slow = displayed[pair * 2 + 1];
    const slowByTime = new Map(slow.map(({ time, value }) => [time, value]));
    let previous: number | undefined;
    for (const { time, value } of fast) {
      const other = slowByTime.get(time);
      if (other === undefined) continue;
      const delta = value - other;
      if (previous !== undefined && ((delta > 0 && previous <= 0) || (delta < 0 && previous >= 0))) {
        signals.push({ time, pair, up: delta > 0 });
      }
      previous = delta;
    }
  }
  return signals.sort((a, b) => a.time - b.time);
}
