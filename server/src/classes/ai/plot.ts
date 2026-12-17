/**
 * Figures the tutor names and the server draws. A model that invents coordinates puts the point
 * off the crossing (whiteboard-ai-tutor's own finding), so a curve, a surface or a box is computed
 * here and lowered to the ordinary path, line and write shapes.
 */
import type { DrawShape } from '../../types/whiteboards.js';

type Bin = '+' | '-' | '*' | '/' | '^';
type Expr =
  | { k: 'n'; n: number }
  | { k: 'v'; name: 'x' | 'y' }
  | { k: 'neg'; a: Expr }
  | { k: 'call'; name: string; a: Expr }
  | { k: 'bin'; op: Bin; l: Expr; r: Expr };

const CALLS = new Set(['sqrt', 'sin', 'cos', 'tan', 'abs']);

class Reader {
  #text: string;
  #at = 0;

  constructor(text: string) {
    this.#text = text.replace(/\s+/g, '');
  }

  get done(): boolean {
    return this.#at >= this.#text.length;
  }

  peek(): string {
    return this.#text[this.#at] ?? '';
  }

  take(expected?: string): string {
    const char = this.peek();
    if (expected !== undefined && char !== expected) throw new Error('plot');
    this.#at += 1;
    return char;
  }
}

function primary(reader: Reader): Expr {
  if (reader.peek() === '(') {
    reader.take('(');
    const inner = expression(reader);
    reader.take(')');
    return inner;
  }
  if (/[a-z]/i.test(reader.peek())) {
    let name = '';
    while (/[a-z]/i.test(reader.peek())) name += reader.take();
    if (name === 'x' || name === 'y') return { k: 'v', name };
    if (!CALLS.has(name)) throw new Error('plot');
    reader.take('(');
    const arg = expression(reader);
    reader.take(')');
    return { k: 'call', name, a: arg };
  }
  let number = '';
  if (reader.peek() === '.') number = '0';
  while (/[0-9.]/.test(reader.peek())) number += reader.take();
  if (number === '' || Number.isNaN(Number(number))) throw new Error('plot');
  return { k: 'n', n: Number(number) };
}

function unary(reader: Reader): Expr {
  if (reader.peek() === '-') {
    reader.take();
    return { k: 'neg', a: unary(reader) };
  }
  return primary(reader);
}

function power(reader: Reader): Expr {
  let left = unary(reader);
  if (reader.peek() === '^') {
    reader.take();
    left = { k: 'bin', op: '^', l: left, r: unary(reader) };
  }
  return left;
}

function term(reader: Reader): Expr {
  let left = power(reader);
  while (reader.peek() === '*' || reader.peek() === '/') {
    const op = reader.take() as '*' | '/';
    left = { k: 'bin', op, l: left, r: power(reader) };
  }
  return left;
}

function expression(reader: Reader): Expr {
  let left = term(reader);
  while (reader.peek() === '+' || reader.peek() === '-') {
    const op = reader.take() as '+' | '-';
    left = { k: 'bin', op, l: left, r: term(reader) };
  }
  return left;
}

/** A formula of x and y, or null when it is not one we can draw. */
export function parseExpr(text: string): Expr | null {
  try {
    const reader = new Reader(text);
    if (reader.peek() === '') return null;
    const expr = expression(reader);
    return reader.peek() === '' ? expr : null;
  } catch {
    return null;
  }
}

function valueAt(expr: Expr, x: number, y: number): number {
  switch (expr.k) {
    case 'n':
      return expr.n;
    case 'v':
      return expr.name === 'x' ? x : y;
    case 'neg':
      return -valueAt(expr.a, x, y);
    case 'call': {
      const arg = valueAt(expr.a, x, y);
      if (expr.name === 'sqrt') return Math.sqrt(arg);
      if (expr.name === 'sin') return Math.sin(arg);
      if (expr.name === 'cos') return Math.cos(arg);
      if (expr.name === 'tan') return Math.tan(arg);
      return Math.abs(arg);
    }
    case 'bin': {
      const left = valueAt(expr.l, x, y);
      const right = valueAt(expr.r, x, y);
      if (expr.op === '+') return left + right;
      if (expr.op === '-') return left - right;
      if (expr.op === '*') return left * right;
      if (expr.op === '/') return left / right;
      return left ** right;
    }
  }
}

const finite = (n: number): boolean => Number.isFinite(n) && Math.abs(n) < 1e6;

interface PlotRequest {
  id: string;
  kind: 'curve' | 'surface' | 'box' | 'plane';
  expr?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: DrawShape extends { color: infer C } ? C : 'ink';
}

const round = (n: number): number => Math.round(n);

function pathOf(id: string, d: string, color: PlotRequest['color'], width = 4): DrawShape {
  return { op: 'path', id, d, color, width };
}

function lineOf(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: PlotRequest['color'],
  arrow = false,
): DrawShape {
  return { op: 'line', id, x1, y1, x2, y2, color, width: 4, ...(arrow ? { arrow: true } : {}) };
}

function label(
  id: string,
  x: number,
  y: number,
  text: string,
  color: PlotRequest['color'],
): DrawShape {
  return { op: 'write', id, x, y, text, size: 28, color };
}

