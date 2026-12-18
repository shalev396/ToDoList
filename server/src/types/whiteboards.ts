/**
 * Whiteboards: the one drawing format the board, the tutor and the MCP tools share. A page is
 * 1600 units wide (A4 portrait by default), origin at the top left, y down.
 *
 * The operations (`write`, `line`, `rect`, `ellipse`, `path`, `erase`) are adapted from Whiteboard
 * AI Tutor's protocol v1 (https://github.com/molly554/whiteboard-ai-tutor, MIT licence); `stroke`
 * (handwriting) and `math` (TeX) are ours. Everything here is data: `path` is a strict list of
 * absolute commands and TeX is rendered untrusted, so no shape can carry markup.
 */
import { z } from 'zod';

export const PAGE_WIDTH = 1600;
export const PAGE_HEIGHT = 2263;
export const PAGE_HEIGHT_MAX = 8000;

export const BOARD_COLOURS = ['ink', 'blue', 'red', 'green', 'gray', 'yellow'] as const;
export const SHAPE_AUTHORS = ['user', 'ai', 'agent'] as const;
export type ShapeAuthor = (typeof SHAPE_AUTHORS)[number];

/** Most shapes one write may carry, and most points one stroke may (x, y, pressure each). */
export const SHAPES_PER_WRITE = 200;
export const STROKE_VALUES_MAX = 15_000;
export const PAGES_MAX = 200;
export const BOARDS_MAX = 500;

const Coord = z.number().min(-2000).max(10_000);
const Size = z.number().min(0).max(10_000);
export const ShapeId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'letters, digits, _ and - only');
const Colour = z.enum(BOARD_COLOURS).default('ink');
const Width = z.number().min(0.5).max(80);
const Fill = z.enum(BOARD_COLOURS).optional();
const Dash = z.boolean().optional();
const Arrow = z.union([z.boolean(), z.literal('both')]).optional();

/** Absolute commands only (M L H V C Q A Z), with numbers: nothing else is a path. */
export const PATH_DATA = /^[MLHVCQAZ0-9eE\s,.+-]+$/;

export const StrokeShape = z.strictObject({
  op: z.literal('stroke'),
  id: ShapeId,
  tool: z.enum(['pen', 'highlighter']),
  color: Colour,
  width: Width,
  /** x, y, pressure (0 to 1), flattened. */
  points: z
    .array(z.number().min(-2000).max(10_000))
    .min(3)
    .max(STROKE_VALUES_MAX)
    .refine((values) => values.length % 3 === 0, 'x, y and pressure for every point'),
});

export const WriteShape = z.strictObject({
  op: z.literal('write'),
  id: ShapeId,
  x: Coord,
  y: Coord,
  text: z.string().min(1).max(2000),
  size: z.number().min(12).max(160).default(40),
  color: Colour,
  anchor: z.enum(['start', 'middle']).optional(),
  underline: z.boolean().optional(),
});

export const MathShape = z.strictObject({
  op: z.literal('math'),
  id: ShapeId,
  x: Coord,
  y: Coord,
  tex: z.string().min(1).max(2000),
  size: z.number().min(12).max(160).default(40),
  color: Colour,
});

export const LineShape = z.strictObject({
  op: z.literal('line'),
  id: ShapeId,
  x1: Coord,
  y1: Coord,
  x2: Coord,
  y2: Coord,
  color: Colour,
  width: Width.default(5),
  arrow: Arrow,
  dash: Dash,
});

export const RectShape = z.strictObject({
  op: z.literal('rect'),
  id: ShapeId,
  x: Coord,
  y: Coord,
  w: Size,
  h: Size,
  color: Colour,
  width: Width.default(5),
  fill: Fill,
});

export const EllipseShape = z.strictObject({
  op: z.literal('ellipse'),
  id: ShapeId,
  cx: Coord,
  cy: Coord,
  rx: Size,
  ry: Size,
  rotate: z.number().min(-360).max(360).optional(),
  color: Colour,
  width: Width.default(5),
  fill: Fill,
});

export const PathShape = z.strictObject({
  op: z.literal('path'),
  id: ShapeId,
  d: z.string().min(1).max(8000).regex(PATH_DATA, 'absolute path commands only (M L H V C Q A Z)'),
  color: Colour,
  width: Width.default(5),
  fill: Fill,
  arrow: Arrow,
  dash: Dash,
});

/** What the tutor and an agent may draw (a stroke is a person's hand). */
export const DrawShapeSchema = z.discriminatedUnion('op', [
  WriteShape,
  MathShape,
  LineShape,
  RectShape,
  EllipseShape,
  PathShape,
]);
export type DrawShape = z.output<typeof DrawShapeSchema>;

