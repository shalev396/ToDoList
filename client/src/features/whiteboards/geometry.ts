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

const cubic = (a: Point, b: Point, c: Point, d: Point): Point[] =>
  Array.from({ length: 8 }, (_, step) => {
    const t = (step + 1) / 8;
    const u = 1 - t;
    return {
      x: u ** 3 * a.x + 3 * u ** 2 * t * b.x + 3 * u * t ** 2 * c.x + t ** 3 * d.x,
      y: u ** 3 * a.y + 3 * u ** 2 * t * b.y + 3 * u * t ** 2 * c.y + t ** 3 * d.y,
    };
  });

const quad = (a: Point, b: Point, c: Point): Point[] =>
  Array.from({ length: 6 }, (_, step) => {
    const t = (step + 1) / 6;
    const u = 1 - t;
    return {
      x: u ** 2 * a.x + 2 * u * t * b.x + t ** 2 * c.x,
      y: u ** 2 * a.y + 2 * u * t * b.y + t ** 2 * c.y,
    };
  });

/** The eraser meets the drawn curve, not the box around a control point that swings away from it. */
function pathHits(d: string, p: Point, reach: number): boolean {
  let [x, y] = [0, 0];
  let start = { x: 0, y: 0 };
  const near = (a: Point, b: Point): boolean => distanceToSegment(p, a, b) <= reach;
  for (const match of d.matchAll(/([MLHVCQAZ])([^MLHVCQAZ]*)/g)) {
    const command = match[1] ?? '';
    if (command === 'Z') {
      if (near({ x, y }, start)) {
        return true;
      }
      x = start.x;
      y = start.y;
      continue;
    }
    const size = ARGUMENTS[command];
    if (size === undefined) {
      continue;
    }
    const numbers =
      (match[2] ?? '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? [];
    for (let i = 0; i + size <= numbers.length; i += size) {
      const values = numbers.slice(i, i + size);
      const here = { x, y };
      if (command === 'M') {
        x = values[0] ?? x;
        y = values[1] ?? y;
        start = { x, y };
      } else if (command === 'Z') {
        if (near(here, start)) {
          return true;
        }
        x = start.x;
        y = start.y;
      } else if (command === 'H' || command === 'V' || command === 'L') {
        const next = {
          x: command === 'V' ? x : (values[0] ?? x),
          y: command === 'H' ? y : command === 'V' ? (values[0] ?? y) : (values[1] ?? y),
        };
        if (near(here, next)) {
          return true;
        }
        x = next.x;
        y = next.y;
      } else if (command === 'A') {
        const next = { x: values[5] ?? x, y: values[6] ?? y };
        if (near(here, next)) {
          return true;
        }
        x = next.x;
        y = next.y;
      } else if (command === 'C' || command === 'Q') {
        const samples =
          command === 'C'
            ? cubic(
                here,
                { x: values[0] ?? x, y: values[1] ?? y },
                { x: values[2] ?? x, y: values[3] ?? y },
                { x: values[4] ?? x, y: values[5] ?? y },
              )
            : quad(
                here,
                { x: values[0] ?? x, y: values[1] ?? y },
                { x: values[2] ?? x, y: values[3] ?? y },
              );
        let previous = here;
        for (const sample of samples) {
          if (near(previous, sample)) {
            return true;
          }
          previous = sample;
        }
        const last = samples.at(-1);
        if (last !== undefined) {
          x = last.x;
          y = last.y;
        }
      }
    }
  }
  return false;
}

function strokeHits(shape: Extract<Shape, { op: 'stroke' }>, p: Point, radius: number): boolean {
  // The pen's outline is wider than its centre line, so the ink the student sees is what counts.
  const reach = radius + (shape.tool === 'highlighter' ? shape.width / 2 : shape.width * 0.9);
  if (!within(shapeBox(shape), p, reach)) {
    return false;
  }
  const { points } = shape;
  const at = (i: number): Point => ({ x: points[i] ?? 0, y: points[i + 1] ?? 0 });
  if (points.length <= 3) {
    return Math.hypot(p.x - at(0).x, p.y - at(0).y) <= reach;
  }
  for (let i = 0; i + 5 < points.length; i += 3) {
    if (distanceToSegment(p, at(i), at(i + 3)) <= reach) {
      return true;
    }
  }
  return false;
}

/** Whether an eraser of `radius` at `p` touches the ink, not the empty box around it. */
export function touches(shape: Shape, p: Point, radius: number): boolean {
  if (shape.op === 'line') {
    return (
      distanceToSegment(p, { x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }) <=
      radius + shape.width / 2
    );
  }
  if (shape.op === 'path') {
    return pathHits(shape.d, p, radius + shape.width / 2);
  }
  if (shape.op === 'stroke') {
    return strokeHits(shape, p, radius);
  }
  if (shape.op === 'rect') {
    const box = { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    if (shape.fill !== undefined) {
      return within(box, p, radius);
    }
    const corners = [
      { x: shape.x, y: shape.y },
      { x: shape.x + shape.w, y: shape.y },
      { x: shape.x + shape.w, y: shape.y + shape.h },
      { x: shape.x, y: shape.y + shape.h },
    ];
    return corners.some(
      (corner, index) =>
        distanceToSegment(p, corner, corners[(index + 1) % 4] ?? corner) <=
        radius + shape.width / 2,
    );
  }
  if (shape.op === 'ellipse') {
    const angle = ((shape.rotate ?? 0) * Math.PI) / 180;
    const dx = p.x - shape.cx;
    const dy = p.y - shape.cy;
    const lx = dx * Math.cos(angle) + dy * Math.sin(angle);
    const ly = -dx * Math.sin(angle) + dy * Math.cos(angle);
    const rx = Math.max(shape.rx, 1);
    const ry = Math.max(shape.ry, 1);
    const fromCentre = Math.hypot(lx / rx, ly / ry);
    const slack = (radius + shape.width / 2) / Math.min(rx, ry);
    return shape.fill !== undefined ? fromCentre <= 1 + slack : Math.abs(fromCentre - 1) <= slack;
  }
  return within(shapeBox(shape), p, radius);
}

/**
 * A partial erase: the runs of a stroke the eraser did not cover. Empty when the stroke is gone.
 * Each run is x, y, pressure, ready to store as its own stroke.
 */
export function splitStroke(
  shape: Extract<Shape, { op: 'stroke' }>,
  p: Point,
  radius: number,
): number[][] {
  const reach = radius + (shape.tool === 'highlighter' ? shape.width / 2 : shape.width * 0.9);
  const runs: number[][] = [];
  let run: number[] = [];
  const keep = (index: number): void => {
    run.push(shape.points[index] ?? 0, shape.points[index + 1] ?? 0, shape.points[index + 2] ?? 0);
  };
  for (let i = 0; i + 2 < shape.points.length; i += 3) {
    const at = { x: shape.points[i] ?? 0, y: shape.points[i + 1] ?? 0 };
    if (Math.hypot(p.x - at.x, p.y - at.y) <= reach) {
      if (run.length >= 6) {
        runs.push(run);
      }
      run = [];
    } else {
      keep(i);
    }
  }
  if (run.length >= 6) {
    runs.push(run);
  }
  return runs;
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
