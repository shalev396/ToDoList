/**
 * Where a tutor step sits. Each step gets a 1600 × 900 band, the board size of whiteboard-ai-tutor,
 * and text is moved down until it no longer covers what is already there. The model is told a line
 * height it underestimates, especially for a formula, so the check happens before anything is stored.
 */
import { shapeBox, type Box, type DrawShape } from '../../types/whiteboards.js';

/** One step, the height of that project's board. */
export const BAND_HEIGHT = 900;
const MARGIN = 40;
const GAP = 28;

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

const ARGUMENTS: Readonly<Record<string, number>> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  Q: 4,
  S: 4,
  T: 2,
  A: 7,
  Z: 0,
};

/** Moves absolute path coordinates. A relative command is an offset, so it stays. */
function shiftPath(d: string, dx: number, dy: number): string {
  let out = '';
  for (const match of d.matchAll(/([MLHVCQAZ])([^MLHVCQAZ]*)/gi)) {
    const command = match[1] ?? '';
    const size = ARGUMENTS[command.toUpperCase()] ?? 0;
    const numbers = (match[2] ?? '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
    out += command;
    const absolute = command === command.toUpperCase();
    for (let i = 0; i + size <= numbers.length; i += size) {
      const values = numbers.slice(i, i + size).map(Number);
      if (absolute && size > 0) {
        const upper = command.toUpperCase();
        if (upper === 'H') values[0] = (values[0] ?? 0) + dx;
        else if (upper === 'V') values[0] = (values[0] ?? 0) + dy;
        else if (upper === 'A') {
          values[5] = (values[5] ?? 0) + dx;
          values[6] = (values[6] ?? 0) + dy;
        } else {
          for (let j = 0; j < size; j += 2) {
            values[j] = (values[j] ?? 0) + dx;
            values[j + 1] = (values[j + 1] ?? 0) + dy;
          }
        }
      }
      out += values.map((n) => String(Math.round(n * 100) / 100)).join(' ');
    }
  }
  return out === '' ? d : out;
}

/** Slides a shape. A path's data moves with it, so a computed figure stays one piece. */
export function translate(shape: DrawShape, dx: number, dy: number): DrawShape {
  if (dx === 0 && dy === 0) return shape;
  switch (shape.op) {
    case 'write':
    case 'math':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'rect':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'ellipse':
      return { ...shape, cx: shape.cx + dx, cy: shape.cy + dy };
    case 'line':
      return {
        ...shape,
        x1: shape.x1 + dx,
        y1: shape.y1 + dy,
        x2: shape.x2 + dx,
        y2: shape.y2 + dy,
      };
    case 'path':
      return { ...shape, d: shiftPath(shape.d, dx, dy) };
    default:
      return shape;
  }
}

const moved = <T extends DrawShape>(shape: T, dy: number): T => translate(shape, 0, dy) as T;

/** A formula is taller than `size × 1.8`, and a line of writing a little taller than the guess. */
export function footprint(shape: DrawShape): Box {
  const box = shapeBox(shape);
  if (shape.op === 'math') return { ...box, h: Math.max(box.h, shape.size * 2.6), w: box.w * 1.15 };
  if (shape.op === 'write') return { ...box, h: box.h + shape.size * 0.45, w: box.w * 1.1 };
  return box;
}

/**
 * Puts `shape` in the current band without covering `occupied`. `overflow` means it needs the
 * next page: the caller starts a new band at y = 40. A path is left where it was asked; the
 * shapes of one computed figure are shifted together by the caller.
 */
export function settle(
  shape: DrawShape,
  occupied: readonly Box[],
  bandTop: number,
): { shape: DrawShape; overflow: boolean } {
  if (shape.op === 'path' || shape.op === 'line' || shape.op === 'ellipse' || shape.op === 'rect') {
    return { shape, overflow: false };
  }
  const bandBottom = bandTop + BAND_HEIGHT - MARGIN;
  let next: DrawShape = shape;
  let box = footprint(next);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const hit = occupied.find((other) => overlaps(box, other));
    if (hit === undefined) break;
    const dy = hit.y + hit.h + GAP - box.y;
    if (dy <= 0) break;
    next = moved(next, dy);
    box = footprint(next);
  }
  if (box.y + box.h <= bandBottom && box.y >= bandTop) return { shape: next, overflow: false };
  const onto = moved(shape, bandTop + MARGIN - footprint(shape).y);
  return { shape: onto, overflow: box.y + box.h > bandBottom };
}

