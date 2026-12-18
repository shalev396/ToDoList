/**
 * A stroke that ends in a hold becomes the shape it was aiming at: a straight line, a circle,
 * a rectangle, or a triangle. A stroke that keeps moving stays handwriting.
 */
import type { Shape } from '@api-types/whiteboards.ts';

export type Snapped =
  | { op: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { op: 'rect'; x: number; y: number; w: number; h: number }
  | { op: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { op: 'path'; d: string };

const HOLD_MS = 420;
const HOLD_DRIFT = 18;

interface Sample {
  x: number;
  y: number;
}

const samplesOf = (points: readonly number[]): Sample[] => {
  const samples: Sample[] = [];
  for (let i = 0; i + 1 < points.length; i += 3) {
    samples.push({ x: points[i] ?? 0, y: points[i + 1] ?? 0 });
  }
  return samples;
};

/** The pen stopped at the end of the stroke, which is how a straighten is asked for. */
export function heldStill(times: readonly number[], points: readonly number[]): boolean {
  if (times.length < 2 || points.length < 6) {
    return false;
  }
  const end = times.at(-1) ?? 0;
  const start = times[0] ?? end;
  if (end - start < 280) {
    return false;
  }
  let from = times.length - 1;
  while (from > 0 && end - (times[from] ?? end) < HOLD_MS) {
    from -= 1;
  }
  const [x, y] = [points.at(-3) ?? 0, points.at(-2) ?? 0];
  for (let index = from; index < times.length; index += 1) {
    const sample = index * 3;
    if (Math.hypot((points[sample] ?? 0) - x, (points[sample + 1] ?? 0) - y) > HOLD_DRIFT) {
      return false;
    }
  }
  return true;
}

const distanceToChord = (sample: Sample, a: Sample, b: Sample): number => {
  const [vx, vy] = [b.x - a.x, b.y - a.y];
  const length = vx * vx + vy * vy;
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((sample.x - a.x) * vx + (sample.y - a.y) * vy) / length));
  return Math.hypot(sample.x - a.x - t * vx, sample.y - a.y - t * vy);
};

function asLine(samples: readonly Sample[]): Snapped | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  const length = Math.hypot(last.x - first.x, last.y - first.y);
  if (length < 36) {
    return null;
  }
  const worst = samples.reduce(
    (far, sample) => Math.max(far, distanceToChord(sample, first, last)),
    0,
  );
  if (worst > Math.max(14, length * 0.08)) {
    return null;
  }
  return {
    op: 'line',
    x1: Math.round(first.x),
    y1: Math.round(first.y),
    x2: Math.round(last.x),
    y2: Math.round(last.y),
  };
}

function asEllipse(samples: readonly Sample[]): Snapped | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined || samples.length < 8) {
    return null;
  }
  const xs = samples.map(({ x }) => x);
  const ys = samples.map(({ y }) => y);
  const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
  const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];
  const [w, h] = [maxX - minX, maxY - minY];
  if (w < 36 || h < 36) {
    return null;
  }
  const closed = Math.hypot(last.x - first.x, last.y - first.y);
  if (closed > Math.max(w, h) * 0.28) {
    return null;
  }
  const [cx, cy, rx, ry] = [(minX + maxX) / 2, (minY + maxY) / 2, w / 2, h / 2];
  const ratios = samples.map(({ x, y }) => Math.hypot((x - cx) / rx, (y - cy) / ry));
  const mean = ratios.reduce((sum, value) => sum + value, 0) / ratios.length;
  const drift = ratios.reduce((sum, value) => sum + (value - mean) ** 2, 0) / ratios.length;
  if (Math.abs(mean - 1) > 0.18 || drift > 0.02) {
    return null;
  }
  return {
    op: 'ellipse',
    cx: Math.round(cx),
    cy: Math.round(cy),
    rx: Math.round(rx),
    ry: Math.round(ry),
  };
}

/** Corners where the direction changes sharply, in order around the stroke. */
function corners(samples: readonly Sample[]): Sample[] {
  const found: Sample[] = [];
  for (let index = 2; index < samples.length - 2; index += 1) {
    const before = samples[index - 2];
    const at = samples[index];
    const after = samples[index + 2];
    if (before === undefined || at === undefined || after === undefined) {
      continue;
    }
    const [ax, ay] = [at.x - before.x, at.y - before.y];
    const [bx, by] = [after.x - at.x, after.y - at.y];
    const [la, lb] = [Math.hypot(ax, ay), Math.hypot(bx, by)];
    if (la < 8 || lb < 8) {
      continue;
    }
    const turn = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
    const last = found.at(-1);
    if (turn > 0.7 && (last === undefined || Math.hypot(at.x - last.x, at.y - last.y) > 20)) {
      found.push(at);
    }
  }
  return found;
}

