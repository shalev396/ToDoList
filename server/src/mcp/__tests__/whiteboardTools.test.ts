/**
 * The whiteboards toolset over HTTP: an agent draws on its member's own board and sees what is
 * there; it never reaches another member's, and never erases what the member drew.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CallToolResult } from '@modelcontextprotocol/client';

import { insertAgentKey, type TestKey } from './helpers/agentKeys.js';
import { startMcpHarness, structured, type McpHarness } from './helpers/mcpHarness.js';
import { newTeam, type Team } from './helpers/team.js';

let h: McpHarness;
let team: Team;
let viewerKey: TestKey;
let ownerKey: TestKey;

async function call(
  key: TestKey,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const client = await h.connect(key.raw);
  return client.callTool({ name, arguments: args });
}

before(async () => {
  h = await startMcpHarness('todolist_mcp_whiteboards');
  team = await newTeam('whiteboards');
  const scopes = ['whiteboards:read', 'whiteboards:write'] as const;
  const workspaceId = team.workspace.id;
  viewerKey = await insertAgentKey({ workspaceId, userId: team.viewer.id, scopes: [...scopes] });
  ownerKey = await insertAgentKey({ workspaceId, userId: team.owner.id, scopes: [...scopes] });
});

after(async () => {
  await h.stop();
});

describe('whiteboard tools', () => {
  it('draw a triangle, read it back, and erase only what an agent drew', async () => {
    const made = structured(await call(viewerKey, 'create_whiteboard', { title: 'Geometry' })) as {
      whiteboard: { id: string };
      pageId: string;
    };
    const { pageId } = made;
    const { id } = made.whiteboard;
    const triangle = { op: 'path', id: 'tri', d: 'M 400 900 L 800 300 L 1200 900 Z' };
    const label = { op: 'write', id: 'label', x: 780, y: 920, text: 'a' };
    const drawn = await call(viewerKey, 'draw_on_whiteboard', {
      id,
      pageId,
      shapes: [triangle, label],
    });
    assert.equal((structured(drawn) as { drawn: number }).drawn, 2);

    const { Whiteboard } = await import('../../classes/whiteboard/Whiteboard.js');
    const { Caller } = await import('../../classes/base/Caller.js');
    const { Actor } = await import('../../classes/base/Actor.js');
    const caller = await Caller.enter(team.workspace.id, Actor.user(team.viewer.id));
    assert.ok(caller);
    const points = [100, 1200, 0.5, 300, 1300, 0.5];
    const stroke = {
      op: 'stroke',
      id: 'mine',
      tool: 'pen',
      color: 'ink',
      width: 4,
      points,
    } as const;
    await (
      await Whiteboard.find(caller, id)
    ).write('user', { upsert: [{ pageId, shape: { ...stroke, points: [...points] } }] });

    const read = structured(await call(viewerKey, 'get_whiteboard', { id })) as {
      page: { freeFromY: number; contents: { id: string | null; op: string; box: unknown }[] };
    };
    assert.deepEqual(
      read.page.contents.map(({ op }) => op),
      ['path', 'write', 'handwriting'],
    );
    assert.deepEqual(read.page.contents[0]?.box, { x: 400, y: 300, w: 800, h: 600 });
    assert.equal(read.page.freeFromY, 1340);

    const erased = await call(viewerKey, 'erase_from_whiteboard', {
      id,
      shapeIds: ['tri', 'mine', 'nothing'],
    });
    assert.deepEqual((structured(erased) as { erased: string[] }).erased, ['tri']);
  });

  it('draw and erase only inside the area the member marked', async () => {
    const { whiteboard, pageId } = structured(
      await call(viewerKey, 'create_whiteboard', { title: 'Marked' }),
    ) as { whiteboard: { id: string }; pageId: string };
    const { id } = whiteboard;
    const rect = (name: string, y: number): object => ({
      op: 'rect',
      id: name,
      x: 200,
      y,
      w: 100,
      h: 100,
    });
    const draw = async (...shapes: object[]): Promise<unknown> =>
      structured(await call(viewerKey, 'draw_on_whiteboard', { id, pageId, shapes }));
    await draw(rect('before', 100));

    const { Whiteboard } = await import('../../classes/whiteboard/Whiteboard.js');
    const { Caller } = await import('../../classes/base/Caller.js');
    const { Actor } = await import('../../classes/base/Actor.js');
    const caller = await Caller.enter(team.workspace.id, Actor.user(team.viewer.id));
    assert.ok(caller);
    const block = { pageId, x: 100, y: 1000, w: 500, h: 400 };
    await (await Whiteboard.find(caller, id)).update({ block });

    const read = structured(await call(viewerKey, 'get_whiteboard', { id })) as {
      aiBlock: unknown;
    };
    assert.deepEqual(read.aiBlock, block);
    const { drawn, notDrawn } = (await draw(rect('in', 1100), rect('out', 1350))) as {
      drawn: number;
      notDrawn: string[];
    };
    assert.deepEqual([drawn, notDrawn], [1, ['out']]);
    // Neither the member's own shape nor one outside the area can be replaced by its id.
    const own = { op: 'rect', id: 'own', x: 200, y: 1200, w: 50, h: 50, color: 'ink', width: 5 };
    await (
      await Whiteboard.find(caller, id)
    ).write('user', {
      upsert: [{ pageId, shape: own as never }],
    });
    const again = (await draw(rect('own', 1100), rect('before', 1100))) as { notDrawn: string[] };
    assert.deepEqual(again.notDrawn, ['own', 'before']);
    const shapeIds = ['before', 'in', 'own'];
    const erased = await call(viewerKey, 'erase_from_whiteboard', { id, shapeIds });
    assert.deepEqual((structured(erased) as { erased: string[] }).erased, ['in']);
  });

  it('never reach another member’s board, the workspace owner’s agent included', async () => {
    const { whiteboard } = structured(
      await call(viewerKey, 'create_whiteboard', { title: 'Private' }),
    ) as { whiteboard: { id: string } };
    const list = structured(await call(ownerKey, 'list_whiteboards', {})) as {
      whiteboards: unknown[];
    };
    assert.deepEqual(list.whiteboards, []);
    assert.equal((await call(ownerKey, 'get_whiteboard', { id: whiteboard.id })).isError, true);
  });
});
