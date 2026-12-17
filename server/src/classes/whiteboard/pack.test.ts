import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DrawShape } from '../../types/whiteboards.js';
import { bandTopFor, placeGroup, settle } from './pack.js';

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

describe('where a step can sit', () => {
  it('keeps the next band under what is drawn, and gives up when the page is full', () => {
    assert.equal(bandTopFor([{ x: 40, y: 100, w: 400, h: 80 }], 2263), 0);
    assert.equal(bandTopFor([{ x: 40, y: 800, w: 400, h: 80 }], 2263), 900);
    assert.equal(bandTopFor([{ x: 40, y: 2100, w: 400, h: 120 }], 2263), null);
  });

  it('moves a figure down as one piece, and onto a new page when it does not fit', () => {
    const note = write(80);
    const line = {
      op: 'line' as const,
      id: 'l',
      x1: 80,
      y1: 160,
      x2: 400,
      y2: 160,
      color: 'ink' as const,
      width: 5,
    };
    const cleared = placeGroup([note, line], [{ x: 60, y: 70, w: 500, h: 80 }], 2263);
    const title = cleared.shapes[0];
    const rule = cleared.shapes[1];
    assert.equal(cleared.freshPage, false);
    assert.ok(title?.op === 'write');
    assert.ok(rule?.op === 'line');
    assert.ok(title.y >= 150);
    assert.equal(rule.y1 - title.y, 80);

    const low = placeGroup([write(2200)], [], 2263);
    const moved = low.shapes[0];
    assert.equal(low.freshPage, true);
    assert.ok(moved?.op === 'write');
    assert.ok(moved.y < 80);
  });
});