/** y = f(x), with axes, inside the box. */
function curve(plot: PlotRequest, expr: Expr): DrawShape[] {
  const samples = 64;
  const xs = Array.from({ length: samples }, (_, i) => -5 + (10 * i) / (samples - 1));
  const ys = xs.map((x) => valueAt(expr, x, 0));
  const finiteYs = ys.filter(finite);
  if (finiteYs.length < 2) return [];
  const low = Math.min(...finiteYs);
  const high = Math.max(...finiteYs, low + 1);
  const left = plot.x + 48;
  const top = plot.y + 28;
  const width = Math.max(80, plot.w - 64);
  const height = Math.max(80, plot.h - 56);
  const px = (x: number): number => left + ((x + 5) / 10) * width;
  const py = (y: number): number => top + height - ((y - low) / (high - low)) * height;
  const parts: string[] = [];
  let drawing = false;
  for (const [index, x] of xs.entries()) {
    const y = ys[index] ?? Number.NaN;
    if (!finite(y)) {
      drawing = false;
      continue;
    }
    parts.push(`${drawing ? 'L' : 'M'} ${String(round(px(x)))} ${String(round(py(y)))}`);
    drawing = true;
  }
  const midY = py(0);
  const originY = finite(0) && midY >= top && midY <= top + height ? midY : top + height;
  const id = plot.id.slice(0, 40);
  return [
    lineOf(`${id}-ax`, left, originY, left + width, originY, 'gray', true),
    lineOf(`${id}-ay`, px(0), top + height, px(0), top, 'gray', true),
    pathOf(`${id}-c`, parts.join(' '), plot.color, 5),
    label(`${id}-lx`, left + width - 20, originY + 8, 'x', 'gray'),
    label(`${id}-ly`, px(0) + 8, top, 'y', 'gray'),
  ];
}

/** Isometric: screen x goes with x − y, screen y with x + y and up with z. */
function project(
  plot: PlotRequest,
  x: number,
  y: number,
  z: number,
  span: number,
): [number, number] {
  const scale = Math.min(plot.w, plot.h) / (span * 3.2);
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h * 0.62;
  return [round(cx + (x - y) * scale), round(cy + (x + y) * scale * 0.5 - z * scale)];
}

function surface(plot: PlotRequest, expr: Expr): DrawShape[] {
  const n = 10;
  const span = 4;
  const at = (i: number, j: number): [number, number] | null => {
    const x = -span / 2 + (span * i) / (n - 1);
    const y = -span / 2 + (span * j) / (n - 1);
    const z = valueAt(expr, x, y);
    return finite(z) ? project(plot, x, y, z, span) : null;
  };
  const shapes: DrawShape[] = [];
  const id = plot.id.slice(0, 40);
  for (let i = 0; i < n; i += 1) {
    const row: string[] = [];
    const col: string[] = [];
    let rowOn = false;
    let colOn = false;
    for (let j = 0; j < n; j += 1) {
      const across = at(i, j);
      const down = at(j, i);
      if (across === null) rowOn = false;
      else {
        row.push(`${rowOn ? 'L' : 'M'} ${String(across[0])} ${String(across[1])}`);
        rowOn = true;
      }
      if (down === null) colOn = false;
      else {
        col.push(`${colOn ? 'L' : 'M'} ${String(down[0])} ${String(down[1])}`);
        colOn = true;
      }
    }
    if (row.length > 1) shapes.push(pathOf(`${id}-r${String(i)}`, row.join(' '), plot.color, 3));
    if (col.length > 1) shapes.push(pathOf(`${id}-c${String(i)}`, col.join(' '), 'gray', 2));
  }
  return shapes;
}

function box(plot: PlotRequest): DrawShape[] {
  const span = 2;
  const corners: [number, number, number][] = [
    [0, 0, 0],
    [span, 0, 0],
    [span, span, 0],
    [0, span, 0],
    [0, 0, span],
    [span, 0, span],
    [span, span, span],
    [0, span, span],
  ];
  const points = corners.map(([x, y, z]) => project(plot, x - 1, y - 1, z, span));
  const edges: [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];
  const id = plot.id.slice(0, 40);
  return edges.map(([a, b], index) => {
    const from = points[a] ?? [0, 0];
    const to = points[b] ?? [0, 0];
    return lineOf(`${id}-e${String(index)}`, from[0], from[1], to[0], to[1], plot.color);
  });
}

export interface PlotInput {
  id: string;
  kind?: string | undefined;
  expr?: string | undefined;
  x?: number | undefined;
  y?: number | undefined;
  w?: number | undefined;
  h?: number | undefined;
  color?: string | undefined;
}

const COLOURS = ['ink', 'blue', 'red', 'green', 'gray'] as const;

/** The shapes a plot becomes. Empty when the formula cannot be drawn. */
export function lowerPlot(input: PlotInput): DrawShape[] {
  const plot: PlotRequest = {
    id: input.id,
    kind:
      input.kind === 'surface' || input.kind === 'box' || input.kind === 'plane'
        ? input.kind
        : 'curve',
    x: input.x ?? 80,
    y: input.y ?? 80,
    w: Math.max(200, input.w ?? 520),
    h: Math.max(200, input.h ?? 420),
    color: COLOURS.find((colour) => colour === input.color) ?? 'blue',
  };
  if (plot.kind === 'box') return box(plot);
  const expr = parseExpr(input.expr ?? (plot.kind === 'curve' ? 'x' : 'x+y'));
  if (expr === null) return [];
  if (plot.kind === 'curve') return curve(plot, expr);
  return surface(plot, expr);
}
