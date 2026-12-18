import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { heldStill, snapStroke } from './recognize.ts';

const line = (from: number, to: number, y = 40): number[] => {
  const points: number[] = [];
  for (let x = from; x <= to; x += 8) {
    points.push(x, y, 0.5);
  }
  return points;
};

describe('a held stroke', () => {
  it('notices a pen that stops, and ignores one that is still moving', () => {
    const points = line(0, 80);
    const times = points.filter((_, index) => index % 3 === 0).map((_, index) => index * 30);
    const end = times.at(-1) ?? 0;
    times.push(end + 200, end + 500);
    points.push(80, 40, 0.5, 82, 41, 0.5);
    assert.equal(heldStill(times, points), true);
    const moving = [...times];
    moving[moving.length - 1] = (moving.at(-2) ?? 0) + 40;
    points[points.length - 3] = 140;
    assert.equal(heldStill(moving, points), false);
  });

  it('straightens a line, closes a circle, and squares a rectangle', () => {
    assert.equal(snapStroke(line(0, 200))?.op, 'line');
    const circle: number[] = [];
    for (let step = 0; step <= 24; step += 1) {
      const angle = (Math.PI * 2 * step) / 24;
      circle.push(100 + 60 * Math.cos(angle), 100 + 60 * Math.sin(angle), 0.5);
    }
    assert.equal(snapStroke(circle)?.op, 'ellipse');
    const rect = [10, 10, 0.5, 120, 12, 0.5, 118, 90, 0.5, 12, 88, 0.5, 10, 10, 0.5];
    assert.equal(snapStroke(rect)?.op, 'rect');
  });
});