export const ShapeSchema = z.discriminatedUnion('op', [
  StrokeShape,
  WriteShape,
  MathShape,
  LineShape,
  RectShape,
  EllipseShape,
  PathShape,
]);
export type Shape = z.output<typeof ShapeSchema>;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function boxOf(xs: readonly number[], ys: readonly number[]): Box {
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const x of xs) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
  }
  for (const y of ys) {
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return Number.isFinite(x0) && Number.isFinite(y0)
    ? { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) }
    : { x: 0, y: 0, w: 0, h: 0 };
}

const ARGUMENTS: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, A: 7 };

/** Points along an arc from (x0, y0), by SVG's own rules (its implementation notes, F.6.5). */
function arcPoints(x0: number, y0: number, arc: readonly number[]): [number, number][] {
  const [rxAsked = 0, ryAsked = 0, turn = 0, large = 0, sweep = 0, x = 0, y = 0] = arc;
  let [rx, ry] = [Math.abs(rxAsked), Math.abs(ryAsked)];
  if (rx === 0 || ry === 0 || (x0 === x && y0 === y)) return [[x, y]];
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const [dx, dy] = [(x0 - x) / 2, (y0 - y) / 2];
  const [px, py] = [cos * dx + sin * dy, cos * dy - sin * dx];
  const grow = Math.sqrt(Math.max(1, (px / rx) ** 2 + (py / ry) ** 2));
  [rx, ry] = [rx * grow, ry * grow];
  const under = (rx * py) ** 2 + (ry * px) ** 2;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - under) / under));
  const [ux, uy] = [(k * rx * py) / ry, (-k * ry * px) / rx];
  const [cx, cy] = [cos * ux - sin * uy + (x0 + x) / 2, sin * ux + cos * uy + (y0 + y) / 2];
  const start = Math.atan2((py - uy) / ry, (px - ux) / rx);
  let sweepBy = Math.atan2((-py - uy) / ry, (-px - ux) / rx) - start;
  if (sweep !== 0 && sweepBy < 0) sweepBy += 2 * Math.PI;
  if (sweep === 0 && sweepBy > 0) sweepBy -= 2 * Math.PI;
  return Array.from({ length: 33 }, (_, i) => {
    const angle = start + (sweepBy * i) / 32;
    const [ax, ay] = [rx * Math.cos(angle), ry * Math.sin(angle)];
    return [cx + cos * ax - sin * ay, cy + sin * ax + cos * ay];
  });
}

