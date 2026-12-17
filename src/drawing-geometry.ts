import type { Anchor, Drawing } from './workspace.ts';

export type Point = { x: number; y: number };
export type Line = { start: Point; end: Point; dashed?: boolean; level?: FibLevel };
type Shape = { points: Point[]; lines: Line[]; fill?: Point[] };

const point = (x: number, y: number): Point => ({ x, y });
const line = (start: Point, end: Point): Line => ({ start, end });
const RETRACEMENTS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const prices = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
type FibLevel = { ratio: number; price: number };

export function retracements([a, b]: Anchor[]): FibLevel[] {
  return RETRACEMENTS.map(ratio => ({
    ratio, price: ratio === 1 ? b.price : a.price + (b.price - a.price) * ratio,
  }));
}

export function levelLabel({ ratio, price }: FibLevel) {
  return `${ratio} (${prices.format(price)})`;
}

export function shapeFor(drawing: Drawing, points: Point[], width: number): Shape {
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
        lines: retracements(drawing.anchors).map(level => {
          const y = a.y + (b.y - a.y) * level.ratio;
          return { start: point(Math.min(a.x, b.x), y), end: point(Math.max(a.x, b.x), y), level };
        }),
      };
    case 'channel': {
      // Distinct times may project onto the same x coordinate at extreme zoom.
      if (a.x === b.x) return { points, lines: [line(a, b)] };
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
