/** What a page holds, as whoever draws next needs it: each thing and its place, and free space. */
import type { WhiteboardObjectData } from '../../models/definitions/Whiteboard.js';
import { shapeBox, type Box, type ShapeAuthor } from '../../types/whiteboards.js';

export interface Placed {
  /** Null for handwriting: many strokes, told as one region. */
  id: string | null;
  op: string;
  author: ShapeAuthor;
  box: Box;
  text?: string;
}

/** Strokes closer than this are the same piece of handwriting. */
const NEAR = 60;

const touches = (a: Box, b: Box): boolean =>
  a.x - NEAR <= b.x + b.w &&
  b.x - NEAR <= a.x + a.w &&
  a.y - NEAR <= b.y + b.h &&
  b.y - NEAR <= a.y + a.h;

function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

export function placedOn(objects: readonly WhiteboardObjectData[], pageId: string): Placed[] {
  const placed: Placed[] = [];
  let writing: Box[] = [];
  for (const { id, pageId: on, author, shape } of objects) {
    if (on !== pageId || shape === null) continue;
    const box = shapeBox(shape);
    if (shape.op === 'stroke') {
      const near = writing.filter((other) => touches(other, box));
      writing = [...writing.filter((other) => !near.includes(other)), near.reduce(union, box)];
      continue;
    }
    const text = shape.op === 'write' ? shape.text : shape.op === 'math' ? shape.tex : undefined;
    placed.push({ id, op: shape.op, author, box, ...(text === undefined ? {} : { text }) });
  }
  return [
    ...placed,
    ...writing.map((box): Placed => ({ id: null, op: 'handwriting', author: 'user', box })),
  ];
}

/** The first y below everything on the page. */
export function freeFrom(placed: readonly Placed[]): number {
  return placed.reduce((y, { box }) => Math.max(y, box.y + box.h), 0) + 40;
}

/** Shorter than this is no room for a line of work. */
const ROOM_MIN = 80;

/**
 * The empty bands to write in, [from y, to y]: as the browser saw the page (print and handwriting
 * too), less the box of everything already on it (a picture can miss the ink); else all that is
 * below everything.
 */
export function roomOn(
  placed: readonly Placed[],
  height: number,
  seen: readonly (readonly [number, number])[] | undefined,
): [number, number][] {
  if (seen === undefined) {
    const from = freeFrom(placed);
    return height - from >= ROOM_MIN ? [[from, height - 40]] : [];
  }
  // Every shape, not only a formula: a picture that missed the ink would call the page empty.
  const taken = placed.map(({ box }) => box);
  return seen
    .flatMap(([from, to]) => {
      let bands: [number, number][] = [[from, Math.min(to, height)]];
      for (const { y, h } of taken) {
        bands = bands.flatMap(([a, b]): [number, number][] =>
          y + h < a || y > b
            ? [[a, b]]
            : [
                [a, y - 16],
                [y + h + 16, b],
              ],
        );
      }
      return bands;
    })
    .filter(([from, to]) => to - from >= ROOM_MIN);
}
