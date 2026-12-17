import { MAX_LENGTH, MAX_SMOOTHING_DAYS, type AverageSettings } from './averages.ts';
import { BINANCE_BTC, MARKETS, MINUTE, TWELVE_GOLD, isInterval, type Interval, type Market } from './market.ts';

export const DRAWING_TYPES = {
  zone: { label: 'Price zone', points: 2 },
  level: { label: 'Level', points: 1 },
  trend: { label: 'Trend line', points: 2 },
  fib: { label: 'Fib retracement', points: 2 },
  channel: { label: 'Parallel channel', points: 3 },
} as const;

export type DrawingType = keyof typeof DRAWING_TYPES;
export type Anchor = { time: number; price: number };
export type Drawing = {
  id: string;
  type: DrawingType;
  anchors: Anchor[];
  label: string;
  style: { color: string; width: number; dashed: boolean };
};
export type Workspace = {
  name: string;
  market: Market;
  intervals: Record<Market, Interval>;
  averages: AverageSettings;
  drawings: Record<Market, Drawing[]>;
};
export type LayoutCatalog = { activeId: string; layouts: Record<string, Workspace> };

const FORMAT = 'tradingfew.workspace';
const CATALOG_FORMAT = 'tradingfew.layouts';
export const STORAGE_KEY = 'tradingfew.workspace';
export const MAX_BACKUP_SIZE = 4_000_000;
const byteSize = (data: string) => new TextEncoder().encode(data).length;
export const defaultWorkspace = (): Workspace => ({
  name: 'Market study',
  market: 'BTCUSDT',
  intervals: { BTCUSDT: 'D', XAUUSD: 'W', [BINANCE_BTC]: 'D', [TWELVE_GOLD]: 'W' },
  averages: { lengths: [20, 50, 100, 200], mode: 'chart', smoothingDays: 0 },
  drawings: { BTCUSDT: [], XAUUSD: [], [BINANCE_BTC]: [], [TWELVE_GOLD]: [] },
});

export function validAnchors(type: DrawingType, anchors: Anchor[]) {
  return anchors.length === DRAWING_TYPES[type].points
    && anchors.every(({ time, price }) => Number.isInteger(time) && time % MINUTE === 0
      && time >= 0 && time <= Date.UTC(2100, 0, 1) / 1000
      && Number.isFinite(price) && price > 0 && price <= 1e9)
    && (type !== 'channel' || anchors[0].time !== anchors[1].time);
}

export const encodeWorkspace = (workspace: Workspace, spacing?: number) =>
  JSON.stringify({ format: FORMAT, version: 1, workspace }, null, spacing);

export function activeWorkspace(catalog: LayoutCatalog): Workspace {
  return catalog.layouts[catalog.activeId];
}

export function updateActiveLayout(catalog: LayoutCatalog, workspace: Workspace): LayoutCatalog {
  return { ...catalog, layouts: { ...catalog.layouts, [catalog.activeId]: workspace } };
}

export function addLayout(catalog: LayoutCatalog, id: string): LayoutCatalog {
  const names = new Set(Object.values(catalog.layouts).map(workspace => workspace.name));
  let serial = 1;
  while (names.has(`Layout ${serial}`)) serial++;
  return {
    activeId: id,
    layouts: { ...catalog.layouts, [id]: { ...defaultWorkspace(), name: `Layout ${serial}` } },
  };
}

function requireValid(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error(detail);
}

function record(input: unknown, detail: string): Record<string, unknown> {
  requireValid(input && typeof input === 'object' && !Array.isArray(input), detail);
  return input as Record<string, unknown>;
}

const integerBetween = (value: unknown, minimum: number, maximum: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum;

function readDrawings(value: unknown): Drawing[] {
  requireValid(Array.isArray(value), 'The backup is missing a drawing list.');
  const ids = new Set<string>();
  return value.map(input => {
    const { id, type, anchors, label, style } = record(input, 'A drawing is malformed.');
    requireValid(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) && !ids.has(id),
      'A drawing ID is invalid or duplicated.');
    requireValid(typeof type === 'string' && Object.hasOwn(DRAWING_TYPES, type), 'A drawing tool is unsupported.');
    requireValid(typeof label === 'string' && label.length <= 80, 'A drawing label is invalid.');
    requireValid(Array.isArray(anchors), 'A drawing is missing its anchors.');
    const points = anchors.map(point => {
      const { time, price } = record(point, 'A drawing anchor is malformed.');
      requireValid(typeof time === 'number' && typeof price === 'number', 'A drawing anchor is invalid.');
      return { time, price };
    });
    const drawingType = type as DrawingType;
    requireValid(validAnchors(drawingType, points), 'A drawing has invalid time or price anchors.');
    const { color, width, dashed } = record(style, 'A drawing style is malformed.');
    requireValid(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
      && integerBetween(width, 1, 5) && typeof dashed === 'boolean', 'A drawing style is invalid.');
    ids.add(id);
    return { id, type: drawingType, anchors: points, label, style: { color, width, dashed } };
  });
}