/**
 * The top of the band that still has room under what is drawn. Null when the page has nowhere
 * left: the old choice, the bottom band, put the next step back on top of the page.
 */
export function bandTopFor(occupied: readonly Box[], pageHeight: number): number | null {
  const bottom = occupied.reduce((y, box) => Math.max(y, box.y + box.h), 0);
  const start = Math.floor(bottom / BAND_HEIGHT) * BAND_HEIGHT;
  if (bottom + 160 <= Math.min(pageHeight, start + BAND_HEIGHT)) return start;
  const next = start + BAND_HEIGHT;
  return next + 160 <= pageHeight ? next : null;
}

const isText = (shape: DrawShape): shape is Extract<DrawShape, { op: 'write' | 'math' }> =>
  shape.op === 'write' || shape.op === 'math';

/** Pushes writing off a figure, and a figure off writing, without pulling the figure apart. */
function unpile(shapes: readonly DrawShape[]): DrawShape[] {
  const occupied: Box[] = [];
  const out: DrawShape[] = [];
  let index = 0;
  while (index < shapes.length) {
    const shape = shapes[index];
    if (shape === undefined) break;
    if (isText(shape)) {
      let next = shape;
      const air = Math.max(GAP, shape.size * 0.75);
      for (let attempt = 0; attempt < 16; attempt += 1) {
        const box = footprint(next);
        let dy = 0;
        for (const other of occupied) {
          if (!overlaps(box, other)) continue;
          dy = Math.max(dy, other.y + other.h + air - box.y);
        }
        if (dy <= 0) break;
        next = moved(next, dy);
      }
      occupied.push(footprint(next));
      out.push(next);
      index += 1;
      continue;
    }
    let end = index;
    while (end < shapes.length) {
      const item = shapes[end];
      if (item === undefined || isText(item)) break;
      end += 1;
    }
    let run = shapes.slice(index, end);
    for (let attempt = 0; attempt < 16; attempt += 1) {
      let dy = 0;
      for (const box of run.map((item) => footprint(item))) {
        for (const other of occupied) {
          if (!overlaps(box, other)) continue;
          dy = Math.max(dy, other.y + other.h + GAP - box.y);
        }
      }
      if (dy <= 0) break;
      run = run.map((item) => moved(item, dy));
    }
    for (const item of run) occupied.push(footprint(item));
    out.push(...run);
    index = end;
  }
  return out;
}

/**
 * Moves a whole step down until it clears `occupied` and stays on the page. A figure's shapes
 * move together, so a label is not left sitting on its graph. Writing that would cover a figure
 * is moved under it first. `freshPage` means it did not fit: the shapes are then at the top of
 * the next page.
 */
export function placeGroup(
  shapes: readonly DrawShape[],
  occupied: readonly Box[],
  pageHeight: number,
): { shapes: DrawShape[]; freshPage: boolean } {
  const boxesOf = (list: readonly DrawShape[]): Box[] => list.map((shape) => footprint(shape));
  const hits = (boxes: readonly Box[]): boolean =>
    boxes.some((box) => occupied.some((other) => overlaps(box, other)));
  const past = (boxes: readonly Box[]): boolean =>
    boxes.some((box) => box.y + box.h > pageHeight - MARGIN);
  let group = unpile(shapes);
  for (let attempt = 0; attempt < 16; attempt += 1) {
    let dy = 0;
    for (const box of boxesOf(group)) {
      for (const other of occupied) {
        if (!overlaps(box, other)) continue;
        dy = Math.max(dy, other.y + other.h + GAP - box.y);
      }
    }
    if (dy <= 0) break;
    group = group.map((shape) => translate(shape, 0, dy));
  }
  const boxes = boxesOf(group);
  if (!hits(boxes) && !past(boxes)) return { shapes: group, freshPage: false };
  const top = Math.min(...boxes.map((box) => box.y));
  return {
    shapes: group.map((shape) => translate(shape, 0, MARGIN - top)),
    freshPage: true,
  };
}
