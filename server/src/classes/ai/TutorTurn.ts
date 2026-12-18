/**
 * One turn of the tutor: a question (or "next step") about the page being written on, answered by
 * drawing on it, one operation at a time, each sent on and stored the moment it is complete. A full
 * answer is several steps, each on a 1600 × 900 band, and the notebook grows when a band does not
 * fit. What it writes is checked as any shape is. A highlight, a move and a page are sized here, not by the model.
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
  BOARD_COLOURS,
  DrawShapeSchema,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  ShapeId,
  isInside,
  shapeBox,
  type Box,
  type DrawShape,
  type Shape,
  type ShapeAuthor,
} from '../../types/whiteboards.js';
import type { Caller } from '../base/Caller.js';
import { BAND_HEIGHT, bandTopFor, footprint, placeGroup } from '../whiteboard/pack.js';
import { placedOn, roomOn } from '../whiteboard/layout.js';
import type { Whiteboard } from '../whiteboard/Whiteboard.js';
import { AiKey } from './AiKey.js';
import { JsonObjects } from './jsonObjects.js';
import { OpenRouterError, streamChat, type ChatMessage, type ContentPart } from './openRouter.js';
import { lowerPlot } from './plot.js';
import { highlightFor, moveShapeTo, opensFreshPage } from './tutorOps.js';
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
const Mark = z.object({
  op: z.literal('mark'),
  id: ShapeId,
  color: z.enum(BOARD_COLOURS).optional(),
});
const Move = z.object({
  op: z.literal('move'),
  id: ShapeId,
  x: z.number().min(-2000).max(10_000),
  y: z.number().min(-2000).max(10_000),
});
const AddPage = z.object({ op: z.literal('page') });
const DropPage = z.object({
  op: z.literal('dropPage'),
  id: z.string().min(1).max(100).optional(),
});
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

async function messagesFor(
  board: Whiteboard,
  input: TutorTurnInput,
  /** The picture is a document or a full page; the board state is the empty page to draw on. */
  separate: boolean,
): Promise<ChatMessage[]> {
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
  const bandTop = bandTopFor(occupied, height) ?? 0;
  const below = occupied.reduce((y, box) => Math.max(y, box.y + box.h), bandTop);
  const state = JSON.stringify({
    page: { width: PAGE_WIDTH, height },
    pages: pages.map((page) => ({
      id: page.id,
      empty:
        page.backgroundKey === null &&
        !objects.some((object) => object.pageId === page.id && object.shape !== null),
    })),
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
  const place =
    input.action === 'chat'
      ? ''
      : separate
        ? '\n\nThe picture is the page the student is looking at. That page is full, so draw on the empty page in <board>, from y = 40. Do not reuse the picture’s coordinates.'
        : '\n\nThe picture is this page. Write in an empty part of it. When it shows a heading such as Solution, start on the next line under that word. Do not emit page while room still has a band.';
  const ask: ContentPart[] = [
    {
      type: 'text',
      text: `<board>${state}</board>\n\n${TASKS[input.action]}\n${STYLES[input.style]}${said}${place}`,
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
  let asked = input;
  let separate = false;
  // A page with no empty band left is not where the next idea goes. A document with room stays.
  if (input.action !== 'chat' && board.block === null) {
    const current = pages.find((page) => page.id === input.pageId);
    if (current !== undefined) {
      const bottom = objects.reduce((y, object) => {
        if (object.pageId !== current.id || object.shape === null) return y;
        const box = shapeBox(object.shape);
        return Math.max(y, box.y + box.h);
      }, 0);
      if (opensFreshPage(bottom, current.height, input.room)) {
        try {
          const opened = await board.addBlankPage(current.id);
          asked = {
            action: input.action,
            prompt: input.prompt,
            pageId: opened,
            style: input.style,
            about: input.about,
            history: input.history,
            ...(input.picture === undefined ? {} : { picture: input.picture }),
          };
          separate = true;
          emit({ type: 'page', pageId: opened, after: current.id });
        } catch {
          asked = input;
        }
      }
    }
  }
  let pageId = asked.pageId;
  let height = pages.find(({ id }) => id === pageId)?.height ?? PAGE_HEIGHT;
  const measured = new Map((asked.boxes ?? []).map((box) => [box.id, box]));
  const taken = (shape: Shape): Box => {
    const seen = measured.get(shape.id);
    if (seen !== undefined) return seen;
    return shape.op === 'stroke' ? shapeBox(shape) : footprint(shape);
  };
  let occupied: Box[] = objects.flatMap((object) =>
    object.pageId === pageId && object.shape !== null ? [taken(object.shape)] : [],
  );
  const byId = new Map<string, { pageId: string; author: ShapeAuthor; shape: Shape }>();
  for (const object of objects) {
    if (object.shape !== null) {
      byId.set(object.id, { pageId: object.pageId, author: object.author, shape: object.shape });
    }
  }
  const show = (targetPage: string, drawn: Shape, author: ShapeAuthor, created: boolean): void => {
    if (created) {
      const bare = drawn.id.startsWith(turn) ? drawn.id.slice(turn.length) : drawn.id;
      drawnNow.add(bare);
    }
    if (targetPage === pageId) {
      occupied.push(drawn.op === 'stroke' ? shapeBox(drawn) : footprint(drawn));
    }
    byId.set(drawn.id, { pageId: targetPage, author, shape: drawn });
    emit({ type: 'shape', pageId: targetPage, shape: drawn, author });
    store({ upsert: [{ pageId: targetPage, shape: drawn }] });
    told.firstMs ??= Date.now() - started.getTime();
  };
  const onThisBoard = (targetPage: string, shape: Shape): boolean => {
    const { block } = board;
    return block === null || (targetPage === block.pageId && isInside(shapeBox(shape), block));
  };

  const nextPage = async (after: string): Promise<boolean> => {
    try {
      pageId = await board.addBlankPage(after);
    } catch {
      return false;
    }
    height = PAGE_HEIGHT;
    occupied = [];
    emit({ type: 'page', pageId, after });
    return true;
  };

  /** Puts the shapes under what is already there, or on the next page when this one is full. */
  const drawShapes = async (shapes: DrawShape[]): Promise<void> => {
    if (shapes.length === 0 || abort.signal.aborted) return;
    const placed = placeGroup(shapes, occupied, height);
    // A marked area stays on its page: moving the step to a new page would throw it away.
    const list = placed.freshPage && board.block !== null ? shapes : placed.shapes;
    if (placed.freshPage && board.block === null && !(await nextPage(pageId))) return;
    for (const shape of list) {
      const id = shape.id.slice(0, 50);
      const drawn = board.allowed(pageId, { ...shape, id: `${turn}${id}` });
      if (drawn === null) continue;
      show(pageId, drawn, 'ai', true);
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
    const mark = Mark.safeParse(object);
    const move = Move.safeParse(object);
    const addPage = AddPage.safeParse(object);
    const drop = DropPage.safeParse(object);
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
    } else if (mark.success) {
      enqueue(() => {
        const found = byId.get(`${turn}${mark.data.id.slice(0, 50)}`) ?? byId.get(mark.data.id);
        if (found?.shape === undefined) return;
        const rect = highlightFor(
          found.shape,
          mark.data.color ?? 'yellow',
          `m-${mark.data.id}`.slice(0, 50),
          found.pageId === pageId
            ? height
            : (pages.find((page) => page.id === found.pageId)?.height ?? PAGE_HEIGHT),
        );
        if (rect === null) return;
        const drawn = board.allowed(found.pageId, {
          ...rect,
          id: `${turn}${rect.id.slice(0, 50)}`,
        });
        if (drawn === null || !onThisBoard(found.pageId, drawn)) return;
        show(found.pageId, drawn, 'ai', true);
      });
      return;
    } else if (move.success) {
      enqueue(() => {
        const found = byId.get(`${turn}${move.data.id.slice(0, 50)}`) ?? byId.get(move.data.id);
        if (found === undefined) return;
        const next = moveShapeTo(found.shape, move.data.x, move.data.y);
        if (next === null || !onThisBoard(found.pageId, next)) return;
        show(found.pageId, next, found.author, false);
      });
      return;
    } else if (addPage.success) {
      if (board.block !== null) return;
      enqueue(async () => {
        await nextPage(pageId);
      });
      return;
    } else if (drop.success) {
      if (board.block !== null) return;
      enqueue(async () => {
        const target = drop.data.id ?? pageId;
        const held = await board.pages();
        const page = held.find((item) => item.id === target);
        if (page === undefined || held.length <= 1 || page.backgroundKey !== null) return;
        if ([...byId.values()].some((item) => item.pageId === target)) return;
        try {
          await board.deletePage(target);
        } catch {
          return;
        }
        emit({ type: 'drop', pageId: target });
        told.firstMs ??= Date.now() - started.getTime();
        if (target !== pageId) return;
        const next = held.filter((item) => item.id !== target).at(-1);
        if (next === undefined) return;
        pageId = next.id;
        height = next.height;
        occupied = [];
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
    const messages = await messagesFor(board, asked, separate);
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
