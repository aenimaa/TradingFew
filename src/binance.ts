import { INTERVAL_SECONDS, type Candle, type History, type Interval } from './market.ts';

const BASE_URL = 'https://data-api.binance.vision/api/v3/';
const PAGE_SIZE = 1_000;
const WINDOWS = {
  '1m': { native: '1m', pages: 10 },
  '5m': { native: '5m', pages: 3 },
  '30m': { native: '30m', pages: 2 },
  '1h': { native: '1h', pages: 2 },
  '3h': { native: '1h', pages: 4 },
  '4h': { native: '4h', pages: 2 },
} as const;

export type BinanceSnapshot = { history: History; trade: { price: number; timeMs: number } };

function epochMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function price(value: unknown) {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('Binance returned an invalid price.');
  return parsed;
}

export function completedKlines(payload: unknown, cutoffMs: number, interval: Interval): Candle[] {
  if (!Array.isArray(payload) || payload.length > PAGE_SIZE) throw new Error('Binance returned an invalid candle page.');
  const seconds = INTERVAL_SECONDS[interval];
  const byTime = new Map<number, Candle>();
  for (const row of payload) {
    if (!Array.isArray(row) || row.length !== 12 || !epochMs(row[0]) || !epochMs(row[6])
      || row[0] % 60_000 !== 0 || row[6] + 1 - row[0] !== seconds * 1000) {
      throw new Error('Binance returned an invalid candle time.');
    }
    if (row[6] >= cutoffMs) continue;

    const time = row[0] / 1000;
    const [open, high, low, close] = row.slice(1, 5).map(price);
    if (low > Math.min(open, close) || high < Math.max(open, close)) {
      throw new Error('Binance returned an invalid candle range.');
    }
    byTime.set(time, { time, closedAt: (row[6] + 1) / 1000, open, high, low, close });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function aggregateThreeHours(hours: Candle[]): Candle[] {
  const result: Candle[] = [];
  const hour = INTERVAL_SECONDS['1h'];
  const period = INTERVAL_SECONDS['3h'];
  for (let index = 0; index + 2 < hours.length; index++) {
    const [first, middle, last] = hours.slice(index, index + 3);
    if (first.time % period !== 0 || middle.time !== first.time + hour || last.time !== middle.time + hour) continue;
    result.push({
      time: first.time, closedAt: last.closedAt, open: first.open, close: last.close,
      high: Math.max(first.high, middle.high, last.high), low: Math.min(first.low, middle.low, last.low),
    });
    index += 2;
  }
  return result;
}

export async function loadBinance(interval: Interval, signal: AbortSignal): Promise<BinanceSnapshot> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  async function get(path: string, params = new URLSearchParams()): Promise<unknown> {
    const url = new URL(path, BASE_URL);
    url.search = params.toString();
    const response = await fetch(url, { signal: requestSignal, credentials: 'omit', cache: 'no-store' });
    if (response.status === 451 || response.status === 403) throw new Error(`Binance denied access (HTTP ${response.status}).`);
    if (response.status === 429 || response.status === 418) throw new Error('Binance is rate-limiting requests. Try again later.');
    if (!response.ok) throw new Error(`Binance returned HTTP ${response.status}.`);
    return response.json();
  }

  const clock = await get('time');
  const serverTime = typeof clock === 'object' && clock !== null && 'serverTime' in clock ? clock.serverTime : undefined;
  if (!epochMs(serverTime)) throw new Error('Binance did not return a valid exchange clock.');
  const cutoffMs = serverTime;

  async function historyPages(native: Exclude<Interval, '3h'>, pages: number): Promise<Candle[]> {
    const batches: Candle[][] = [];
    const nativeName = native === 'D' ? '1d' : native === 'W' ? '1w' : native;
    let endTime = cutoffMs;
    for (let page = 0; page < pages; page++) {
      const payload = await get('klines', new URLSearchParams({
        symbol: 'BTCUSDT', interval: nativeName, limit: String(PAGE_SIZE), timeZone: '0', endTime: String(endTime),
      }));
      const candles = completedKlines(payload, cutoffMs, native);
      if (!candles.length) break;
      const oldest = candles[0].time * 1000;
      if (candles[candles.length - 1].time * 1000 > endTime) throw new Error('Binance returned overlapping candle pages.');
      batches.unshift(candles);
      if ((payload as unknown[]).length < PAGE_SIZE || oldest === 0) break;
      endTime = oldest - 1;
    }
    return batches.flat();
  }

  function intradayHistory() {
    if (interval === 'D' || interval === 'W') return Promise.resolve([]);
    const { native, pages } = WINDOWS[interval];
    return historyPages(native, pages).then(bars => interval === '3h' ? aggregateThreeHours(bars) : bars);
  }

  const [daily, weekly, intraday, trades] = await Promise.all([
    historyPages('D', 2), historyPages('W', 1), intradayHistory(),
    get('trades', new URLSearchParams({ symbol: 'BTCUSDT', limit: '1' })),
  ]);
  const trade = Array.isArray(trades) ? trades[0] : undefined;
  if (!trade || !epochMs(trade.time)) throw new Error('Binance did not return a valid last trade.');
  const selected = interval === 'D' ? daily : interval === 'W' ? weekly : intraday;
  if (!daily.length || !weekly.length || !selected.length) throw new Error('Binance returned insufficient completed candles.');

  return {
    history: {
      daily, weekly, intraday: interval === 'D' || interval === 'W' ? {} : { [interval]: intraday },
    },
    trade: { price: price(trade.price), timeMs: trade.time },
  };
}
