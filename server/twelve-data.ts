import {
  aggregateThreeHours, INTERVAL_SECONDS, WEEK, type Candle, type Interval, type MarketSnapshot,
} from '../src/market.ts';

const SYMBOL = 'XAU/USD';
const API = 'https://api.twelvedata.com/';
const GOLD_FIRST_FULL_WEEK = Date.UTC(2014, 0, 6) / 1000;
const MAX_ROWS = 5_000;
const NATIVE_INTERVAL = {
  '1m': '1min', '5m': '5min', '30m': '30min', '1h': '1h', '3h': '1h', '4h': '4h', D: '1day', W: '1week',
} as const;

export class TwelveDataError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function invalid(detail: string): never {
  throw new TwelveDataError(502, `Twelve Data returned ${detail}.`);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('an invalid response');
  return value as Record<string, unknown>;
}

function price(value: unknown) {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) invalid('an invalid price');
  return parsed;
}

function providerError(status: number): never {
  if (status === 401) throw new TwelveDataError(401, 'Twelve Data rejected the local API key.');
  if (status === 403 || status === 451) {
    throw new TwelveDataError(403, 'Twelve Data denied access to XAU/USD. Check the key’s market data access.');
  }
  if (status === 429) throw new TwelveDataError(429, 'Twelve Data’s API credit limit was reached. Try again later.');
  throw new TwelveDataError(502, `Twelve Data returned an API error (${status}).`);
}

function sessionClock(zone: string) {
  const format = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' });
  const offsetAt = (seconds: number) => {
    const offset = format.formatToParts(seconds * 1000).find(part => part.type === 'timeZoneName')?.value;
    if (offset === 'GMT') return 0;
    const match = offset?.match(/^GMT([+-])(\d{2}):(\d{2})$/);
    if (!match) invalid('an unsupported session timezone');
    return (match[1] === '+' ? 1 : -1) * (Number(match[2]) * 3600 + Number(match[3]) * 60);
  };
  // Resolve the exchange's next calendar boundary, including weeks that cross daylight saving.
  return (calendarMidnight: number) => calendarMidnight - offsetAt(calendarMidnight - offsetAt(calendarMidnight));
}

function validateGoldWeeks(weekly: Candle[], cutoff: number, sessionTime: (time: number) => number) {
  // The reference series labels weeks by the Monday opening date. Check
  // every completed exchange-local week, including a missing final week.
  const opens = new Set(weekly.map(bar => bar.time));
  if (!opens.has(GOLD_FIRST_FULL_WEEK)) {
    invalid('no weekly XAU/USD history back to January 2014');
  }
  for (let time = GOLD_FIRST_FULL_WEEK; sessionTime(time + WEEK) <= cutoff; time += WEEK) {
    if (!opens.has(time)) {
      invalid(`incomplete XAU/USD history. Missing week of ${new Date(time * 1000).toISOString().slice(0, 10)}`);
    }
  }
}

function completedCandles(payload: Record<string, unknown>, cutoff: number, interval: Exclude<Interval, '3h'>): Candle[] {
  const meta = record(payload.meta);
  if (meta.symbol !== SYMBOL || meta.interval !== NATIVE_INTERVAL[interval]
    || !Array.isArray(payload.values) || payload.values.length > MAX_ROWS) invalid('an unexpected XAU/USD series');
  const session = interval === 'D' || interval === 'W';
  let toSessionTime;
  if (session) {
    if (typeof meta.exchange_timezone !== 'string' || !meta.exchange_timezone) invalid('no exchange timezone for XAU/USD');
    try {
      toSessionTime = sessionClock(meta.exchange_timezone);
    } catch {
      invalid('an unsupported session timezone');
    }
  }
  const span = INTERVAL_SECONDS[interval];
  const candles = new Map<number, Candle>();
  for (const value of payload.values) {
    const { datetime, open, high, low, close } = record(value);
    if (typeof datetime !== 'string') invalid('an invalid candle time');
    const iso = session ? `${datetime}T00:00:00Z` : `${datetime.replace(' ', 'T')}Z`;
    const time = Date.parse(iso) / 1000;
    if (!Number.isFinite(time) || time % 60 !== 0
      || new Date(time * 1000).toISOString().replace('.000Z', 'Z') !== iso) invalid('an invalid candle time');
    // Keep daily and weekly chart labels on the provider dates, and use the actual close for MA sampling.
    const closedAt = toSessionTime ? toSessionTime(time + span) : time + span;
    if (closedAt > cutoff) continue;
    if (interval === 'W' && (time - GOLD_FIRST_FULL_WEEK) % WEEK !== 0) invalid('an unexpected XAU/USD week opening date');
    if (candles.has(time)) invalid('a duplicate candle time');
    const bar = { time, closedAt, open: price(open), high: price(high), low: price(low), close: price(close) };
    if (bar.low > Math.min(bar.open, bar.close) || bar.high < Math.max(bar.open, bar.close)) invalid('an invalid candle range');
    candles.set(time, bar);
  }
  const result = [...candles.values()].sort((a, b) => a.time - b.time);
  if (interval === 'W' && toSessionTime) validateGoldWeeks(result, cutoff, toSessionTime);
  return result;
}

export async function loadTwelveData(
  key: string, interval: Interval, signal: AbortSignal, now = Date.now(), request: typeof fetch = fetch,
): Promise<MarketSnapshot> {
  const scope = new AbortController();
  const requestSignal = AbortSignal.any([signal, scope.signal, AbortSignal.timeout(20_000)]);
  async function get(path: 'time_series' | 'quote', params: Record<string, string>) {
    const url = new URL(path, API);
    url.search = new URLSearchParams({ symbol: SYMBOL, ...params }).toString();
    const response = await request(url, {
      headers: { Authorization: `apikey ${key}` }, signal: requestSignal, redirect: 'error', cache: 'no-store',
    });
    if (!response.ok) providerError(response.status);
    const body = record(await response.json());
    if (body.status === 'error') providerError(typeof body.code === 'number' ? body.code : 502);
    return body;
  }
  async function history(selected: Exclude<Interval, '3h'>, params: Record<string, string>) {
    const body = await get('time_series', { interval: NATIVE_INTERVAL[selected], outputsize: String(MAX_ROWS), ...params });
    return completedCandles(body, now / 1000, selected);
  }
  const intradayInterval = interval === 'D' || interval === 'W' ? null : interval;
  try {
    const [daily, weekly, smallerBars, quote] = await Promise.all([
      history('D', {}),
      history('W', { start_date: '2010-01-01' }),
      intradayInterval && history(intradayInterval === '3h' ? '1h' : intradayInterval,
        { timezone: 'UTC' }),
      get('quote', { interval: '1min', timezone: 'UTC' }),
    ]);
    const intraday = interval === '3h' && smallerBars ? aggregateThreeHours(smallerBars) : smallerBars;
    if (daily.length < 2 || (intradayInterval && !intraday?.length)) invalid('insufficient completed candles');
    const time = quote.last_quote_at ?? quote.timestamp;
    if (quote.symbol !== SYMBOL || typeof time !== 'number' || !Number.isSafeInteger(time)
      || time <= 0 || time * 1000 > now + 60_000) invalid('an invalid minute quote');
    return {
      history: { daily, weekly, intraday: intradayInterval && intraday ? { [intradayInterval]: intraday } : {} },
      quote: { price: price(quote.close), timeMs: time * 1000 },
    };
  } finally {
    scope.abort();
  }
}