function readWorkspacePayload(payload: unknown): Workspace {
  const { name, market, intervals, averages, drawings } = record(payload, 'The backup has no workspace.');
  requireValid(typeof name === 'string' && name.trim().length > 0 && name.length <= 48, 'The layout name is invalid.');
  requireValid(typeof market === 'string' && Object.hasOwn(MARKETS, market), 'The selected symbol is unsupported.');
  const periods = record(intervals, 'The chart timeframes are missing.');
  const binancePeriod = periods[BINANCE_BTC] === undefined ? 'D' : periods[BINANCE_BTC];
  const goldPeriod = periods[TWELVE_GOLD] === undefined ? 'W' : periods[TWELVE_GOLD];
  requireValid(isInterval(periods.BTCUSDT) && isInterval(periods.XAUUSD) && isInterval(binancePeriod)
    && isInterval(goldPeriod), 'A chart timeframe is invalid.');
  const { lengths, mode, smoothingDays } = record(averages, 'The indicator settings are missing.');
  requireValid(Array.isArray(lengths) && lengths.length === 4 && lengths.every(value => integerBetween(value, 1, MAX_LENGTH)),
    'The moving-average lengths are invalid.');
  requireValid(mode === 'chart' || mode === 'D' || mode === 'W', 'The indicator timeframe is invalid.');
  requireValid(integerBetween(smoothingDays, 0, MAX_SMOOTHING_DAYS), 'The smoothing window is invalid.');
  const sets = record(drawings, 'The drawing lists are missing.');
  return {
    name,
    market: market as Market,
    intervals: { BTCUSDT: periods.BTCUSDT, XAUUSD: periods.XAUUSD, [BINANCE_BTC]: binancePeriod, [TWELVE_GOLD]: goldPeriod },
    averages: { lengths: [lengths[0], lengths[1], lengths[2], lengths[3]], mode, smoothingDays },
    drawings: {
      BTCUSDT: readDrawings(sets.BTCUSDT),
      XAUUSD: readDrawings(sets.XAUUSD),
      [BINANCE_BTC]: sets[BINANCE_BTC] === undefined ? [] : readDrawings(sets[BINANCE_BTC]),
      [TWELVE_GOLD]: sets[TWELVE_GOLD] === undefined ? [] : readDrawings(sets[TWELVE_GOLD]),
    },
  };
}

function decodeWorkspaceEnvelope(envelope: Record<string, unknown>) {
  requireValid(envelope.format === FORMAT && envelope.version === 1, 'This backup format or version is unsupported.');
  return readWorkspacePayload(envelope.workspace);
}

export function decodeWorkspace(json: string): Workspace {
  requireValid(byteSize(json) <= MAX_BACKUP_SIZE, 'This backup exceeds the import size limit.');
  let input: unknown;
  try {
    input = JSON.parse(json);
  } catch {
    throw new Error('The backup is not valid JSON.');
  }
  return decodeWorkspaceEnvelope(record(input, 'The backup is malformed.'));
}

export const defaultCatalog = (workspace = defaultWorkspace()): LayoutCatalog =>
  ({ activeId: 'initial', layouts: { initial: workspace } });

export function checkBackupSize(catalog: LayoutCatalog) {
  requireValid(byteSize(encodeWorkspace(activeWorkspace(catalog))) <= MAX_BACKUP_SIZE,
    'The layout exceeds the available backup size.');
}

export function encodeLayoutCatalog(catalog: LayoutCatalog, revision?: number) {
  checkBackupSize(catalog);
  return JSON.stringify({ format: CATALOG_FORMAT, version: 1, revision, ...catalog });
}

export function decodeLayoutCatalog(raw: string | null, salvage = false): LayoutCatalog {
  if (raw === null) return defaultCatalog();
  const envelope = record(JSON.parse(raw), 'The local layout data is malformed.');
  if (envelope.format === FORMAT) return defaultCatalog(decodeWorkspaceEnvelope(envelope));
  const { format, version, activeId, layouts } = envelope;
  requireValid(format === CATALOG_FORMAT && version === 1, 'The local layout version is unsupported.');
  const entries = Object.entries(record(layouts, 'The local layouts are missing.'));
  const valid = new Map<string, Workspace>();
  for (const [id, value] of entries) {
    try {
      valid.set(id, readWorkspacePayload(value));
    } catch (error) {
      if (!salvage) throw error;
    }
  }
  const current = typeof activeId === 'string' && valid.has(activeId) ? activeId
    : salvage ? valid.keys().next().value : undefined;
  requireValid(current !== undefined, 'The active layout is missing.');
  return { activeId: current, layouts: Object.fromEntries(valid) };
}

export function appendLayout(catalog: LayoutCatalog, id: string, layout: Workspace, copy = false): LayoutCatalog {
  const names = new Set(Object.values(catalog.layouts).map(item => item.name));
  let name = layout.name;
  for (let serial = 1; (serial === 1 && copy) || names.has(name); serial++) {
    const suffix = serial === 1 ? ' (copy)' : ` (copy ${serial})`;
    name = layout.name.slice(0, 48 - suffix.length) + suffix;
  }
  return { activeId: id, layouts: { ...catalog.layouts, [id]: { ...layout, name } } };
}
