import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { fitInBlock, shapeBox, type DrawShape } from './whiteboards.js';

const path = (d: string): DrawShape => ({ op: 'path', id: 'p', d, color: 'ink', width: 5 });

describe('shapeBox', () => {
  it('follows each path command, not pairs of numbers', () => {
    assert.deepEqual(shapeBox(path('M 100 100 V 500 H 900')), { x: 100, y: 100, w: 800, h: 400 });
    assert.deepEqual(shapeBox(path('M 1e2 1E2 L +3e2 .5 Z')), { x: 100, y: 1, w: 200, h: 100 });
    // Half a circle of radius 100 above the line, then below it.
    assert.deepEqual(shapeBox(path('M 100 300 A 100 100 0 0 1 300 300')), {
      x: 100,
      y: 200,
      w: 200,
      h: 100,
    });
    assert.deepEqual(shapeBox(path('M 100 300 A 100 100 0 0 0 300 300')), {
      x: 100,
      y: 300,
      w: 200,
      h: 100,
    });
  });

  it('turns an ellipse', () => {
    const ellipse = { op: 'ellipse', id: 'e', cx: 500, cy: 500, rx: 200, ry: 20 } as const;
    const box = shapeBox({ ...ellipse, rotate: 90, color: 'ink', width: 5 });
    assert.deepEqual(box, { x: 480, y: 300, w: 40, h: 400 });
  });
});

describe('fitInBlock', () => {
  it('refuses a path that leaves the block by a single-number command', () => {
    const block = { x: 50, y: 50, w: 550, h: 500 };
    assert.equal(fitInBlock(path('M 100 100 V 500 H 900'), block), null);
    assert.ok(fitInBlock(path('M 100 100 V 500 H 500'), block));
  });
});
