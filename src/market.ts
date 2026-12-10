export const MINUTE = 60;
export const DAY = 86_400;
export const WEEK = 7 * DAY;
export const BINANCE_BTC = 'BINANCE:BTCUSDT';
export const TWELVE_GOLD = 'TWELVEDATA:XAUUSD';
export const INTERVAL_SECONDS = {
  '1m': MINUTE,
  '5m': 300,
  '30m': 1_800,
  '1h': 3_600,
  '3h': 10_800,
  '4h': 14_400,
  D: DAY,
  W: WEEK,
} as const;

export const MARKETS = {
  BTCUSDT: { name: 'Bitcoin / USDT', source: 'Demo data', base: 24_000, seed: 7283 },
  XAUUSD: { name: 'Gold / US Dollar', source: 'Demo data', base: 1_620, seed: 1193 },
  [BINANCE_BTC]: { name: 'Bitcoin / USDT', source: 'Binance Spot' },
  [TWELVE_GOLD]: { name: 'Gold Spot / US Dollar', source: 'Twelve Data aggregate' },
} as const;

export type Market = keyof typeof MARKETS;
export type LiveMarket = typeof BINANCE_BTC | typeof TWELVE_GOLD;
type DemoMarket = Exclude<Market, LiveMarket>;
export type Interval = keyof typeof INTERVAL_SECONDS;
export type SessionInterval = 'D' | 'W';
export type IntradayInterval = Exclude<Interval, SessionInterval>;
export type Candle = { time: number; closedAt?: number; open: number; high: number; low: number; close: number };
export type History = { daily: Candle[]; weekly: Candle[]; intraday?: Partial<Record<IntradayInterval, Candle[]>> };
export type MarketSnapshot = { history: History; quote: { price: number; timeMs: number } };
type Headline = { title: string; publisher: string; date: string };

export const candleCloseTime = (bar: Candle): number => bar.closedAt ?? bar.time;

export const isInterval = (value: unknown): value is Interval =>
  typeof value === 'string' && Object.hasOwn(INTERVAL_SECONDS, value);

export const isLiveMarket = (market: Market): market is LiveMarket => market === BINANCE_BTC || market === TWELVE_GOLD;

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

export const HEADLINES: Record<DemoMarket, readonly Headline[]> = {
  BTCUSDT: [
    { title: 'Bitcoin ends the demo week near the top of its range', publisher: 'TradingFew demo desk', date: '2026-11-29' },
    { title: 'Synthetic Bitcoin candles show a narrower trading range', publisher: 'TradingFew demo desk', date: '2026-11-27' },
  ],
  XAUUSD: [],
};

// Each timestamp denotes a completed UTC session. Both demo markets use a synthetic seven-day week.
const FIRST_CLOSE = Date.UTC(2020, 0, 7) / 1000;
function makeHistory(market: DemoMarket): History {
  const { base, seed } = MARKETS[market];
  const crypto = market === 'BTCUSDT';
  const weeks = crypto ? 360 : 359;
  let state = seed;
  const noise = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  let previous: number = base;
  const daily: Candle[] = [];
  const weekly: Candle[] = [];
  for (let i = 0; i < weeks * 7; i++) {
    const time = FIRST_CLOSE + i * DAY;
    const drift = (crypto ? 1.65 : 0.7) * i / (weeks * 7);
    const wave = Math.sin(i / 36) * 0.11 + Math.sin(i / 13) * 0.055 + Math.sin(i / 105) * 0.19;
    const close = base * (1 + drift + wave + (noise() - 0.5) * 0.05);
    const open = previous * (0.996 + noise() * 0.008);
    const high = Math.max(open, close) * (1.002 + noise() * 0.019);
    const low = Math.min(open, close) * (0.998 - noise() * 0.019);
    daily.push({ time, open, high, low, close });
    previous = close;
    if (i % 7 === 6) {
      const week = daily.slice(i - 6, i + 1);
      weekly.push({
        time,
        open: week[0].open,
        high: Math.max(...week.map(bar => bar.high)),
        low: Math.min(...week.map(bar => bar.low)),
        close,
      });
    }
  }
  return { daily, weekly };
}

export const HISTORY = { BTCUSDT: makeHistory('BTCUSDT'), XAUUSD: makeHistory('XAUUSD') };

const intradayCache = new WeakMap<History, Map<IntradayInterval, Candle[]>>();

function makeIntraday(daily: Candle[], seconds: number): Candle[] {
  // Keep the 1m preview bounded while giving the longer intervals room for MA warmup.
  const sessions = Math.max(14, Math.ceil(2_200 * seconds / DAY));
  const earlyTurn = DAY / 4;
  const lateTurn = DAY * 3 / 4;
  const result: Candle[] = [];

  for (const { time, open, high, low, close } of daily.slice(-sessions)) {
    const [first, second] = close >= open ? [low, high] : [high, low];
    const priceAt = (offset: number) => {
      if (offset < earlyTurn) return open + (first - open) * offset / earlyTurn;
      if (offset < lateTurn) return first + (second - first) * (offset - earlyTurn) / (lateTurn - earlyTurn);
      return second + (close - second) * (offset - lateTurn) / (DAY - lateTurn);
    };

    let openPrice = open;
    for (let end = seconds; end <= DAY; end += seconds) {
      const start = end - seconds;
      const closePrice = end === DAY ? close : priceAt(end);
      let highPrice = Math.max(openPrice, closePrice);
      let lowPrice = Math.min(openPrice, closePrice);
      if (start < earlyTurn && earlyTurn < end) {
        highPrice = Math.max(highPrice, first);
        lowPrice = Math.min(lowPrice, first);
      }
      if (start < lateTurn && lateTurn < end) {
        highPrice = Math.max(highPrice, second);
        lowPrice = Math.min(lowPrice, second);
      }
      result.push({ time: time - DAY + end, open: openPrice, high: highPrice, low: lowPrice, close: closePrice });
      openPrice = closePrice;
    }
  }
  return result;
}

export function barsFor(history: History, interval: Interval): Candle[] {
  if (interval === 'D') return history.daily;
  if (interval === 'W') return history.weekly;
  if (history.intraday) return history.intraday[interval] ?? [];

  let intervals = intradayCache.get(history);
  if (!intervals) {
    intervals = new Map();
    intradayCache.set(history, intervals);
  }
  let candles = intervals.get(interval);
  if (!candles) {
    candles = makeIntraday(history.daily, INTERVAL_SECONDS[interval]);
    intervals.set(interval, candles);
  }
  return candles;
}
