import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { shapeBox, type Shape } from '../../types/whiteboards.js';
import { noteChunks } from '../whiteboard/noteLayout.js';
import { highlightFor, moveShapeTo, opensFreshPage } from './tutorOps.js';

const write = (y: number): Shape => ({
  op: 'write',
  id: 't1',
  x: 80,
  y,
  text: 'Solution',
  size: 36,
  color: 'ink',
});

describe('where the next note goes', () => {
  it('stays when the page still has an empty band', () => {
    assert.equal(opensFreshPage(2000, 2263, [[400, 900]]), false);
  });

  it('opens a page when the measured room is gone', () => {
    assert.equal(opensFreshPage(400, 2263, [[40, 80]]), true);
    assert.equal(opensFreshPage(400, 2263, []), true);
  });

  it('uses the ink only when the page was not measured', () => {
    assert.equal(opensFreshPage(400, 2263, undefined), false);
    assert.equal(opensFreshPage(2200, 2263, undefined), true);
  });
});

describe('a mark is the shape’s own box', () => {
  it('covers the writing and does not take a size from the model', () => {
    const shape = write(200);
    const box = shapeBox(shape);
    const mark = highlightFor(shape, 'yellow', 'm1', 2263);
    assert.equal(mark?.op, 'rect');
    assert.ok(mark.x <= box.x && mark.y <= box.y);
    assert.ok(mark.x + mark.w >= box.x + box.w);
    assert.ok(mark.y + mark.h >= box.y + box.h);
    assert.equal(mark.fill, 'yellow');
  });
});

describe('a move keeps the shape', () => {
  it('puts the top left where it was asked', () => {
    const moved = moveShapeTo(write(100), 80, 400);
    assert.equal(moved?.op, 'write');
    assert.equal(moved.x, 80);
    assert.equal(moved.y, 400);
    assert.equal(moved.text, 'Solution');
  });
});

describe('a note’s text', () => {
  it('packs short paragraphs and cuts a long one', () => {
    assert.deepEqual(noteChunks('One.\n\nTwo.'), ['One.\n\nTwo.']);
    assert.equal(noteChunks('a'.repeat(1600)).length, 2);
    assert.equal(noteChunks('   \n\n  ').length, 0);
  });
});