/** Corners only: a quick box is four points, while a slow one has a point every few pixels. */
function vertices(samples: readonly Sample[]): Sample[] {
  const kept: Sample[] = [];
  for (const sample of samples) {
    const last = kept.at(-1);
    if (last === undefined || Math.hypot(sample.x - last.x, sample.y - last.y) > 16) {
      kept.push(sample);
    }
  }
  const first = kept[0];
  const last = kept.at(-1);
  if (
    first !== undefined &&
    last !== undefined &&
    kept.length > 1 &&
    Math.hypot(last.x - first.x, last.y - first.y) <= 16
  ) {
    kept.pop();
  }
  return kept;
}

function asPolygon(samples: readonly Sample[]): Snapped | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  const xs = samples.map(({ x }) => x);
  const ys = samples.map(({ y }) => y);
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const [w, h] = [maxX - minX, maxY - minY];
  if (w < 36 || h < 36 || Math.hypot(last.x - first.x, last.y - first.y) > Math.max(w, h) * 0.35) {
    return null;
  }
  const drawn = vertices(samples);
  const turns = drawn.length === 3 || drawn.length === 4 ? drawn : corners(samples);
  if (turns.length === 3) {
    const [a, b, c] = turns;
    if (a === undefined || b === undefined || c === undefined) {
      return null;
    }
    const round = (value: number) => Math.round(value);
    return {
      op: 'path',
      d: `M ${String(round(a.x))} ${String(round(a.y))} L ${String(round(b.x))} ${String(round(b.y))} L ${String(round(c.x))} ${String(round(c.y))} Z`,
    };
  }
  if (turns.length !== 4) {
    return null;
  }
  // A rectangle's sides stay close to the box. A lumpy loop does not.
  const slack = Math.max(w, h) * 0.12;
  const onBox = samples.every(
    ({ x, y }) => x - minX <= slack || maxX - x <= slack || y - minY <= slack || maxY - y <= slack,
  );
  if (!onBox) {
    return null;
  }
  return {
    op: 'rect',
    x: Math.round(minX),
    y: Math.round(minY),
    w: Math.round(w),
    h: Math.round(h),
  };
}

/** The shape a held stroke was drawing, or null when it is still just a stroke. */
export function snapStroke(points: readonly number[]): Snapped | null {
  const samples = samplesOf(points);
  if (samples.length < 4) {
    return null;
  }
  return asLine(samples) ?? asEllipse(samples) ?? asPolygon(samples);
}

/** Marker ink for a snapped shape, so a hold stays a marker instead of becoming a hard pen line. */
export function markerPoints(snapped: Snapped): number[] {
  const pressure = 0.5;
  const push = (into: number[], x: number, y: number): void => {
    into.push(Math.round(x), Math.round(y), pressure);
  };
  if (snapped.op === 'line') {
    return [snapped.x1, snapped.y1, pressure, snapped.x2, snapped.y2, pressure];
  }
  if (snapped.op === 'rect') {
    const { x, y, w, h } = snapped;
    return [
      x,
      y,
      pressure,
      x + w,
      y,
      pressure,
      x + w,
      y + h,
      pressure,
      x,
      y + h,
      pressure,
      x,
      y,
      pressure,
    ];
  }
  if (snapped.op === 'ellipse') {
    const points: number[] = [];
    for (let step = 0; step <= 24; step += 1) {
      const angle = (Math.PI * 2 * step) / 24;
      push(
        points,
        snapped.cx + snapped.rx * Math.cos(angle),
        snapped.cy + snapped.ry * Math.sin(angle),
      );
    }
    return points;
  }
  const numbers = snapped.d.match(/[-+]?(?:\d+\.?\d*|\.\d+)/g)?.map(Number) ?? [];
  const points: number[] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    push(points, numbers[i] ?? 0, numbers[i + 1] ?? 0);
  }
  const [x, y] = [points[0], points[1]];
  if (x !== undefined && y !== undefined) {
    points.push(x, y, pressure);
  }
  return points;
}

/** A pen stroke that was held, as the shape it matches. The id and ink are filled in by the page. */
export function snappedShape(
  snapped: Snapped,
  ink: { id: string; color: Shape['color']; width: number },
): Shape {
  if (snapped.op === 'line') {
    return { ...ink, ...snapped, op: 'line' };
  }
  if (snapped.op === 'rect') {
    return { ...ink, ...snapped, op: 'rect' };
  }
  if (snapped.op === 'ellipse') {
    return { ...ink, ...snapped, op: 'ellipse' };
  }
  return { ...ink, op: 'path', d: snapped.d };
}
