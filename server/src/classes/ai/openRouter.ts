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

export interface ListedModel {
  id: string;
  name: string;
  reasoning: boolean;
}

let catalog: { at: number; models: ListedModel[] } | null = null;
const CATALOG_MS = 60 * 60 * 1000;

/** OpenRouter's public model list, kept for an hour. Empty when it cannot be read. */
export async function listModels(): Promise<ListedModel[]> {
  if (catalog !== null && Date.now() - catalog.at < CATALOG_MS) return catalog.models;
  const send = fetchForTests ?? fetch;
  try {
    const response = await send(`${BASE}/models`, {
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return catalog?.models ?? [];
    }
    const body = (await response.json()) as {
      data?: { id?: unknown; name?: unknown; supported_parameters?: unknown }[];
    };
    const models = (body.data ?? []).flatMap((row): ListedModel[] => {
      if (typeof row.id !== 'string' || row.id.length > 160) return [];
      const parameters = Array.isArray(row.supported_parameters) ? row.supported_parameters : [];
      return [
        {
          id: row.id,
          name: typeof row.name === 'string' && row.name !== '' ? row.name : row.id,
          reasoning: parameters.includes('reasoning') || parameters.includes('include_reasoning'),
        },
      ];
    });
    catalog = { at: Date.now(), models };
    return models;
  } catch {
    return catalog?.models ?? [];
  }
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
  promptTokens?: number;
  completionTokens?: number;
}

interface Chunk {
  error?: { code?: unknown };
  choices?: { delta?: { content?: unknown } }[];
  usage?: {
    cost?: unknown;
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
  };
}

const countOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** A completion as it is written. Aborting `signal` ends the request at OpenRouter too. */
export async function* streamChat(
  key: string,
  input: {
    model: string;
    messages: ChatMessage[];
    maxTokens: number;
    /** `off` asks for no reasoning, so the first stroke is not waiting on it. */
    effort: 'off' | 'low' | 'medium' | 'high';
  },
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
        // Off is the absence of the setting. The rest is how hard the model thinks.
        ...(input.effort === 'off' ? {} : { reasoning: { effort: input.effort, exclude: true } }),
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
      const promptTokens = countOf(chunk.usage?.prompt_tokens);
      const completionTokens = countOf(chunk.usage?.completion_tokens);
      yield {
        text: typeof content === 'string' ? content : '',
        ...(typeof cost === 'number' ? { cost } : {}),
        ...(promptTokens === undefined ? {} : { promptTokens }),
        ...(completionTokens === undefined ? {} : { completionTokens }),
      };
    }
  }
}
