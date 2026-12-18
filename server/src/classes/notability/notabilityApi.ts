/**
 * The only door to Notability: its sign-in endpoints and its official, read-only MCP server, all
 * on one fixed https origin. An error carries a status, never Notability's text or a token.
 */
import { z } from 'zod';

const ORIGIN = 'https://notability.com';
const TIMEOUT_MS = 20_000;
/** More than this is no answer to a search or a note. */
const ANSWER_MAX = 4_000_000;

export class NotabilityError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Notability answered ${String(status)}`);
    this.name = 'NotabilityError';
    this.status = status;
  }
}

export type NotabilityFetch = (url: string, init: RequestInit) => Promise<Response>;
let fetchForTests: NotabilityFetch | null = null;

/** Test-only: what answers instead of the network. */
export function setNotabilityForTests(stand: NotabilityFetch | null): void {
  fetchForTests = stand;
}

async function send(path: string, init: RequestInit): Promise<{ text: string; headers: Headers }> {
  const response = await (fetchForTests ?? fetch)(`${ORIGIN}${path}`, {
    ...init,
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new NotabilityError(response.status);
  }
  const text = await response.text();
  if (text.length > ANSWER_MAX) throw new NotabilityError(413);
  return { text, headers: response.headers };
}

function parsed<T>(schema: z.ZodType<T>, text: string): T {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw new NotabilityError(502);
  }
}

// ─── Sign-in (OAuth 2.1, public client, PKCE) ────────────────────────────────

const Token = z.string().min(1).max(8192);
const Grant = z.object({
  access_token: Token,
  refresh_token: Token.optional(),
  expires_in: z.number().positive().optional(),
});

export interface NotabilityTokens {
  accessToken: string;
  refreshToken: string | null;
  /** Milliseconds since 1970; null when Notability doesn't say. */
  expiresAt: number | null;
}

export async function registerClient(redirectUri: string): Promise<string> {
  const { text } = await send('/mcp/oauth/register', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'TodoList',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp',
    }),
  });
  return parsed(z.object({ client_id: z.string().min(1).max(500) }), text).client_id;
}

export function authorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: 'S256',
    scope: 'mcp',
    resource: `${ORIGIN}/mcp`,
  });
  return `${ORIGIN}/mcp/oauth/authorize?${query.toString()}`;
}

async function grant(form: Record<string, string>): Promise<NotabilityTokens> {
  const { text } = await send('/mcp/oauth/token', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...form, resource: `${ORIGIN}/mcp` }).toString(),
  });
  const got = parsed(Grant, text);
  return {
    accessToken: got.access_token,
    refreshToken: got.refresh_token ?? null,
    expiresAt: got.expires_in === undefined ? null : Date.now() + got.expires_in * 1000,
  };
}

export const exchangeCode = (input: {
  clientId: string;
  redirectUri: string;
  code: string;
  verifier: string;
}): Promise<NotabilityTokens> =>
  grant({
    grant_type: 'authorization_code',
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    code: input.code,
    code_verifier: input.verifier,
  });

export async function refreshTokens(
  clientId: string,
  refreshToken: string,
): Promise<NotabilityTokens> {
  const next = await grant({
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
  });
  // Notability may keep the same refresh token and not repeat it.
  return { ...next, refreshToken: next.refreshToken ?? refreshToken };
}

// ─── Its MCP server (streamable HTTP) ────────────────────────────────────────

const Tool = z.object({
  name: z.string(),
  inputSchema: z
    .object({
      properties: z.record(z.string(), z.unknown()).optional(),
      required: z.array(z.string()).optional(),
    })
    .optional(),
});
export type NotabilityTool = z.infer<typeof Tool>;

const ToolAnswer = z.object({
  content: z
    .array(
      z.object({
        type: z.string(),
        text: z.string().optional(),
        data: z.string().optional(),
        mimeType: z.string().optional(),
      }),
    )
    .optional(),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

export interface ToolResult {
  text: string;
  data: unknown;
  files: { name: string; mime: string; body: string; kind: 'base64' | 'url' }[];
}

const PROTOCOL = '2025-06-18';
const Message = z.object({ id: z.unknown(), result: z.unknown().optional() });

/** A JSON-RPC answer, sent as JSON or as one event of a stream. */
function answerOf(text: string, id: number): unknown {
  const candidates = /^\s*\{/.test(text)
    ? [text]
    : text
        .split(/\r?\n\r?\n/)
        .map((event) =>
          event
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n'),
        )
        .filter((data) => data !== '');
  for (const candidate of candidates) {
    const message = parsed(Message, candidate);
    // A server may send the id back as a string. Missing it is not this call's answer.
    if (String(message.id) === String(id) && message.result !== undefined) return message.result;
  }
  throw new NotabilityError(502);
}

export class NotabilitySession {
  readonly #accessToken: string;
  #sessionId: string | null = null;
  #next = 1;

  private constructor(accessToken: string) {
    this.#accessToken = accessToken;
  }

  static async open(accessToken: string): Promise<NotabilitySession> {
    const session = new NotabilitySession(accessToken);
    await session.#request('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'TodoList', version: '1.0.0' },
    });
    await session.#post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return session;
  }

  async tools(): Promise<NotabilityTool[]> {
    const page = z.object({
      tools: z.array(Tool),
      nextCursor: z.string().optional(),
    });
    const all: NotabilityTool[] = [];
    let cursor: string | undefined;
    do {
      const result = await this.#request('tools/list', cursor === undefined ? {} : { cursor });
      const listed = parsed(page, JSON.stringify(result));
      all.push(...listed.tools);
      cursor = listed.nextCursor;
    } while (cursor !== undefined && cursor !== '' && all.length < 80);
    return all;
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const result = await this.#request('tools/call', { name, arguments: args });
    const answer = parsed(ToolAnswer, JSON.stringify(result));
    if (answer.isError === true) throw new NotabilityError(422);
    const text = (answer.content ?? []).flatMap((part) => part.text ?? []).join('\n\n');
    const images = (answer.content ?? []).flatMap((part) =>
      part.data !== undefined && part.mimeType !== undefined
        ? [{ mime: part.mimeType, body: part.data, kind: 'base64' as const, name: 'attachment' }]
        : [],
    );
    let data: unknown;
    // A null structured body still carries the notes as text. Treating null as the body dropped them.
    if (answer.structuredContent !== undefined && answer.structuredContent !== null) {
      data = answer.structuredContent;
    } else {
      try {
        data = JSON.parse(text) as unknown;
      } catch {
        data = undefined;
      }
    }
    return { text, data, files: images };
  }

  async #request(method: string, params: unknown): Promise<unknown> {
    const id = this.#next;
    this.#next += 1;
    return answerOf(await this.#post({ jsonrpc: '2.0', id, method, params }), id);
  }

  async #post(message: object): Promise<string> {
    const { text, headers } = await send('/mcp', {
      headers: {
        Authorization: `Bearer ${this.#accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL,
        ...(this.#sessionId === null ? {} : { 'Mcp-Session-Id': this.#sessionId }),
      },
      body: JSON.stringify(message),
    });
    this.#sessionId = headers.get('mcp-session-id') ?? this.#sessionId;
    return text;
  }
}
