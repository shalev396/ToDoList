/**
 * Decisions the tutor must not make itself: whether this page still has room, a highlight sized to
 * the shape it marks, and a move that keeps the shape's own geometry.
 */
import {
  DrawShapeSchema,
  PAGE_WIDTH,
  ShapeSchema,
  shapeBox,
  type DrawShape,
  type Shape,
} from '../../types/whiteboards.js';

/** A band at least this tall is enough for a title and a line, so the page is not finished. */
export const ROOM_BAND = 160;

const round = (value: number): number => Math.round(value * 10) / 10;

/** Absolute path data, moved: only coordinates change (an arc's radii, angle and flags don't). */
function movedPath(d: string, dx: number, dy: number): string {
  const sizeOf: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, A: 7 };
  return d.replace(/([MLHVCQAZ])([^MLHVCQAZ]*)/g, (_, command: string, rest: string) => {
    const size = sizeOf[command];
    if (size === undefined) return command;
    const numbers = (rest.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    const moved = numbers.map((value, index) => {
      const place = index % size;
      if (command === 'H') return value + dx;
      if (command === 'V') return value + dy;
      if (command === 'A') return place === 5 ? value + dx : place === 6 ? value + dy : value;
      return value + (place % 2 === 0 ? dx : dy);
    });
    return `${command} ${moved.map(round).join(' ')} `;
  });
}

function shifted(shape: Shape, dx: number, dy: number): Shape {
  switch (shape.op) {
    case 'stroke':
      return {
        ...shape,
        points: shape.points.map((value, index) =>
          index % 3 === 0 ? round(value + dx) : index % 3 === 1 ? round(value + dy) : value,
        ),
      };
    case 'write':
    case 'math':
    case 'rect':
      return { ...shape, x: round(shape.x + dx), y: round(shape.y + dy) };
    case 'line':
      return {
        ...shape,
        x1: round(shape.x1 + dx),
        x2: round(shape.x2 + dx),
        y1: round(shape.y1 + dy),
        y2: round(shape.y2 + dy),
      };
    case 'ellipse':
      return { ...shape, cx: round(shape.cx + dx), cy: round(shape.cy + dy) };
    case 'path':
      return { ...shape, d: movedPath(shape.d, dx, dy).trim() };
  }
}

/**
 * A fresh page only when the one on screen has no empty band left. A measured `room` decides;
 * without one, ink that still sits above the bottom of the page means there is room.
 */
export function opensFreshPage(
  bottom: number,
  height: number,
  room: readonly (readonly [number, number])[] | undefined,
): boolean {
  if (room !== undefined) return !room.some(([from, to]) => to - from >= ROOM_BAND);
  return bottom + 200 > height;
}

/** The shape, moved so the top left of its box is (x, y). Null when that shape cannot be stored. */
export function moveShapeTo(shape: Shape, x: number, y: number): Shape | null {
  const box = shapeBox(shape);
  const parsed = ShapeSchema.safeParse(shifted(shape, x - box.x, y - box.y));
  return parsed.success ? parsed.data : null;
}

const MARK_PAD = 8;

/** A tinted rectangle the size of `shape`, plus a little padding. The model does not choose the size. */
export function highlightFor(
  shape: Shape,
  color: Shape['color'],
  id: string,
  pageHeight: number,
): DrawShape | null {
  const box = shapeBox(shape);
  const x = Math.max(0, Math.round(box.x - MARK_PAD));
  const y = Math.max(0, Math.round(box.y - MARK_PAD));
  const w = Math.min(PAGE_WIDTH - x, Math.round(box.w + MARK_PAD * 2));
  const h = Math.min(pageHeight - y, Math.round(box.h + MARK_PAD * 2));
  if (w < 4 || h < 4) return null;
  const parsed = DrawShapeSchema.safeParse({
    op: 'rect',
    id,
    x,
    y,
    w,
    h,
    color,
    width: 1,
    fill: color,
  });
  return parsed.success ? parsed.data : null;
}
