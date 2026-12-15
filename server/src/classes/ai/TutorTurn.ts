/**
 * One turn of the tutor: a question (or "next step") about the page being written on, answered by
 * drawing on it, one operation at a time, each sent on and stored the moment it is complete. The
 * model can only draw: it is given no tools, and what it writes is checked as any shape is.
 */
import { randomBytes } from 'node:crypto';

import { z } from 'zod';

import { getCreateQuotaRepository } from '../../models/index.js';
import { logger } from '../../services/logger.js';
import { TUTOR_ACTIONS, type TutorErrorCode, type TutorEvent } from '../../types/ai.js';
import { DrawShapeSchema, PAGE_HEIGHT, PAGE_WIDTH, ShapeId } from '../../types/whiteboards.js';
import type { Caller } from '../base/Caller.js';
import { placedOn, roomOn } from '../whiteboard/layout.js';
import type { Whiteboard } from '../whiteboard/Whiteboard.js';
import { AiKey } from './AiKey.js';
import { JsonObjects } from './jsonObjects.js';
import { OpenRouterError, streamChat, type ChatMessage, type ContentPart } from './openRouter.js';
import { TASKS, TUTOR_RULES } from './tutorPrompt.js';

const TURNS_PER_HOUR = 120;
const HOUR_MS = 3_600_000;
const MAX_TOKENS = 4000;
const TURN_MS = 90_000;
const STOP_LOOK_MS = 1000;

export const TutorTurnBody = z.strictObject({
  action: z.enum(TUTOR_ACTIONS).default('ask'),
  prompt: z.string().trim().max(4000).default(''),
  pageId: z.string().min(1).max(100),
  /** The page as it looks, so the tutor reads handwriting. */
  picture: z
    .string()
    .max(2_500_000)
    .regex(/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/, 'a picture as a data URL')
    .optional(),
  /** The bands of the page with nothing printed or drawn on them, as the browser sees it. */
  room: z
    .array(z.tuple([z.number().min(0).max(10_000), z.number().min(0).max(10_000)]))
    .max(20)
    .optional(),
  /** The last thing asked in words, when this turn is a button: finds the same exercise again. */
  about: z.string().trim().max(4000).default(''),
  /** What was said before, the oldest first. */
  history: z
    .array(z.strictObject({ role: z.enum(['user', 'assistant']), text: z.string().max(2000) }))
    .max(8)
    .default([]),
});
export type TutorTurnInput = z.output<typeof TutorTurnBody>;

const Say = z.object({ say: z.string().trim().min(1).max(2000) });
const Erase = z.object({ op: z.literal('erase'), ids: z.array(ShapeId).min(1).max(200) });

function errorCodeOf(error: unknown): TutorErrorCode {
  if (!(error instanceof OpenRouterError)) return 'unavailable';
  if (error.status === 401 || error.status === 403) return 'key_refused';
  if (error.status === 402) return 'no_credit';
  return error.status === 429 ? 'busy' : 'unavailable';
}

async function relevant(
  board: Whiteboard,
  { prompt, about, pageId }: TutorTurnInput,
): ReturnType<Whiteboard['findRelevant']> {
  const found = prompt === '' ? [] : await board.findRelevant(prompt, pageId);
  return found.length > 0 ? found : board.findRelevant(about, pageId);
}

async function messagesFor(board: Whiteboard, input: TutorTurnInput): Promise<ChatMessage[]> {
  const [pages, objects, parts] = await Promise.all([
    board.pages(),
    board.objects(),
    relevant(board, input),
  ]);
  const { block } = board;
  const height = pages.find(({ id }) => id === input.pageId)?.height ?? PAGE_HEIGHT;
  const placed = placedOn(objects, input.pageId);
  const state = JSON.stringify({
    page: { width: PAGE_WIDTH, height },
    ...(block === null
      ? { room: roomOn(placed, height, input.room) }
      : {
          block: { x: block.x, y: block.y, w: block.w, h: block.h },
          room: roomOn(
            placed.filter(({ box }) => box.x < block.x + block.w && box.x + box.w > block.x),
            height,
            input.room,
          )
            .map(
              ([from, to]) => [Math.max(from, block.y), Math.min(to, block.y + block.h)] as const,
            )
            .filter(([from, to]) => to - from >= 40),
        }),
    onPage: placed.slice(-150),
  });
  const said = input.prompt === '' ? '' : `\n\nThe student: ${input.prompt}`;
  const ask: ContentPart[] = [
    { type: 'text', text: `<board>${state}</board>\n\n${TASKS[input.action]}${said}` },
  ];
  if (input.picture !== undefined) {
    ask.unshift({ type: 'image_url', image_url: { url: input.picture } });
  }
  // What stays the same from turn to turn goes first, so the provider can reuse it.
  const cached = (text: string): ContentPart => ({
    type: 'text',
    text,
    cache_control: { type: 'ephemeral' },
  });
  const texts = parts.map(({ page, text }) => `[page ${String(page)}]\n${text}`).join('\n\n');
  return [
    {
      role: 'system',
      content: [
        cached(TUTOR_RULES),
        ...(texts === '' ? [] : [cached(`<document>\n${texts}\n</document>`)]),
      ],
    },
    ...input.history.map(({ role, text }) => ({ role, content: text })),
    { role: 'user', content: ask },
  ];
}

