import {
  CandlestickSeries, ColorType, CrosshairMode, LineSeries, LineStyle, createChart, createSeriesMarkers,
  type IPrimitivePaneRenderer, type ISeriesPrimitive, type Logical, type SeriesAttachedParameter,
  type SeriesMarker, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { AVERAGE_COLORS, calculateStudy, crossoverSignals, type AverageSettings, type LineCoverage } from './averages.ts';
import { barsFor, DAY, INTERVAL_SECONDS, MINUTE, type Candle, type History, type Interval } from './market.ts';
import { captureViewport, projectViewport, type Viewport } from './viewport.ts';
import type { Anchor, Drawing } from './workspace.ts';

type Point = { x: number; y: number };
type Line = { start: Point; end: Point; dashed?: boolean; label?: string };
type Shape = { points: Point[]; lines: Line[]; fill?: Point[] };

const point = (x: number, y: number): Point => ({ x, y });
const line = (start: Point, end: Point): Line => ({ start, end });
const RETRACEMENTS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

function shapeFor(drawing: Drawing, points: Point[], width: number): Shape {
  const [a, b, c] = points;
  switch (drawing.type) {
    case 'level':
      return { points, lines: [line(point(0, a.y), point(width, a.y))] };
    case 'trend':
      return { points, lines: [line(a, b)] };
    case 'zone': {
      const topRight = point(b.x, a.y);
      const bottomLeft = point(a.x, b.y);
      return {
        points,
        lines: [line(a, topRight), line(topRight, b), line(b, bottomLeft), line(bottomLeft, a)],
        fill: [a, topRight, b, bottomLeft],
      };
    }
    case 'fib':
      return {
        points,
        lines: RETRACEMENTS.map(ratio => {
          const y = a.y + (b.y - a.y) * ratio;
          return { start: point(Math.min(a.x, b.x), y), end: point(Math.max(a.x, b.x), y), label: String(ratio) };
        }),
      };
    case 'channel': {
      const offset = c.y - (a.y + (b.y - a.y) * (c.x - a.x) / (b.x - a.x));
      const farA = point(a.x, a.y + offset);
      const farB = point(b.x, b.y + offset);
      return {
        points,
        fill: [a, b, farB, farA],
        lines: [line(a, b), line(farA, farB), {
          start: point(a.x, a.y + offset / 2), end: point(b.x, b.y + offset / 2), dashed: true,
        }],
      };
    }
  }
}

function distanceToLine(p: Point, { start, end }: Line) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const squareLength = dx * dx + dy * dy;
  const fraction = squareLength === 0 ? 0
    : Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.y - start.y) * dy) / squareLength));
  return Math.hypot(p.x - start.x - dx * fraction, p.y - start.y - dy * fraction);
}

function contains(p: Point, polygon: Point[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

class DrawingLayer implements ISeriesPrimitive<Time> {
  drawings: Drawing[] = [];
  selected: string | null = null;
  preview: Drawing | null = null;
  requestUpdate: () => void = () => {};
  private readonly views = [{ renderer: () => ({ draw: this.draw }) }];

  constructor(private project: (anchor: Anchor) => Point | null, private paneWidth: () => number) {}

  attached({ requestUpdate }: SeriesAttachedParameter<Time>) { this.requestUpdate = requestUpdate; }
  detached() { this.requestUpdate = () => {}; }
  paneViews() { return this.views; }

  private geometry(drawing: Drawing) {
    const points = drawing.anchors.map(this.project);
    if (points.some(p => p === null)) return null;
    return shapeFor(drawing, points as Point[], this.paneWidth());
  }

  hit(p: Point): { id: string; anchor?: number } | null {
    const selected = this.drawings.find(drawing => drawing.id === this.selected);
    if (selected) {
      const anchor = selected.anchors.findIndex(value => {
        const handle = this.project(value);
        return handle !== null && Math.hypot(handle.x - p.x, handle.y - p.y) <= 9;
      });
      if (anchor !== -1) return { id: selected.id, anchor };
    }
    for (let index = this.drawings.length - 1; index >= 0; index--) {
      const drawing = this.drawings[index];
      const shape = this.geometry(drawing);
      if (shape && (shape.lines.some(segment => distanceToLine(p, segment) <= 6)
        || (shape.fill && contains(p, shape.fill)))) return { id: drawing.id };
    }
    return null;
  }

  private draw: IPrimitivePaneRenderer['draw'] = target => {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const render = (drawing: Drawing, selected: boolean) => {
        const shape = this.geometry(drawing);
        if (!shape) return;
        const { color, width, dashed } = drawing.style;
        context.save();
        context.strokeStyle = color;
        context.lineWidth = width;
        context.font = '12px "Segoe UI", sans-serif';
        if (shape.fill) {
          context.fillStyle = `${color}22`;
          context.beginPath();
          shape.fill.forEach(({ x, y }, i) => i === 0 ? context.moveTo(x, y) : context.lineTo(x, y));
          context.closePath();
          context.fill();
        }
        context.fillStyle = color;
        for (const segment of shape.lines) {
          context.setLineDash(segment.dashed || dashed ? [6, 5] : []);
          context.beginPath();
          context.moveTo(segment.start.x, segment.start.y);
          context.lineTo(segment.end.x, segment.end.y);
          context.stroke();
          if (segment.label) context.fillText(segment.label, segment.end.x + 5, segment.end.y - 3);
        }
        if (drawing.label) {
          const { x, y } = shape.points[0];
          context.fillText(drawing.label, Math.max(5, Math.min(x + 6, mediaSize.width - 90)), y - 7);
        }
        if (selected) {
          for (const { x, y } of shape.points) {
            context.setLineDash([]);
            context.fillStyle = '#141718';
            context.lineWidth = 2;
            context.beginPath();
            context.arc(x, y, 4, 0, 2 * Math.PI);
            context.fill();
            context.stroke();
          }
        }
        context.restore();
      };
      for (const drawing of this.drawings) {
        if (drawing.id !== this.selected) render(drawing, false);
      }
      const selected = this.preview ?? this.drawings.find(drawing => drawing.id === this.selected);
      if (selected) render(selected, true);
    });
  };
}