/** Where a path can reach: its points, a curve's control points, and along each arc. */
function pathBox(d: string): Box {
  const xs: number[] = [];
  const ys: number[] = [];
  let [x, y] = [0, 0];
  const go = (nextX: number, nextY: number): void => {
    [x, y] = [nextX, nextY];
    xs.push(x);
    ys.push(y);
  };
  for (const [, command = '', rest = ''] of d.matchAll(/([MLHVCQAZ])([^MLHVCQAZ]*)/g)) {
    const size = ARGUMENTS[command];
    if (size === undefined) continue;
    const numbers = (rest.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    for (let i = 0; i + size <= numbers.length; i += size) {
      const values = numbers.slice(i, i + size);
      if (command === 'H') go(values[0] ?? x, y);
      else if (command === 'V') go(x, values[0] ?? y);
      else if (command === 'A') {
        for (const [ax, ay] of arcPoints(x, y, values)) go(ax, ay);
      } else {
        for (let j = 0; j < size; j += 2) go(values[j] ?? x, values[j + 1] ?? y);
      }
    }
  }
  return boxOf(xs, ys);
}

/** Writing wraps here, the same edge the page paints. A one-line guess is how notes covered the next graph. */
const WRITE_EDGE = 40;
const WRITE_MIN = 80;
/** Caveat draws outside a tight line, so notes touched. The page uses this same number. */
export const WRITE_LINE_HEIGHT = 1.7;
const LINE_HEIGHT = WRITE_LINE_HEIGHT;

/** How many rows a line takes once it wraps, and how wide the widest row is. */
function writeBox(shape: Extract<Shape, { op: 'write' }>): Box {
  // Hebrew is wider than the Latin average.
  const letter = /[\u0590-\u08ff]/.test(shape.text) ? 0.65 : 0.55;
  const char = shape.size * letter;
  const room = Math.max(WRITE_MIN, PAGE_WIDTH - shape.x - WRITE_EDGE);
  let rows = 0;
  let wide = char;
  for (const line of shape.text.split('\n')) {
    const width = Math.max(char, line.length * char);
    rows += Math.max(1, Math.ceil(width / room));
    wide = Math.max(wide, Math.min(room, width));
  }
  const x = shape.anchor === 'middle' ? shape.x - wide / 2 : shape.x;
  return boxOf([x, x + wide], [shape.y, shape.y + rows * shape.size * LINE_HEIGHT]);
}

/** About where a shape is: text by an average letter width, a path by where it goes. */
export function shapeBox(shape: Shape): Box {
  switch (shape.op) {
    case 'stroke':
      return boxOf(
        shape.points.filter((_, i) => i % 3 === 0),
        shape.points.filter((_, i) => i % 3 === 1),
      );
    case 'write':
      return writeBox(shape);
    case 'math':
      return boxOf(
        [shape.x, shape.x + Math.min(shape.tex.length, 60) * shape.size * 0.4],
        [shape.y, shape.y + shape.size * 1.8],
      );
    case 'line':
      return boxOf([shape.x1, shape.x2], [shape.y1, shape.y2]);
    case 'rect':
      return boxOf([shape.x, shape.x + shape.w], [shape.y, shape.y + shape.h]);
    case 'ellipse': {
      const angle = ((shape.rotate ?? 0) * Math.PI) / 180;
      const w = Math.hypot(shape.rx * Math.cos(angle), shape.ry * Math.sin(angle));
      const h = Math.hypot(shape.rx * Math.sin(angle), shape.ry * Math.cos(angle));
      return boxOf([shape.cx - w, shape.cx + w], [shape.cy - h, shape.cy + h]);
    }
    case 'path':
      return pathBox(shape.d);
  }
}

// ─── The AI block ───────────────────────────────────────────────────────────

/** What a page is ruled with. */
export const PAPERS = ['blank', 'lines', 'grid', 'dots'] as const;
export type Paper = (typeof PAPERS)[number];

/** The one area the tutor and agents may draw in, when the member marked one. */
export const AiBlockSchema = z.strictObject({
  pageId: z.string().min(1).max(100),
  x: z.number().min(0).max(PAGE_WIDTH),
  y: z.number().min(0).max(PAGE_HEIGHT_MAX),
  w: z.number().min(40).max(PAGE_WIDTH),
  h: z.number().min(40).max(PAGE_HEIGHT_MAX),
});
export type AiBlock = z.output<typeof AiBlockSchema>;

/** Text boxes are estimates and strokes have width: this much over the edge is still inside. */
const BLOCK_SLACK = 12;

export const isInside = (box: Box, block: Box, slack = BLOCK_SLACK): boolean =>
  box.x >= block.x - slack &&
  box.y >= block.y - slack &&
  box.x + box.w <= block.x + block.w + slack &&
  box.y + box.h <= block.y + block.h + slack;

/** The shape as it may be drawn in the block: text is moved and made smaller to fit. Else null. */
export function fitInBlock(shape: DrawShape, block: Box): DrawShape | null {
  if (isInside(shapeBox(shape), block)) return shape;
  if (shape.op !== 'write' && shape.op !== 'math') return null;
  const wide = shapeBox(shape);
  const ratio = Math.min(1, block.w / wide.w, block.h / wide.h);
  if (ratio < 0.5) return null;
  const size = Math.max(12, Math.floor(shape.size * ratio));
  const box = shapeBox({ ...shape, size });
  const into = (from: number, length: number, start: number, room: number): number =>
    Math.max(start, Math.min(from, start + room - length)) - from;
  const fitted = {
    ...shape,
    size,
    x: Math.round(shape.x + into(box.x, box.w, block.x, block.w)),
    y: Math.round(shape.y + into(box.y, box.h, block.y, block.h)),
  };
  return isInside(shapeBox(fitted), block) ? fitted : null;
}

// ─── What the API answers ───────────────────────────────────────────────────

export interface WhiteboardView {
  id: string;
  title: string;
  folder: string | null;
  pageCount: number;
  paper: Paper;
  block: AiBlock | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WhiteboardPageView {
  id: string;
  order: number;
  width: number;
  height: number;
  /** A short-lived link to the imported page's picture; null for a blank page. */
  backgroundUrl: string | null;
}

export interface WhiteboardObjectView {
  id: string;
  pageId: string;
  author: ShapeAuthor;
  rev: number;
  /** Null: it was erased. */
  shape: Shape | null;
}

export interface WhiteboardDetail extends WhiteboardView {
  rev: number;
  pages: WhiteboardPageView[];
  objects: WhiteboardObjectView[];
  sources: WhiteboardSourceView[];
}

export interface WhiteboardChanges {
  rev: number;
  /** Changes when pages were added or removed: the board then loads itself again. */
  pageCount: number;
  objects: WhiteboardObjectView[];
  /** There is more than fits in one answer: ask again at once, from `rev`. */
  more: boolean;
  /** An agent or the tutor drew in the last minute: ask again soon. */
  live: boolean;
}

export interface WhiteboardSourceView {
  id: string;
  title: string;
  kind: 'pdf' | 'notability';
  createdAt: Date;
}
