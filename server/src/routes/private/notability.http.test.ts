/**
 * Notability over HTTP, with a stand-in for its sign-in and MCP server: the state works once and
 * only in the browser that started it, tokens are sealed and in no answer, a token about to run
 * out is renewed, and a note's text and transcript reach the whiteboard.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { startApiHarness, type ApiHarness } from '../../testing/apiHarness.js';
import type { NotabilityFetch } from '../../classes/notability/notabilityApi.js';

const tokenOf = (n: number): string => `FAKE-notability-token-${String(n)}`;

let api: ApiHarness;
let base = '';
let token = '';
let bid = '';
let grants = 0;
let expiresIn = 10;
let refuseRefresh = false;
const forms: URLSearchParams[] = [];
const bearers: string[] = [];

const tool = (name: string, argument: string): object => ({
  name,
  inputSchema: { properties: { [argument]: {}, limit: {} }, required: [argument] },
});
const TOOLS = [
  tool('delete_note', 'note_id'),
  tool('get_note_transcript', 'note_id'),
  tool('search_notes', 'query'),
  tool('get_note', 'note_id'),
];

function answer(name: string, args: Record<string, string>): object {
  if (name === 'search_notes') {
    const notes = [{ id: 'n1', title: `About ${args['query'] ?? ''}`, updated_at: '2026-12-01' }];
    return { content: [{ type: 'text', text: JSON.stringify({ results: notes }) }] };
  }
  if (name === 'get_note') {
    return {
      structuredContent: { id: 'n1', pages: [{ type: 'page', text: '1. Compute a limit' }] },
    };
  }
  return { content: [{ type: 'text', text: 'Today we talk about limits' }] };
}

const standIn: NotabilityFetch = (url, init) => {
  const body = typeof init.body === 'string' ? init.body : '';
  const json = (value: unknown, status = 200): Promise<Response> =>
    Promise.resolve(new Response(JSON.stringify(value), { status }));
  if (url.endsWith('/register')) return json({ client_id: 'client-1' }, 201);
  if (url.endsWith('/token')) {
    const form = new URLSearchParams(body);
    forms.push(form);
    if (refuseRefresh) return json({ error: 'invalid_grant' }, 400);
    grants += 1;
    return json({
      access_token: tokenOf(grants),
      refresh_token: `${tokenOf(grants)}-refresh`,
      expires_in: expiresIn,
    });
  }
  bearers.push((init.headers as Record<string, string>)['Authorization'] ?? '');
  const message = JSON.parse(body) as {
    id?: number;
    method: string;
    params: { name: string; arguments: Record<string, string> };
  };
  if (message.id === undefined) return Promise.resolve(new Response(null, { status: 202 }));
  const result =
    message.method === 'tools/list'
      ? { tools: TOOLS }
      : message.method === 'tools/call'
        ? answer(message.params.name, message.params.arguments)
        : {};
  const event = JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
  return Promise.resolve(new Response(`event: message\ndata: ${event}\n\n`));
};

const call = (
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; text: string }> =>
  api.call(method, `${base}${path}`, { token, ...(body === undefined ? {} : { body }) });

async function begin(): Promise<{ state: string; cookie: string }> {
  const res = await fetch(`${api.baseUrl}${base}/notability/oauth/start`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ lng: 'he' }),
  });
  const { data } = (await res.json()) as { data: { authorizeUrl: string } };
  const url = new URL(data.authorizeUrl);
  assert.equal(url.origin, 'https://notability.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  return {
    state: url.searchParams.get('state') ?? '',
    cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
  };
}

async function land(state: string, cookie: string): Promise<string> {
  const res = await fetch(
    `${api.baseUrl}/api/public/oauth/notability/callback?code=abc&state=${state}`,
    { redirect: 'manual', headers: { cookie } },
  );
  assert.equal(res.status, 302);
  return res.headers.get('location') ?? '';
}

before(async () => {
  api = await startApiHarness('todolist_notability_http');
  const { setNotabilityForTests } = await import('../../classes/notability/notabilityApi.js');
  setNotabilityForTests(standIn);
  ({ token } = await api.login('notes@example.test'));
  const made = await api.call('POST', '/api/private/workspaces', { token, body: { name: 'N' } });
  base = `/api/private/workspaces/${(made.body?.['data'] as { id: string }).id}`;
  const board = await api.call('POST', `${base}/whiteboards`, { token, body: { title: 'B' } });
  bid = (board.body?.['data'] as { id: string }).id;
});

after(async () => {
  await api.stop();
});

describe('Notability', () => {
  it('asks to connect before anything is read', async () => {
    const res = await call('GET', '/notability/notes?q=limits');
    assert.equal(res.status, 409);
    assert.match(res.text, /notability_not_connected/);
  });

  it('connects once, and only in the browser that started it', async () => {
    const stolen = await begin();
    assert.equal(await land(stolen.state, 'todolist_oauth=x'), '/he/settings/ai?notability=failed');
    assert.equal(forms.length, 0);

    const { state, cookie } = await begin();
    assert.equal(await land(state, cookie), '/he/settings/ai?notability=connected');
    assert.equal(await land(state, cookie), '/en/settings/ai?notability=failed');
    assert.equal(forms[0]?.get('grant_type'), 'authorization_code');
    const status = await call('GET', '/notability');
    assert.match(status.text, /"connected":true/);
    assert.ok(!status.text.includes('FAKE-notability'));
  });

  it('keeps the tokens sealed', async () => {
    const { NotabilityLinkMongoModel } = await import('../../models/mongoose/NotabilityLink.js');
    const rows = JSON.stringify(
      await NotabilityLinkMongoModel.find().select('+enc +pending').lean(),
    );
    assert.match(rows, /ciphertext/);
    assert.ok(!rows.includes('FAKE-notability'));
  });

  it('renews a token about to run out, searches, and gives a note to the board', async () => {
    expiresIn = 3600;
    const found = await call('GET', '/notability/notes?q=limits');
    assert.equal(found.status, 200, found.text);
    assert.deepEqual((JSON.parse(found.text) as { data: unknown }).data, [
      { id: 'n1', title: 'About limits', detail: '2026-12-01' },
    ]);
    assert.equal(forms.at(-1)?.get('refresh_token'), `${tokenOf(1)}-refresh`);
    assert.equal(bearers.at(-1), `Bearer ${tokenOf(2)}`);

    const added = await call('POST', `/whiteboards/${bid}/notability`, {
      noteId: 'n1',
      title: 'Limits',
    });
    assert.equal(added.status, 201, added.text);
    const detail = await call('GET', `/whiteboards/${bid}`);
    assert.match(detail.text, /"kind":"notability"/);
    assert.equal(forms.length, 2);
  });

  it('says so when Notability no longer accepts the sign-in, and can be removed', async () => {
    const { state, cookie } = await begin();
    expiresIn = 1;
    await land(state, cookie);
    refuseRefresh = true;
    assert.equal((await call('GET', '/notability/notes?q=x')).status, 409);
    assert.match((await call('GET', '/notability')).text, /"connected":false,"expired":true/);
    const removed = await call('DELETE', '/notability');
    assert.match(removed.text, /"connected":false,"expired":false/);
  });
});

describe('reading its answers', () => {
  it('never picks a tool that changes something or needs more than it is given', async () => {
    const { argumentsFor, inFolder, readTool, searchTool, textIn } =
      await import('../../classes/notability/notes.js');
    assert.equal(
      readTool([{ name: 'delete_note', inputSchema: { properties: { id: {} } } }]),
      null,
    );
    const withFolder = searchTool([
      {
        name: 'search_notes',
        inputSchema: { properties: { query: {}, folder: {} }, required: ['query', 'folder'] },
      },
    ]);
    assert.ok(withFolder !== null);
    assert.deepEqual(argumentsFor(withFolder, 'limits'), { query: 'limits', folder: '' });
    assert.equal(withFolder.folder, 'folder');
    assert.deepEqual(argumentsFor(inFolder(withFolder, 'Calculus'), 'limits'), {
      query: 'limits',
      folder: 'Calculus',
    });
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
    assert.equal(textIn({ text: ' plain ', data: undefined }), 'plain');
  });

  it('calls the published read tools, and fills a page size it understands', async () => {
    const { argumentsFor, listTool, readTool, searchTool } =
      await import('../../classes/notability/notes.js');
    const search = searchTool([
      {
        name: 'search',
        inputSchema: { properties: { query: {}, limit: {} }, required: ['query', 'limit'] },
      },
    ]);
    assert.ok(search !== null);
    assert.deepEqual(argumentsFor(search, 'limits'), { query: 'limits', limit: 30 });
    assert.equal(
      listTool([{ name: 'list_notes', inputSchema: { properties: { limit: {} } } }])?.name,
      'list_notes',
    );
    assert.equal(
      readTool([
        { name: 'read_note', inputSchema: { properties: { note_id: {} }, required: ['note_id'] } },
      ])?.argument,
      'note_id',
    );
  });

  it('keeps a folder with the title, and a partial name still matches', async () => {
    const { matching, notesIn } = await import('../../classes/notability/notes.js');
    const notes = notesIn({
      notes: [{ id: 'n1', title: 'Midterm', folder: 'Calculus' }],
    });
    assert.deepEqual(notes, [{ id: 'n1', title: 'Midterm', detail: 'Calculus' }]);
    assert.deepEqual(matching(notes, 'calc'), notes);
    assert.deepEqual(matching(notes, 'other'), []);
    const inside = notesIn({
      workspaces: [
        {
          id: '11b992fb-46b9-476e-aa02-f143e8616e8e',
          title: 'Private Workspace',
          notes: [{ id: 'n1', title: 'Midterm' }],
        },
      ],
    });
    assert.deepEqual(inside, [{ id: 'n1', title: 'Midterm', detail: null }]);
  });
});