export function createStudy(
  host: HTMLElement,
  reportCoverage: (coverage: LineCoverage[]) => void,
  reportCandle: (bar?: Candle) => void,
) {
  const hair = { color: '#969baa', style: LineStyle.Dashed, labelBackgroundColor: '#343947' };
  const chart = createChart(host, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: '#131722' },
      textColor: '#b2b5be',
      fontFamily: '"Segoe UI", sans-serif',
      attributionLogo: false,
    },
    grid: { vertLines: { color: '#222631' }, horzLines: { color: '#222631' } },
    crosshair: { mode: CrosshairMode.Normal, vertLine: hair, horzLine: hair },
    localization: { priceFormatter: new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format },
    rightPriceScale: { borderVisible: false, minimumWidth: 78, scaleMargins: { top: 0.14, bottom: 0.1 } },
    timeScale: { borderVisible: false, rightOffset: 6, fixLeftEdge: true, minBarSpacing: 0.01 },
  });
  const candles = chart.addSeries(CandlestickSeries, {
    upColor: '#00a999', downColor: '#f23645', borderVisible: false,
    wickUpColor: '#00b3a4', wickDownColor: '#f23645',
    priceLineVisible: true, priceLineStyle: LineStyle.Dotted,
  });
  const averages = AVERAGE_COLORS.map(color => chart.addSeries(LineSeries, {
    color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
    autoscaleInfoProvider: () => null,
  }));
  const markers = createSeriesMarkers(candles, [], { autoScale: false });
  let times: number[] = [];
  let period = DAY;
  const scale = chart.timeScale();
  const prices = chart.priceScale('right');
  let currentBars: Candle[] = [];
  chart.subscribeCrosshairMove(event => {
    const bar = event.seriesData.get(candles);
    reportCandle(bar && 'open' in bar ? { ...bar, time: Number(bar.time) } : currentBars.at(-1));
  });
  let pending: Viewport | undefined;
  let frame = 0;

  function logicalAt(time: number) {
    let start = 0;
    let end = times.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (times[middle] < time) start = middle + 1;
      else end = middle;
    }
    const previous = times[start - 1] ?? times[0] - period;
    const next = times[start] ?? previous + period;
    return start - 1 + (time - previous) / (next - previous);
  }

  function timeAt(logical: number) {
    const lower = Math.floor(logical);
    const edge = Math.max(0, Math.min(times.length - 1, lower));
    const start = times[edge] + (lower - edge) * period;
    const end = times[lower + 1] ?? start + period;
    return start + (logical - lower) * (end - start);
  }

  const overlay = new DrawingLayer(anchor => {
    if (!times.length) return null;
    const x = scale.logicalToCoordinate(logicalAt(anchor.time) as Logical);
    const y = candles.priceToCoordinate(anchor.price);
    return x === null || y === null ? null : point(x, y);
  }, () => scale.width());
  candles.attachPrimitive(overlay);

  function snapshot() {
    if (pending) return pending;
    const range = scale.getVisibleLogicalRange();
    if (!range || !times.length) return undefined;
    return captureViewport(times, range, prices.options().autoScale ? null : prices.getVisibleRange());
  }

  function position(range: { from: number; to: number }, manual: Viewport['prices']) {
    if (manual) prices.setVisibleRange(manual);
    else prices.setAutoScale(true);
    scale.setVisibleLogicalRange(range);
    // The chart applies the range on its next frame. A cached market can
    // refresh before then, while the scale still reports the outgoing view.
    pending = captureViewport(times, range, manual);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { pending = undefined; });
  }

  function resetView() {
    if (!times.length) return;
    position({ from: Math.max(0, times.length - 105), to: times.length + 5 }, null);
  }

  function showRange(range: string) {
    if (!times.length) return 'No candles loaded.';
    const end = times[times.length - 1];
    const start = new Date(end * 1000);
    if (range === 'YTD') {
      start.setUTCMonth(0, 1);
      start.setUTCHours(0, 0, 0, 0);
    } else if (range.endsWith('D')) start.setUTCDate(start.getUTCDate() - parseInt(range));
    else if (range !== 'All') {
      // Clamp month-end dates, e.g. March 31 back to February 28.
      const months = parseInt(range) * (range.endsWith('Y') ? 12 : 1);
      const day = start.getUTCDate();
      start.setUTCMonth(start.getUTCMonth() - months + 1, 0);
      start.setUTCDate(Math.min(day, start.getUTCDate()));
    }
    const time = start.getTime() / 1000;
    const first = range === 'All' ? 0 : times.findIndex(t => range === 'YTD' ? t >= time : t > time);
    const count = times.length - first;
    position({ from: first - 0.5, to: times.length - 0.5 + count * 0.035 }, null);
    if (range !== 'All' && time < times[0] - period) return range + ' exceeds loaded history. Showing all loaded candles.';
    return range + ' · ' + count + (count === 1 ? ' candle' : ' candles');
  }

  function setAverages(history: History | null, interval: Interval, settings: AverageSettings) {
    const study = history && currentBars.length ? calculateStudy(history, interval, settings) : null;
    const displayed = study?.lines ?? AVERAGE_COLORS.map(() => []);
    reportCoverage(study?.coverage ?? []);
    displayed.forEach((samples, index) => {
      averages[index].setData(samples.map(({ time, value }) => ({ time: time as UTCTimestamp, value })));
    });
    const signals: SeriesMarker<Time>[] = crossoverSignals(displayed).map(signal => ({
      time: signal.time as UTCTimestamp,
      position: signal.up ? 'belowBar' : 'aboveBar',
      color: AVERAGE_COLORS[signal.pair * 2],
      shape: signal.up ? 'arrowUp' : 'arrowDown',
      text: settings.lengths.slice(signal.pair * 2, signal.pair * 2 + 2).join('/'),
      size: 0.75,
    }));
    markers.setMarkers(signals);
  }

  return {
    resetView,
    showRange,
    snapshot,
    setAverages,
    setMarket(history: History | null, interval: Interval, settings: AverageSettings, saved?: Viewport) {
      const bars = history ? barsFor(history, interval) : [];
      pending = undefined;
      currentBars = bars;
      times = bars.map(bar => bar.time);
      period = INTERVAL_SECONDS[interval];
      scale.applyOptions({ timeVisible: period < DAY, secondsVisible: false });
      markers.setMarkers([]);
      for (const average of averages) average.setData([]);
      candles.setData(bars.map(bar => ({ ...bar, time: bar.time as UTCTimestamp })));
      reportCandle(bars.at(-1));
      setAverages(history, interval, settings);
      if (!times.length) return false;
      if (!saved) {
        resetView();
        return false;
      }
      const { range, clipped } = projectViewport(times, saved);
      position(range, clipped ? null : saved.prices);
      return clipped;
    },
    refresh(history: History, interval: Interval, settings: AverageSettings, fallback?: Viewport) {
      const bars = barsFor(history, interval);
      const unchanged = bars.length === currentBars.length && bars.every((bar, i) => {
        const old = currentBars[i];
        return bar.time === old.time && bar.open === old.open && bar.close === old.close
          && bar.high === old.high && bar.low === old.low;
      });
      if (unchanged) {
        // Daily/weekly inputs may have changed independently of the visible bars.
        setAverages(history, interval, settings);
        return false;
      }
      return this.setMarket(history, interval, settings, snapshot() ?? fallback);
    },
    draw(drawings: Drawing[], selected: string | null, preview: Drawing | null = null) {
      overlay.drawings = drawings;
      overlay.selected = selected;
      overlay.preview = preview;
      overlay.requestUpdate();
    },
    hit: (p: Point) => overlay.hit(p),
    inPane: (p: Point) => p.x >= 0 && p.y >= 0 && p.x < scale.width() && p.y < chart.panes()[0].getHeight(),
    anchorAt(p: Point): Anchor | null {
      const index = scale.coordinateToLogical(p.x);
      const price = candles.coordinateToPrice(p.y);
      if (!times.length || index === null || price === null || price <= 0) return null;
      // Recover the offset for anchors placed between candles.
      const center = scale.logicalToCoordinate(index);
      const next = scale.logicalToCoordinate((index + 1) as Logical);
      const fraction = center === null || next === null || next === center ? 0 : (p.x - center) / (next - center);
      const precision = period < DAY ? MINUTE : DAY;
      return { time: Math.round(timeAt(index + fraction) / precision) * precision, price: Math.round(price * 100) / 100 };
    },
  };
}
