/**
 * The only door to OpenRouter: two fixed https URLs, the member's key in the Authorization header
 * and nowhere else. An error carries OpenRouter's status, never its text (which may quote input).
 */
const BASE = 'https://openrouter.ai/api/v1';

export class OpenRouterError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`OpenRouter answered ${String(status)}`);
    this.name = 'OpenRouterError';
    this.status = status;
  }
}

export type OpenRouterFetch = (url: string, init: RequestInit) => Promise<Response>;

let fetchForTests: OpenRouterFetch | null = null;

/** Test-only: what answers instead of the network. */
export function setOpenRouterForTests(stand: OpenRouterFetch | null): void {
  fetchForTests = stand;
}

async function request(
  path: '/key' | '/chat/completions',
  key: string,
  init: RequestInit,
): Promise<Response> {
  const send = fetchForTests ?? fetch;
  const response = await send(`${BASE}${path}`, {
    ...init,
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'X-Title': 'TodoList',
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new OpenRouterError(response.status);
  }
  return response;
}

/** Throws unless OpenRouter knows the key. */
export async function checkKey(key: string): Promise<void> {
  const response = await request('/key', key, { signal: AbortSignal.timeout(10_000) });
  await response.body?.cancel();
}

export type ContentPart =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | { type: 'image_url'; image_url: { url: string } };
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface ChatDelta {
  text: string;
  /** With the last chunk. */
  cost?: number;
}

interface Chunk {
  error?: { code?: unknown };
  choices?: { delta?: { content?: unknown } }[];
  usage?: { cost?: unknown };
}

/** A completion as it is written. Aborting `signal` ends the request at OpenRouter too. */
export async function* streamChat(
  key: string,
  input: { model: string; messages: ChatMessage[]; maxTokens: number },
  signal: AbortSignal,
): AsyncGenerator<ChatDelta> {
  const ask = (format: object): Promise<Response> =>
    request('/chat/completions', key, {
      method: 'POST',
      signal,
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        max_tokens: input.maxTokens,
        stream: true,
        // Little thinking: the first stroke should come within seconds.
        reasoning: { effort: 'low', exclude: true },
        usage: { include: true },
        ...format,
      }),
    });
  // Held to JSON. A provider that can't do that is asked again without: the prompt asks for it too.
  const response = await ask({ response_format: { type: 'json_object' } }).catch(
    (error: unknown) => {
      if (error instanceof OpenRouterError && [400, 404, 422].includes(error.status)) {
        return ask({});
      }
      throw error;
    },
  );
  if (response.body === null) return;
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      // `: OPENROUTER PROCESSING` is a comment that keeps the connection open.
      if (!line.startsWith('data:')) continue;
      const data = line.slice('data:'.length).trim();
      if (data === '' || data === '[DONE]') continue;
      const chunk = JSON.parse(data) as Chunk;
      if (chunk.error !== undefined) {
        throw new OpenRouterError(typeof chunk.error.code === 'number' ? chunk.error.code : 502);
      }
      const content = chunk.choices?.[0]?.delta?.content;
      const cost = chunk.usage?.cost;
      yield {
        text: typeof content === 'string' ? content : '',
        ...(typeof cost === 'number' ? { cost } : {}),
      };
    }
  }
}
