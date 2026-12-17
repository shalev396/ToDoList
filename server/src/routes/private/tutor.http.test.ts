/**
 * The tutor over HTTP, with a stand-in for OpenRouter that writes its answer in pieces: what it
 * draws arrives line by line and stays on the board, bad lines cost nothing, and the member's key
 * is sealed, sent to OpenRouter only, and in no answer, log line or readable stored field.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { startApiHarness, type ApiHarness } from '../../testing/apiHarness.js';
import type { OpenRouterFetch } from '../../classes/ai/openRouter.js';
import type { AiKeyStatus, TutorEvent } from '../../types/ai.js';
import { isInside, shapeBox, type WhiteboardDetail } from '../../types/whiteboards.js';

const KEY = `sk-or-v1-${'0a1b2c3d'.repeat(8)}`;

let api: ApiHarness;
let wid = '';
let token = '';
let other = '';
let board: WhiteboardDetail;
let seen: { url: string; auth: string; body: string }[] = [];
let status = 200;
let pieces: string[] = [];

const standIn: OpenRouterFetch = (url, init) => {
  const headers = init.headers as Record<string, string>;
  seen.push({
    url,
    auth: headers['Authorization'] ?? '',
    body: typeof init.body === 'string' ? init.body : '',
  });
  if (url.endsWith('/key')) return Promise.resolve(new Response('{}', { status }));
  const events = pieces.map(
    (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
  );
  const text = [': OPENROUTER PROCESSING\n\n', ...events, 'data: {"usage":{"cost":0.002}}\n\n'];
  return Promise.resolve(new Response([...text, 'data: [DONE]\n\n'].join(''), { status }));
};

async function ask(
  body: Record<string, unknown>,
  idToken = token,
): Promise<{ status: number; events: TutorEvent[]; text: string }> {
  const res = await fetch(
    `${api.baseUrl}/api/stream/workspaces/${wid}/whiteboards/${board.id}/ask`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Id-Token': idToken },
      body: JSON.stringify({ pageId: board.pages[0]?.id, ...body }),
    },
  );
  const text = await res.text();
  const events = res.ok
    ? text
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as TutorEvent)
    : [];
  return { status: res.status, events, text };
}

const keyCall = async (method: string, body?: unknown): Promise<{ status: number; text: string }> =>
  api.call(method, `/api/private/workspaces/${wid}/ai-key`, {
    token,
    ...(body === undefined ? {} : { body }),
  });

before(async () => {
  api = await startApiHarness('todolist_tutor_http');
  const { setOpenRouterForTests } = await import('../../classes/ai/openRouter.js');
  setOpenRouterForTests(standIn);
  ({ token } = await api.login('tutor@example.test'));
  other = (await api.login('tutor-other@example.test')).token;
  const made = await api.call('POST', '/api/private/workspaces', { token, body: { name: 'T' } });
  wid = (made.body?.['data'] as { id: string }).id;
  const created = await api.call('POST', `/api/private/workspaces/${wid}/whiteboards`, {
    token,
    body: { title: 'Limits' },
  });
  board = created.body?.['data'] as WhiteboardDetail;
});

beforeEach(() => {
  seen = [];
  status = 200;
  pieces = [];
});

after(async () => {
  await api.stop();
});

describe('the tutor', () => {
  it('asks for a key first', async () => {
    const { events } = await ask({ prompt: 'hi' });
    assert.deepEqual(events[0], { type: 'error', code: 'no_key' });
    assert.equal(seen.length, 0);
  });

  it('keeps a key sealed and never answers it', async () => {
    status = 401;
    const refused = await keyCall('PUT', {
      key: KEY,
      name: 'Mine',
      model: 'google/gemini-3.8-flash',
    });
    assert.equal(refused.status, 400);
    assert.ok(!refused.text.includes(KEY));
    status = 200;
    const named = await keyCall('PUT', { key: KEY, name: KEY, model: 'google/gemini-3.8-flash' });
    assert.equal(named.status, 400);
    assert.ok(!named.text.includes(KEY));

    const saved = await keyCall('PUT', {
      key: KEY,
      name: 'Mine',
      model: 'google/gemini-3.8-flash',
    });
    assert.equal(saved.status, 200, saved.text);
    for (const text of [saved.text, (await keyCall('GET')).text]) {
      assert.ok(!text.includes('sk-or'), text);
      const data = (JSON.parse(text) as { data: AiKeyStatus }).data;
      assert.deepEqual(Object.keys(data).sort(), [
        'connected',
        'effort',
        'lastUsedAt',
        'model',
        'name',
        'spent',
      ]);
      assert.equal(data.name, 'Mine');
    }
    const { AiKeyMongoModel } = await import('../../models/mongoose/AiKey.js');
    const stored = await AiKeyMongoModel.find().select('+enc').lean();
    assert.equal(stored.length, 1);
    assert.ok(!JSON.stringify(stored).includes('sk-or'));
    assert.ok(!JSON.stringify(stored).includes(Buffer.from(KEY).toString('base64').slice(0, 20)));
  });

  it('draws as the answer arrives, whatever way it is cut', async () => {
    const answer = [
      '```json\n{"say":"Look at the limit."}\n',
      '{"op":"write","id":"title","x":80,"y":100,"text":"Limits"}\n',
      '{"op":"math","id":"m","x":80,"y":200,"tex":"\\frac{\\sin x}{x} \\to 1"}\n',
      '{"op":"write","id":"bad","x":"left"}\n{"op":"nope"}\n{broken}\n',
      '{"op":"erase","ids":["title","not-there"]}\n```',
    ].join('');
    pieces = answer.match(/[\s\S]{1,7}/g) ?? [];
    const { events, text } = await ask({ prompt: 'what is a limit?' });
    assert.deepEqual(
      events.map(({ type }) => type),
      ['say', 'shape', 'shape', 'erase', 'done'],
    );
    const math = events.flatMap((event) =>
      event.type === 'shape' && event.shape.op === 'math' ? [event.shape] : [],
    )[0];
    assert.equal(math?.tex, '\\frac{\\sin x}{x} \\to 1');
    const done = events.at(-1);
    assert.ok(done?.type === 'done' && done.cost === 0.002 && done.firstMs !== null);
    assert.ok(!text.includes('sk-or'));

    const call = seen.at(-1);
    assert.equal(call?.url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(call.auth, `Bearer ${KEY}`);
    assert.ok(!call.body.includes('sk-or'));
    const now = await api.call('GET', `/api/private/workspaces/${wid}/whiteboards/${board.id}`, {
      token,
    });
    const { objects } = now.body?.['data'] as WhiteboardDetail;
    assert.deepEqual(
      objects.map(({ author, shape }) => [author, shape?.op]),
      [['ai', 'math']],
    );
  });

  it('says why when OpenRouter refuses, without its words', async () => {
    for (const [code, expected] of [
      [401, 'key_refused'],
      [402, 'no_credit'],
      [429, 'busy'],
      [500, 'unavailable'],
    ] as const) {
      status = code;
      const { events } = await ask({ prompt: 'hi' });
      assert.deepEqual(events[0], { type: 'error', code: expected });
    }
  });

  it('draws only inside the block the member marked, and erases nothing outside it', async () => {
    status = 200;
    const pageId = board.pages[0]?.id ?? '';
    const path = `/api/private/workspaces/${wid}/whiteboards/${board.id}`;
    const mark = (block: unknown): ReturnType<ApiHarness['call']> =>
      api.call('PATCH', path, { token, body: { block } });
    const block = { pageId, x: 100, y: 1000, w: 600, h: 300 };
    assert.equal((await mark({ ...block, pageId: 'elsewhere' })).status, 400);
    assert.equal((await mark(block)).status, 200);
    pieces = [
      '{"ops":[\n{"say":"In here."},\n{"op":"rect","id":"in","x":120,"y":1020,"w":200,"h":100},\n',
      '{"op":"rect","id":"out","x":120,"y":100,"w":200,"h":100},\n',
      '{"op":"write","id":"t","x":500,"y":1250,"text":"a line too far right","size":40}\n]}',
    ];
    const { events } = await ask({ prompt: 'hi' });
    const shapes = events.flatMap((event) => (event.type === 'shape' ? [event.shape] : []));
    assert.deepEqual(
      shapes.map(({ op }) => op),
      ['rect', 'write'],
    );
    assert.ok(shapes.every((shape) => isInside(shapeBox(shape), block)));
    assert.match(seen.at(-1)?.body ?? '', /"response_format":\{"type":"json_object"\}/);
    assert.equal((await mark(null)).status, 200);
  });

  it('only talks when chatting', async () => {
    pieces = [
      '{"ops":[{"say":"It is $\\frac{1}{2}$."},{"op":"rect","id":"r","x":50,"y":50,"w":90,"h":90}]}',
    ];
    const { events } = await ask({ action: 'chat', prompt: 'what is this?' });
    assert.deepEqual(events[0], { type: 'say', text: 'It is $\\frac{1}{2}$.' });
    assert.ok(events.every(({ type }) => type !== 'shape'));
  });

  it('is the owner’s alone, with a valid token', async () => {
    assert.equal((await ask({}, other)).status, 404);
    assert.equal((await ask({}, 'not-a-token')).status, 401);
    assert.equal((await ask({ pageId: 'elsewhere' })).status, 400);
    assert.equal(seen.length, 0);
  });

  it('forgets the key when asked', async () => {
    assert.equal((await keyCall('DELETE')).status, 200);
    assert.deepEqual((await ask({})).events[0], { type: 'error', code: 'no_key' });
  });
});
