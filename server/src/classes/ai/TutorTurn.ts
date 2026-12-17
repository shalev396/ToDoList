/**
 * One turn of the tutor: a question (or "next step") about the page being written on, answered by
 * drawing on it, one operation at a time, each sent on and stored the moment it is complete. A full
 * answer is several steps, each on a 1600 × 900 band, and the notebook grows when a band does not
 * fit. The model can only draw: it is given no tools, and what it writes is checked as any shape is.
 */
import { randomBytes } from 'node:crypto';

import { z } from 'zod';

import { getCreateQuotaRepository, getTutorUsageRepository } from '../../models/index.js';
import { logger } from '../../services/logger.js';
import {
  REASONING_EFFORTS,
  TUTOR_ACTIONS,
  type ReasoningEffort,
  type TutorErrorCode,
  type TutorEvent,
  type TutorModel,
} from '../../types/ai.js';
import {
  DrawShapeSchema,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  ShapeId,
  shapeBox,
  type Box,
  type DrawShape,
} from '../../types/whiteboards.js';
import type { Caller } from '../base/Caller.js';
import { BAND_HEIGHT, bandTopFor, settle, translate } from '../whiteboard/pack.js';
import { placedOn, roomOn } from '../whiteboard/layout.js';
import type { Whiteboard } from '../whiteboard/Whiteboard.js';
import { AiKey } from './AiKey.js';
import { JsonObjects } from './jsonObjects.js';
import { OpenRouterError, streamChat, type ChatMessage, type ContentPart } from './openRouter.js';
import { lowerPlot } from './plot.js';
import { STYLES, TASKS, TUTOR_RULES } from './tutorPrompt.js';

const TURNS_PER_HOUR = 120;
const HOUR_MS = 3_600_000;
/** A hint is one step. A full answer is several, and the member is paying for the tokens. */
const FULL_TOKENS = 8000;
const STEP_TOKENS = 2800;
/** Under the stream origin's read timeout, with room for the last stroke to be stored. */
const FULL_MS = 110_000;
const STEP_MS = 50_000;
const STOP_LOOK_MS = 1000;
const MARGIN = 40;

export const TutorTurnBody = z.strictObject({
  action: z.enum(TUTOR_ACTIONS).default('ask'),
  prompt: z.string().trim().max(4000).default(''),
  pageId: z.string().min(1).max(100),
  /** Words and formulas, or a figure for every idea. */
  style: z.enum(['text', 'visual']).default('text'),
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
  /** Measured boxes of formulas already on the page: taller than a guess from the TeX. */
  boxes: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(80),
        x: z.number().min(-500).max(10_000),
        y: z.number().min(-500).max(10_000),
        w: z.number().min(0).max(10_000),
        h: z.number().min(0).max(10_000),
      }),
    )
    .max(300)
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
const Plot = z.object({
  op: z.literal('plot'),
  id: ShapeId,
  kind: z.string().max(20).optional(),
  expr: z.string().max(200).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().optional(),
  h: z.number().optional(),
  color: z.string().max(20).optional(),
});

function errorCodeOf(error: unknown): TutorErrorCode {
  if (!(error instanceof OpenRouterError)) return 'unavailable';
  if (error.status === 401 || error.status === 403) return 'key_refused';
  if (error.status === 402) return 'no_credit';
  return error.status === 429 ? 'busy' : 'unavailable';
}

