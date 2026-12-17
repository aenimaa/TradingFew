import test from 'node:test';
import assert from 'node:assert/strict';
import { levelLabel, retracements, shapeFor } from '../src/drawing-geometry.ts';

test('Fibonacci labels use anchor prices and preserve the original direction', () => {
  const anchors = [{ price: 6000.5 }, { price: 8000.5 }];
  assert.deepEqual(retracements(anchors).map(levelLabel), [
    '0 (6,000.50)', '0.236 (6,472.50)', '0.382 (6,764.50)', '0.5 (7,000.50)',
    '0.618 (7,236.50)', '0.786 (7,572.50)', '1 (8,000.50)',
  ]);
  const reversed = { type: 'fib', anchors: [...anchors].reverse() };
  const points = [{ x: 700, y: 25 }, { x: 100, y: 525 }];
  const { lines } = shapeFor(reversed, points, 720);
  assert.deepEqual(lines[0].start, { x: 100, y: 25 });
  assert.equal(levelLabel(lines[0].level), '0 (8,000.50)');
  assert.deepEqual(lines[4].end, { x: 700, y: 334 });
  assert.equal(levelLabel(lines[4].level), '0.618 (6,764.50)');
  assert.equal(levelLabel(lines[6].level), '1 (6,000.50)');
});

test('channel rails include the third anchor and the dashed midpoint bisects both ends', () => {
  const a = { x: 20, y: 340 }, b = { x: 620, y: 160 };
  for (const [first, second] of [[a, b], [b, a]]) {
    for (const y of [100, 400]) {
      const c = { x: 220, y };
      const { lines: [base, far, middle] } = shapeFor({ type: 'channel' }, [first, second, c], 720);
      assert.equal(middle.dashed, true);
      assert.equal(far.end.y - far.start.y, base.end.y - base.start.y);
      const t = (c.x - far.start.x) / (far.end.x - far.start.x);
      assert.equal(far.start.y + (far.end.y - far.start.y) * t, c.y);
      for (const end of ['start', 'end']) {
        assert.equal(middle[end].x, base[end].x);
        assert.equal(middle[end].y, (base[end].y + far[end].y) / 2);
      }
    }
  }
});

test('a channel projected into one column stays finite and retains all handles', () => {
  const points = [{ x: 5, y: 40 }, { x: 5, y: 80 }, { x: 15, y: 65 }];
  const shape = shapeFor({ type: 'channel' }, points, 20);
  assert.deepEqual(shape.points, points);
  assert.deepEqual(shape.lines, [{ start: points[0], end: points[1] }]);
});
