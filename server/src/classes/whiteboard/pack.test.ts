import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DrawShape } from '../../types/whiteboards.js';
import { settle } from './pack.js';

const write = (y: number): DrawShape => ({
  op: 'write',
  id: 't',
  x: 80,
  y,
  text: 'A line of notes',
  size: 40,
  color: 'ink',
});

describe('settle', () => {
  it('moves a line down until it clears what is already there', () => {
    const placed = settle(write(80), [{ x: 60, y: 70, w: 400, h: 80 }], 0);
    assert.equal(placed.overflow, false);
    assert.ok(placed.shape.op === 'write' && placed.shape.y >= 150);
  });

  it('asks for the next page when the band is full', () => {
    const placed = settle(write(800), [{ x: 40, y: 760, w: 1400, h: 100 }], 0);
    assert.equal(placed.overflow, true);
  });
});
