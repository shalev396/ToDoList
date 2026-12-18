import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { listTool, notesIn, pageCursor, searchTool } from './notes.js';

describe('a Notability library', () => {
  it('lists the notes and not the workspace that contains them', () => {
    const notes = notesIn({
      workspaces: [{ id: 'w1', title: 'Private Workspace', note_count: 2 }],
      notes: [
        { id: 'n1', title: 'Midterm', workspace_id: 'w1', folder_id: 'f1' },
        { id: 'n2', title: 'Lecture', workspace_id: 'w1', folder_id: 'f1' },
      ],
      next_offset: 150,
    });
    assert.deepEqual(
      notes.map(({ id, title }) => ({ id, title })),
      [
        { id: 'n1', title: 'Midterm' },
        { id: 'n2', title: 'Lecture' },
      ],
    );
  });

  it('reads notes from a text body when the structured body is empty', () => {
    const notes = notesIn(
      JSON.stringify({ results: [{ id: 'n1', title: 'Calculus', folder: 'Math' }] }),
    );
    assert.deepEqual(notes, [{ id: 'n1', title: 'Calculus', detail: 'Math' }]);
  });

  it('follows a numeric next page', () => {
    assert.equal(pageCursor({ next_offset: 150 }), '150');
    assert.equal(pageCursor({ notes: [] }), null);
    assert.equal(
      listTool([
        { name: 'list_notes', inputSchema: { properties: { workspace_id: {}, offset: {} } } },
      ])?.cursor,
      'offset',
    );
  });

  it('skips a search that requires a workspace id', () => {
    assert.equal(
      searchTool([
        {
          name: 'search',
          inputSchema: {
            properties: { query: {}, workspace: {} },
            required: ['query', 'workspace'],
          },
        },
      ]),
      null,
    );
  });
});
