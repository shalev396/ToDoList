/** The streaming Lambda reads a REST API's event and answers through Lambda's response stream. */
import { it } from 'node:test';
import assert from 'node:assert/strict';

it('reads the method, path, token and body of a REST API event, whatever the header case', async () => {
  const written: string[] = [];
  let status = 0;
  let ended = false;
  const stream = {
    write: (text: string): void => {
      written.push(text);
    },
    end: (): void => {
      ended = true;
    },
  };
  (globalThis as Record<string, unknown>)['awslambda'] = {
    streamifyResponse: (run: unknown): unknown => run,
    HttpResponseStream: {
      from: (out: unknown, { statusCode }: { statusCode: number }): unknown => {
        status = statusCode;
        return out;
      },
    },
  };
  const { streamHandler } = await import('./stream.js');
  const handler = streamHandler as unknown as (event: object, out: object) => Promise<void>;
  const path = '/api/stream/workspaces/w1/whiteboards/b1/ask';

  await handler({ httpMethod: 'POST', path, headers: null, body: '{}' }, stream);
  assert.equal(status, 401);
  assert.match(written.join(''), /No token provided/);
  assert.ok(ended);

  written.length = 0;
  await handler({ httpMethod: 'POST', path, headers: { 'X-Id-Token': 'nope' }, body: '{' }, stream);
  assert.equal(status, 401);
  assert.match(written.join(''), /Authentication failed/);

  await handler({ httpMethod: 'GET', path, headers: {}, body: null }, stream);
  assert.equal(status, 404);
});
