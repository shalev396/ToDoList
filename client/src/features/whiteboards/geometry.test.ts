import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { touches } from './geometry.ts';
import type { Shape } from '@api-types/whiteboards.ts';

const stroke = (ys: number): Shape => ({
  op: 'stroke',
  id: 's',
  tool: 'pen',
  color: 'ink',
  width: 5,
  points: [20, ys, 0.5, 80, ys, 0.5],
});

describe('eraser ink', () => {
  it('erases the stroke under the pen and leaves a line that is far above it', () => {
    assert.equal(touches(stroke(400), { x: 50, y: 400 }, 14), true);
    assert.equal(touches(stroke(80), { x: 50, y: 400 }, 14), false);
  });

  it('does not treat a curve’s distant control point as ink', () => {
    const path: Shape = {
      op: 'path',
      id: 'p',
      d: 'M 0 0 C 0 400 100 400 100 0',
      color: 'ink',
      width: 4,
    };
    assert.equal(touches(path, { x: 50, y: 390 }, 10), false);
    assert.equal(touches(path, { x: 10, y: 4 }, 10), true);
  });
});
