import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { roomOn, type Placed } from './layout.js';

const at = (op: string, y: number, h: number): Placed => ({
  id: 'a',
  op,
  author: 'ai',
  box: { x: 0, y, w: 100, h },
});

describe('roomOn', () => {
  it('is what lies below everything when the page was not seen', () => {
    assert.deepEqual(roomOn([at('write', 100, 60)], 2263, undefined), [[200, 2223]]);
    assert.deepEqual(roomOn([at('write', 2100, 100)], 2263, undefined), []);
  });

  it('is what the browser saw as empty, around formulas, and never a sliver', () => {
    assert.deepEqual(
      roomOn([at('math', 500, 80), at('write', 10, 40)], 2263, [
        [60, 120],
        [400, 1000],
        [1200, 3000],
      ]),
      [
        [400, 484],
        [596, 1000],
        [1200, 2263],
      ],
    );
  });

  it('keeps a line of writing out of a band the picture called empty', () => {
    assert.deepEqual(roomOn([at('write', 80, 40)], 2263, [[60, 400]]), [[136, 400]]);
  });
});