const fullAnswer = (action: TutorTurnInput['action']): boolean =>
  action === 'ask' || action === 'explain';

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
  const measured = new Map((input.boxes ?? []).map((box) => [box.id, box]));
  const occupied = placed.map(({ id, box }) => (id === null ? box : (measured.get(id) ?? box)));
  const bandTop = bandTopFor(occupied, height);
  const below = occupied.reduce((y, box) => Math.max(y, box.y + box.h), bandTop);
  const state = JSON.stringify({
    page: { width: PAGE_WIDTH, height },
    band: [bandTop + MARGIN, Math.min(height - MARGIN, bandTop + BAND_HEIGHT - MARGIN)],
    below: Math.round(below + 28),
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
    {
      type: 'text',
      text: `<board>${state}</board>\n\n${TASKS[input.action]}\n${STYLES[input.style]}${said}`,
    },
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

  const full = fullAnswer(input.action);
  const abort = new AbortController();
  const timer = setTimeout(
    () => {
      abort.abort();
    },
    full ? FULL_MS : STEP_MS,
  );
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
  const told = {
    rev: 0,
    firstMs: null as number | null,
    cost: null as number | null,
    promptTokens: 0,
    completionTokens: 0,
  };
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

  const pages = await board.pages();
  const objects = await board.objects();
  let pageId = input.pageId;
  let height = pages.find(({ id }) => id === pageId)?.height ?? PAGE_HEIGHT;
  const measured = new Map((input.boxes ?? []).map((box) => [box.id, box]));
  let occupied: Box[] = objects.flatMap(({ pageId: id, shape }) =>
    id === pageId && shape !== null ? [measured.get(id) ?? shapeBox(shape)] : [],
  );
  let bandTop = bandTopFor(occupied, height);

  const nextPage = async (): Promise<boolean> => {
    try {
      pageId = await board.addBlankPage();
    } catch {
      return false;
    }
    height = PAGE_HEIGHT;
    occupied = [];
    bandTop = 0;
    emit({ type: 'page', pageId });
    return true;
  };

  /** Puts the shapes in the current band, or on the next page when the band is full. */
  const drawShapes = async (shapes: DrawShape[]): Promise<void> => {
    if (shapes.length === 0 || abort.signal.aborted) return;
    const boxes = shapes.map((shape) => shapeBox(shape));
    const top = Math.min(...boxes.map((box) => box.y));
    const bottom = Math.max(...boxes.map((box) => box.y + box.h));
    const aimed = Math.max(bandTop, Math.floor(top / BAND_HEIGHT) * BAND_HEIGHT);
    const covered = boxes.some((box) =>
      occupied.some(
        (other) =>
          box.x < other.x + other.w &&
          box.x + box.w > other.x &&
          box.y < other.y + other.h &&
          box.y + box.h > other.y,
      ),
    );
    let group = shapes;
    // A computed figure stays one piece. A single shape is placed where the model put it.
    if (shapes.length > 1 && (covered || bottom > aimed + BAND_HEIGHT - MARGIN)) {
      const room = height - MARGIN - (aimed + BAND_HEIGHT);
      if (room < bottom - top) {
        if (!(await nextPage())) return;
        group = shapes.map((shape) => translate(shape, 0, MARGIN - top));
      } else {
        bandTop = aimed + BAND_HEIGHT;
        group = shapes.map((shape) => translate(shape, 0, bandTop + MARGIN - top));
      }
    }
    for (const shape of group) {
      let next = shape;
      if (shape.op === 'write' || shape.op === 'math') {
        // The band the model aimed at, so a note lower on the page is not pulled back up.
        const aimed = Math.max(0, Math.floor(shapeBox(shape).y / BAND_HEIGHT) * BAND_HEIGHT);
        const settled = settle(shape, occupied, aimed);
        if (settled.overflow) {
          if (!(await nextPage())) return;
          next = settle(shape, [], 0).shape;
        } else {
          next = settled.shape;
        }
      }
      const id = next.id.slice(0, 50);
      const drawn = board.allowed(pageId, { ...next, id: `${turn}${id}` });
      if (drawn === null) continue;
      drawnNow.add(id);
      occupied.push(shapeBox(drawn));
      emit({ type: 'shape', pageId, shape: drawn });
      store({ upsert: [{ pageId, shape: drawn }] });
      told.firstMs ??= Date.now() - started.getTime();
    }
  };

  let placing: Promise<void> = Promise.resolve();
  const enqueue = (work: () => Promise<void> | void): void => {
    placing = placing.then(work).catch(() => {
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
    if (object !== null && typeof object === 'object' && 'ops' in object) {
      const ops = (object as { ops?: unknown }).ops;
      if (Array.isArray(ops)) {
        const say = Say.safeParse(object);
        if (say.success) {
          emit({ type: 'say', text: say.data.say });
          told.firstMs ??= Date.now() - started.getTime();
        }
        for (const op of ops) handle(op);
        return;
      }
    }
    const say = Say.safeParse(object);
    const erase = Erase.safeParse(object);
    const plot = Plot.safeParse(object);
    const shape = DrawShapeSchema.safeParse(object);
    if (say.success) {
      emit({ type: 'say', text: say.data.say });
    } else if (!draws) {
      return;
    } else if (erase.success) {
      enqueue(() => {
        const ids = erase.data.ids.flatMap(nameOf);
        if (ids.length === 0) return;
        emit({ type: 'erase', ids });
        store({ remove: ids });
        told.firstMs ??= Date.now() - started.getTime();
      });
      return;
    } else if (plot.success) {
      enqueue(() => drawShapes(lowerPlot(plot.data)));
      return;
    } else if (shape.success) {
      enqueue(() => drawShapes([shape.data]));
      return;
    } else {
      return;
    }
    told.firstMs ??= Date.now() - started.getTime();
  };

  let model: TutorModel = 'google/gemini-3.8-flash';
  let effort: ReasoningEffort = 'low';
  try {
    const messages = await messagesFor(board, input);
    const ran = await AiKey.use(caller, async (key, choice) => {
      model = choice.model;
      effort = REASONING_EFFORTS.find((known) => known === choice.effort) ?? 'low';
      const objects = new JsonObjects();
      const chat = {
        model,
        messages,
        maxTokens: full ? FULL_TOKENS : STEP_TOKENS,
        effort,
      };
      for await (const delta of streamChat(key, chat, abort.signal)) {
        told.cost = delta.cost ?? told.cost;
        told.promptTokens = delta.promptTokens ?? told.promptTokens;
        told.completionTokens = delta.completionTokens ?? told.completionTokens;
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
  await placing;
  await writes;
  if (told.cost !== null || told.promptTokens > 0 || told.completionTokens > 0) {
    await (
      await getTutorUsageRepository()
    )
      .record(caller.workspaceId, {
        ownerUserId: caller.userId,
        boardId: board.id,
        model,
        costUsd: told.cost ?? 0,
        promptTokens: told.promptTokens,
        completionTokens: told.completionTokens,
        ms: Date.now() - started.getTime(),
      })
      .catch(() => undefined);
  }
  const [code] = failures;
  if (code !== undefined) emit({ type: 'error', code });
  emit({
    type: 'done',
    rev: told.rev,
    firstMs: told.firstMs,
    ms: Date.now() - started.getTime(),
    cost: told.cost,
  });
}
