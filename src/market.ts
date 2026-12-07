export const DAY = 86_400;
export const WEEK = 7 * DAY;

export const MARKETS = {
  BTCUSDT: { name: 'Bitcoin / USDT', source: 'Binance reference', base: 24_000, seed: 7283 },
  XAUUSD: { name: 'Gold / US Dollar', source: 'FOREX.com reference', base: 1_620, seed: 1193 },
} as const;

export type Market = keyof typeof MARKETS;
export type Interval = 'D' | 'W';
export type Candle = { time: number; open: number; high: number; low: number; close: number };
export type History = { daily: Candle[]; weekly: Candle[] };
type Headline = { title: string; publisher: string; date: string };

export const HEADLINES: Record<Market, readonly Headline[]> = {
  BTCUSDT: [
    { title: 'Bitcoin ends the demo week near the top of its range', publisher: 'TradingFew demo desk', date: '2026-11-29' },
    { title: 'Synthetic Bitcoin candles show a narrower trading range', publisher: 'TradingFew demo desk', date: '2026-11-27' },
  ],
  XAUUSD: [],
};

// Each timestamp denotes a completed UTC session. Both demo markets use a synthetic seven-day week.
const FIRST_CLOSE = Date.UTC(2020, 0, 7) / 1000;
function makeHistory(market: Market): History {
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

export const barsFor = (history: History, interval: Interval) => interval === 'D' ? history.daily : history.weekly;
export const closeDate = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);