/** Runs a turn, telling `emit` each thing as it happens. A failure is an event, not a throw. */
export async function runTutorTurn(
  caller: Caller,
  board: Whiteboard,
  input: TutorTurnInput,
  emit: (event: TutorEvent) => void,
): Promise<void> {
  const started = new Date();
  const hour = new Date(Math.floor(started.getTime() / HOUR_MS) * HOUR_MS);
  const quota = await getCreateQuotaRepository();
  if (!(await quota.reserve(caller.userId, 'tutor', hour, TURNS_PER_HOUR))) {
    emit({ type: 'error', code: 'quota' });
    return;
  }

  const abort = new AbortController();
  const timer = setTimeout(() => {
    abort.abort();
  }, TURN_MS);
  const look = setInterval(() => {
    void board.stoppedSince(started).then(
      (stopped) => {
        if (stopped) abort.abort();
      },
      () => undefined,
    );
  }, STOP_LOOK_MS);

  // This turn's ids get a prefix of their own: a model reuses "title" every time.
  const turn = `t${randomBytes(4).toString('hex')}-`;
  const drawnNow = new Set<string>();
  const told = { rev: 0, firstMs: null as number | null, cost: null as number | null };
  let writes: Promise<unknown> = Promise.resolve();
  const failures: TutorErrorCode[] = [];
  /** Stored in order, without keeping the next stroke waiting. */
  const store = (change: Parameters<Whiteboard['write']>[1]): void => {
    writes = writes
      .then(async () => {
        told.rev = await board.write('ai', change);
      })
      .catch(() => {
        failures.push('unavailable');
        abort.abort();
      });
  };

  /** Ids this turn drew go by their stored name; the student's own are left out. */
  const erasable = await board.erasable();
  const draws = input.action !== 'chat';
  const nameOf = (id: string): string[] => {
    if (drawnNow.has(id)) return [`${turn}${id}`];
    return erasable.has(id) ? [id] : [];
  };
  const handle = (object: unknown): void => {
    const say = Say.safeParse(object);
    const erase = Erase.safeParse(object);
    const shape = DrawShapeSchema.safeParse(object);
    if (say.success) {
      emit({ type: 'say', text: say.data.say });
    } else if (!draws) {
      return;
    } else if (erase.success) {
      const ids = erase.data.ids.flatMap(nameOf);
      if (ids.length === 0) return;
      emit({ type: 'erase', ids });
      store({ remove: ids });
    } else if (shape.success) {
      const id = shape.data.id.slice(0, 50);
      const drawn = board.allowed(input.pageId, { ...shape.data, id: `${turn}${id}` });
      if (drawn === null) return;
      drawnNow.add(id);
      emit({ type: 'shape', pageId: input.pageId, shape: drawn });
      store({ upsert: [{ pageId: input.pageId, shape: drawn }] });
    } else {
      return;
    }
    told.firstMs ??= Date.now() - started.getTime();
  };

  try {
    const messages = await messagesFor(board, input);
    const ran = await AiKey.use(caller, async (key, model) => {
      const objects = new JsonObjects();
      const chat = { model, messages, maxTokens: MAX_TOKENS };
      for await (const delta of streamChat(key, chat, abort.signal)) {
        told.cost = delta.cost ?? told.cost;
        for (const object of objects.feed(delta.text)) handle(object);
      }
      return true;
    });
    if (ran === null) failures.push('no_key');
    else if (told.firstMs === null) failures.push('empty');
  } catch (error) {
    const stopped = abort.signal.aborted && (await board.stoppedSince(started).catch(() => false));
    if (!stopped) {
      // The status or the class only: the request holds the key and the student's work.
      const what = error instanceof Error ? error.name : 'unknown';
      logger.warn(`tutor turn failed: ${error instanceof OpenRouterError ? error.message : what}`);
      failures.push(errorCodeOf(error));
    }
  } finally {
    clearTimeout(timer);
    clearInterval(look);
  }
  await writes;
  const [code] = failures;
  if (code !== undefined) emit({ type: 'error', code });
  emit({ type: 'done', ...told, ms: Date.now() - started.getTime() });
}
