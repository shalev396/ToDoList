/**
 * The whiteboard routes over HTTP: a board is its owner's alone (404 for the workspace's owner
 * too), shapes are written, changed and erased under revisions, shapes that are not data are
 * refused, and an imported document's text is found by the exercise a question names.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { startApiHarness, type ApiHarness, type ApiResponse } from '../../testing/apiHarness.js';
import type { WhiteboardChanges, WhiteboardDetail } from '../../types/whiteboards.js';

let api: ApiHarness;
let wid = '';
const token = { owner: '', member: '', stranger: '' };
type Who = keyof typeof token;

const call = (who: Who, method: string, path: string, body?: unknown): Promise<ApiResponse> =>
  api.call(method, `/api/private/workspaces/${wid}/whiteboards${path}`, {
    token: token[who],
    ...(body === undefined ? {} : { body }),
  });

async function ok<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const res = await call('member', method, path, body);
  assert.equal(res.status, status, res.text);
  return res.body?.['data'] as T;
}

const line = (id: string): Record<string, unknown> => ({
  op: 'line',
  id,
  x1: 100,
  y1: 100,
  x2: 300,
  y2: 100,
});

before(async () => {
  api = await startApiHarness('todolist_whiteboards_http');
  for (const who of Object.keys(token) as Who[]) {
    token[who] = (await api.login(`boards-${who}@example.test`)).token;
  }
  const made = await api.call('POST', '/api/private/workspaces', {
    token: token.owner,
    body: { name: 'Boards' },
  });
  wid = (made.body?.['data'] as { id: string }).id;
  const models = await import('../../models/index.js');
  const user = await (await models.getUserRepository()).findByEmail('boards-member@example.test');
  assert.ok(user);
  await (await models.getMembershipRepository()).create(wid, { userId: user.id, role: 'viewer' });
});

after(async () => {
  await api.stop();
});

describe('whiteboards', () => {
  it('belong to their owner alone', async () => {
    const board = await ok<WhiteboardDetail>('POST', '', { title: 'Calculus' }, 201);
    assert.equal(board.pages.length, 1);
    assert.equal((await ok<unknown[]>('GET', '')).length, 1);
    for (const who of ['owner', 'stranger'] as const) {
      assert.equal((await call(who, 'GET', `/${board.id}`)).status, 404);
      assert.equal((await call(who, 'DELETE', `/${board.id}`)).status, 404);
      const write = await call(who, 'POST', `/${board.id}/shapes`, { remove: ['a'] });
      assert.equal(write.status, 404);
    }
    assert.equal((await call('owner', 'GET', '')).body?.['data'] instanceof Array, true);
  });

  it('write, replace and erase shapes under revisions', async () => {
    const board = await ok<WhiteboardDetail>('POST', '', { title: 'Shapes' }, 201);
    const pageId = board.pages[0]?.id ?? '';
    const first = await ok<{ rev: number }>('POST', `/${board.id}/shapes`, {
      upsert: ['a', 'b'].map((id) => ({ pageId, shape: line(id) })),
    });
    assert.ok(first.rev > board.rev);
    await ok('POST', `/${board.id}/shapes`, { remove: ['a'] });
    const changes = await ok<WhiteboardChanges>(
      'GET',
      `/${board.id}/changes?since=${String(first.rev)}`,
    );
    assert.equal(changes.objects.find(({ id }) => id === 'a')?.shape, null);
    const detail = await ok<WhiteboardDetail>('GET', `/${board.id}`);
    assert.deepEqual(
      detail.objects.map(({ id, author }) => [id, author]),
      [['b', 'user']],
    );
    // Just written, so told again in case it landed late; nothing newer than what was asked from.
    const again = await ok<WhiteboardChanges>(
      'GET',
      `/${board.id}/changes?since=${String(changes.rev)}`,
    );
    assert.equal(again.rev, changes.rev);
    assert.ok(again.objects.every(({ rev }) => rev <= changes.rev));
  });

  it('come in parts when a board is more than one answer holds', async () => {
    const board = await ok<WhiteboardDetail>('POST', '', { title: 'Full' }, 201);
    const pageId = board.pages[0]?.id ?? '';
    const points = Array.from({ length: 15_000 }, (_, i) => 100.5 + (i % 1000));
    for (const write of ['a', 'b', 'c']) {
      const upsert = Array.from({ length: 25 }, (_, i) => ({
        pageId,
        shape: { op: 'stroke', id: `${write}${String(i)}`, tool: 'pen', width: 5, points },
      }));
      await ok('POST', `/${board.id}/shapes`, { upsert });
    }
    const size = (answer: unknown): number => JSON.stringify(answer).length;
    const detail = await ok<WhiteboardDetail>('GET', `/${board.id}`);
    assert.ok(size(detail) < 5_000_000);
    const seen = new Set(detail.objects.map(({ id }) => id));
    assert.ok(seen.size < 75);
    let { rev } = detail;
    for (let more = true; more; ) {
      const path = `/${board.id}/changes?since=${String(rev)}`;
      const changes = await ok<WhiteboardChanges>('GET', path);
      assert.ok(size(changes) < 5_000_000);
      assert.ok(changes.rev > rev);
      for (const { id } of changes.objects) seen.add(id);
      ({ rev, more } = changes);
    }
    assert.equal(seen.size, 75);
  });

  it('refuse what is not a shape, and a page of another board', async () => {
    const board = await ok<WhiteboardDetail>('POST', '', { title: 'Strict' }, 201);
    const other = await ok<WhiteboardDetail>('POST', '', { title: 'Other' }, 201);
    const pageId = board.pages[0]?.id ?? '';
    const bad = [
      { pageId, shape: { op: 'path', id: 'p', d: 'M0 0"><script>' } },
      { pageId, shape: { ...line('x'), onclick: 'x' } },
      { pageId, shape: { op: 'stroke', id: 's', tool: 'pen', width: 4, points: [1, 2] } },
      { pageId: other.pages[0]?.id, shape: line('y') },
    ];
    for (const entry of bad) {
      const res = await call('member', 'POST', `/${board.id}/shapes`, { upsert: [entry] });
      assert.equal(res.status, 400, res.text);
    }
  });

  it('take a long stroke, and a document read once', async () => {
    const board = await ok<WhiteboardDetail>('POST', '', { title: 'Document' }, 201);
    const pageId = board.pages[0]?.id ?? '';
    const points = Array.from({ length: 12_000 }, (_, i) => (i % 3 === 2 ? 0.5 : i / 10 + 0.123));
    await ok('POST', `/${board.id}/shapes`, {
      upsert: [1, 2, 3].map((n) => ({
        pageId,
        shape: { op: 'stroke', id: `s${String(n)}`, tool: 'pen', width: 4, points },
      })),
    });
    const [upload] = await ok<{ key: string }[]>('POST', `/${board.id}/uploads`, {
      count: 1,
      mimeType: 'image/webp',
    });
    const page = {
      width: 800,
      height: 1000,
      text: '1. Find the limit\n2. Differentiate\nתרגיל 3 גבול',
    };
    const outside = await call('member', 'POST', `/${board.id}/import`, {
      title: 'Sheet',
      pages: [{ ...page, imageKey: 'media/users/x.webp' }],
    });
    assert.equal(outside.status, 400);
    await ok(
      'POST',
      `/${board.id}/import`,
      {
        title: 'Sheet',
        pages: [{ ...page, imageKey: upload?.key }],
      },
      201,
    );
    const detail = await ok<WhiteboardDetail>('GET', `/${board.id}`);
    assert.equal(detail.pages.length, 2);
    assert.equal(detail.pages[1]?.height, 2000);
    assert.equal(typeof detail.pages[1].backgroundUrl, 'string');
    assert.deepEqual(
      detail.sources.map(({ title }) => title),
      ['Sheet'],
    );
    const { exercisesIn, chunksOf } = await import('../../classes/whiteboard/sourceText.js');
    assert.deepEqual(exercisesIn('help me with 1 to 5'), { from: 1, to: 5 });
    assert.deepEqual(exercisesIn('תרגיל 3 בבקשה'), { from: 3, to: 3 });
    assert.equal(exercisesIn('what is a limit?'), null);
    assert.deepEqual(
      chunksOf([{ page: 1, text: page.text }]).map(({ exercise }) => exercise),
      [1, 2, 3],
    );
  });

  it('go with everything on them', async () => {
    const board = await ok<WhiteboardDetail>('POST', '', { title: 'Gone' }, 201);
    await ok('DELETE', `/${board.id}`);
    assert.equal((await call('member', 'GET', `/${board.id}`)).status, 404);
  });
});
