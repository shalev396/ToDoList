/** Where shapes are, and the same shape somewhere else. Page units throughout (1600 wide). */
import { shapeBox, type Box, type Shape } from '@api-types/whiteboards.ts';

export interface Point {
  x: number;
  y: number;
}

const round = (value: number): number => Math.round(value * 10) / 10;

/** How many numbers each absolute path command takes. */
const ARGUMENTS: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, A: 7 };

/** Absolute path data, moved: only coordinates change (an arc's radii, angle and flags don't). */
export function movedPath(d: string, dx: number, dy: number): string {
  return d.replace(/([MLHVCQAZ])([^MLHVCQAZ]*)/g, (_, command: string, rest: string) => {
    const size = ARGUMENTS[command];
    if (size === undefined) {
      return command;
    }
    const numbers = (rest.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    const moved = numbers.map((value, index) => {
      const place = index % size;
      if (command === 'H') {
        return value + dx;
      }
      if (command === 'V') {
        return value + dy;
      }
      if (command === 'A') {
        return place === 5 ? value + dx : place === 6 ? value + dy : value;
      }
      return value + (place % 2 === 0 ? dx : dy);
    });
    return `${command} ${moved.map(round).join(' ')} `;
  });
}

export function movedShape(shape: Shape, dx: number, dy: number): Shape {
  switch (shape.op) {
    case 'stroke':
      return {
        ...shape,
        points: shape.points.map((value, i) =>
          i % 3 === 0 ? round(value + dx) : i % 3 === 1 ? round(value + dy) : value,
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

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const [vx, vy] = [b.x - a.x, b.y - a.y];
  const length = vx * vx + vy * vy;
  const t =
    length === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * vx + (p.y - a.y) * vy) / length));
  return Math.hypot(p.x - a.x - t * vx, p.y - a.y - t * vy);
}

const within = (box: Box, p: Point, by: number): boolean =>
  p.x >= box.x - by && p.x <= box.x + box.w + by && p.y >= box.y - by && p.y <= box.y + box.h + by;

/** Whether an eraser of `radius` at `p` touches the shape. */
export function touches(shape: Shape, p: Point, radius: number): boolean {
  if (shape.op === 'line') {
    const [a, b] = [
      { x: shape.x1, y: shape.y1 },
      { x: shape.x2, y: shape.y2 },
    ];
    return distanceToSegment(p, a, b) <= radius + shape.width / 2;
  }
  if (!within(shapeBox(shape), p, radius)) {
    return false;
  }
  if (shape.op !== 'stroke') {
    return true;
  }
  const { points } = shape;
  const reach = radius + shape.width / 2;
  const at = (i: number): Point => ({ x: points[i] ?? 0, y: points[i + 1] ?? 0 });
  if (points.length === 3) {
    return Math.hypot(p.x - at(0).x, p.y - at(0).y) <= reach;
  }
  for (let i = 0; i + 5 < points.length; i += 3) {
    if (distanceToSegment(p, at(i), at(i + 3)) <= reach) {
      return true;
    }
  }
  return false;
}

/** Whether the middle of the shape is inside the loop. */
export function insideLoop(shape: Shape, loop: readonly Point[]): boolean {
  const box = shapeBox(shape);
  const [x, y] = [box.x + box.w / 2, box.y + box.h / 2];
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i, i += 1) {
    const [a, b] = [loop[i], loop[j]];
    if (a === undefined || b === undefined) {
      continue;
    }
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** The one box around several shapes; null for none. */
export function boxAround(shapes: readonly Shape[]): Box | null {
  if (shapes.length === 0) {
    return null;
  }
  const boxes = shapes.map(shapeBox);
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((box) => box.x + box.w)) - x,
    h: Math.max(...boxes.map((box) => box.y + box.h)) - y,
  };
}
