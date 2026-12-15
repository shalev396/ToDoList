import { getStroke } from 'perfect-freehand';
import type { Shape } from '@api-types/whiteboards';

type Stroke = Extract<Shape, { op: 'stroke' }>;

/** What a mouse or a finger reports: no pressure at all. */
export const NO_PRESSURE = 0.5;

/** The outline of a stroke, as path data to fill. */
export function strokePath(stroke: Pick<Stroke, 'tool' | 'width' | 'points'>, done = true): string {
  const { tool, width, points } = stroke;
  const input: [number, number, number][] = [];
  let pressed = false;
  for (let i = 0; i + 2 < points.length; i += 3) {
    const pressure = points[i + 2] ?? NO_PRESSURE;
    pressed ||= pressure !== NO_PRESSURE;
    input.push([points[i] ?? 0, points[i + 1] ?? 0, pressure]);
  }
  const pen = tool === 'pen';
  const outline = getStroke(input, {
    size: pen ? width * 1.6 : width,
    thinning: pen ? 0.55 : 0,
    smoothing: 0.5,
    streamline: 0.35,
    simulatePressure: pen && !pressed,
    last: done,
  });
  const [first] = outline;
  if (first === undefined) {
    return '';
  }
  const at = (value: number): string => value.toFixed(1);
  let d = `M${at(first[0])} ${at(first[1])}Q`;
  outline.forEach(([x, y], i) => {
    const [nx, ny] = outline[(i + 1) % outline.length] ?? first;
    d += `${at(x)} ${at(y)} ${at((x + nx) / 2)} ${at((y + ny) / 2)} `;
  });
  return `${d}Z`;
}
