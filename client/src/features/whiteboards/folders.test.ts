import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WhiteboardView } from '@api-types/whiteboards.ts';
import { foldersOf } from './folders.ts';

const board = (id: string, folder: string | null) => ({ id, folder }) as WhiteboardView;

void describe('foldersOf', () => {
  void it('puts a folder before what is in it, with parents that hold nothing', () => {
    const rows = foldersOf([
      board('1', 'Physics'),
      board('2', 'Algebra/Exercises'),
      board('3', null),
      board('4', ' Algebra / Exercises '),
    ]);
    assert.deepEqual(
      rows.map(({ path, depth, boards }) => [path, depth, boards.map(({ id }) => id)]),
      [
        ['Algebra', 0, []],
        ['Algebra/Exercises', 1, ['2', '4']],
        ['Physics', 0, ['1']],
      ],
    );
  });
});
