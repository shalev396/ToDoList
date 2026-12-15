import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { Shape } from '@api-types/whiteboards.ts';
import { BoardStore, type Write } from './boardStore.ts';
import { insideLoop, movedPath, movedShape, touches } from './geometry.ts';
import { emptyBands } from './pagePicture.ts';

const line = (id: string, x = 0): Shape => ({
  op: 'line',
  id,
  x1: x,
  y1: 0,
  x2: x + 100,
  y2: 0,
  color: 'ink',
  width: 5,
});
const placed = (id: string, x = 0) => ({ id, pageId: 'p', shape: line(id, x) });

function board(fails = 0): { store: BoardStore; sent: Write[] } {
  const sent: Write[] = [];
  let left = fails;
  const store = new BoardStore({ rev: 0, objects: [] }, (write) => {
    if (left > 0) {
      left -= 1;
      return Promise.reject(new Error('offline'));
    }
    sent.push(write);
    return Promise.resolve();
  });
  return { store, sent };
}

describe('BoardStore', () => {
  it('keeps each write small enough for the server', async () => {
    const { store, sent } = board();
    const points = Array.from({ length: 15_000 }, (_, i) => 100.5 + (i % 1000));
    const stroke = { op: 'stroke', tool: 'pen', color: 'ink', width: 5, points } as const;
    const ids = Array.from({ length: 60 }, (_, i) => `s${String(i)}`);
    store.apply({ upsert: ids.map((id) => ({ id, pageId: 'p', shape: { ...stroke, id } })) });
    await store.flush();
    assert.ok(sent.length > 1);
    assert.ok(sent.every((write) => JSON.stringify(write).length < 4_000_000));
    assert.equal(sent.flatMap(({ upsert }) => upsert).length, ids.length);
  });

  it('follows a shape an agent moved to another page', () => {
    const { store } = board();
    const from = (pageId: string, rev: number) => ({
      rev,
      pageCount: 2,
      more: false,
      live: true,
      objects: [{ id: 'a', pageId, author: 'agent' as const, rev, shape: line('a') }],
    });
    store.merge(from('p', 1));
    store.merge(from('q', 2));
    assert.deepEqual([store.on('p').length, store.on('q').length], [0, 1]);
  });

  it('sends changes in one batch, the last state of each shape only', async () => {
    const { store, sent } = board();
    store.apply({ upsert: [placed('a')] });
    store.apply({ upsert: [placed('a', 50), placed('b')] });
    store.apply({ remove: ['b'] });
    assert.equal(store.saveState, 'saving');
    await store.flush();
    assert.deepEqual(sent, [{ upsert: [{ pageId: 'p', shape: line('a', 50) }], remove: ['b'] }]);
    assert.equal(store.saveState, 'saved');
  });

  it('undoes and redoes one thing at a time', () => {
    const { store } = board();
    store.apply({ upsert: [placed('a'), placed('b')] });
    store.apply({ remove: ['a'] });
    store.undo();
    assert.deepEqual(
      store
        .on('p')
        .map(({ id }) => id)
        .sort(),
      ['a', 'b'],
    );
    store.undo();
    assert.equal(store.on('p').length, 0);
    store.redo();
    assert.equal(store.on('p').length, 2);
    assert.ok(store.canRedo);
    store.apply({ upsert: [placed('c')] });
    assert.ok(!store.canRedo);
  });

  it('merges what others drew, but never over a change on its way', async () => {
    const { store } = board();
    store.apply({ upsert: [placed('mine', 10)] });
    const from = (id: string, x: number) => ({
      id,
      pageId: 'p',
      author: 'agent' as const,
      rev: 3,
      shape: line(id, x),
    });
    const objects = [from('mine', 99), from('theirs', 7)];
    store.merge({ rev: 3, pageCount: 1, more: false, live: true, objects });
    assert.deepEqual(store.get('mine')?.shape, line('mine', 10));
    assert.equal(store.get('theirs')?.author, 'agent');
    await store.flush();
    store.merge({
      rev: 4,
      pageCount: 1,
      more: false,
      live: true,
      objects: [{ ...from('theirs', 7), shape: null }],
    });
    assert.equal(store.get('theirs'), undefined);
    assert.equal(store.rev, 4);
  });

  it('keeps a failed change and sends it again', async () => {
    const { store, sent } = board(1);
    store.apply({ upsert: [placed('a')] });
    await store.flush();
    assert.equal(store.saveState, 'failed');
    await store.flush();
    assert.equal(sent.length, 1);
    assert.equal(store.saveState, 'saved');
  });

  it('keeps the same list for a page nothing changed on', () => {
    const { store } = board();
    store.apply({ upsert: [placed('a')] });
    const before = store.on('p');
    store.apply({ upsert: [{ ...placed('z'), pageId: 'other' }] });
    assert.equal(store.on('p'), before);
  });
});

describe('emptyBands', () => {
  it('finds the rows with room to write, in page units', () => {
    const inked = Array.from({ length: 300 }, (_, row) => row < 10 || (row >= 100 && row < 130));
    assert.deepEqual(emptyBands(inked, 2), [
      [36, 184],
      [276, 584],
    ]);
    assert.deepEqual(emptyBands([true, false, true], 2), []);
  });
});

describe('geometry', () => {
  it('moves path coordinates, not an arc’s radii or flags', () => {
    assert.equal(
      movedPath('M 10 10 L 20 20 H 30 V 40 A 5 6 0 1 0 50 60 Z', 100, 1)
        .replace(/\s+/g, ' ')
        .trim(),
      'M 110 11 L 120 21 H 130 V 41 A 5 6 0 1 0 150 61 Z',
    );
  });

  it('moves a stroke without touching its pressure', () => {
    const stroke: Shape = {
      op: 'stroke',
      id: 's',
      tool: 'pen',
      color: 'ink',
      width: 4,
      points: [0, 0, 0.5, 10, 10, 0.7],
    };
    const moved = movedShape(stroke, 5, 6);
    assert.deepEqual(moved.op === 'stroke' && moved.points, [5, 6, 0.5, 15, 16, 0.7]);
    assert.ok(touches(stroke, { x: 5, y: 5 }, 4));
    assert.ok(!touches(stroke, { x: 10, y: 0 }, 3));
  });

  it('finds what a loop goes around', () => {
    const loop = [
      { x: -10, y: -10 },
      { x: 200, y: -10 },
      { x: 200, y: 20 },
      { x: -10, y: 20 },
    ];
    assert.ok(insideLoop(line('a'), loop));
    assert.ok(!insideLoop(line('b', 500), loop));
  });
});
