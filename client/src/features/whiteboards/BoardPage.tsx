import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { BoardStore, Placed } from '@/features/whiteboards/boardStore';
import { INK, paperStyle } from '@/features/whiteboards/colours';
import {
  boxAround,
  insideLoop,
  movedShape,
  splitStroke,
  touches,
  type Point,
} from '@/features/whiteboards/geometry';
import {
  heldStill,
  markerPoints,
  snappedShape,
  snapStroke,
} from '@/features/whiteboards/recognize';
import { ArrowHeads, FormulaView, ShapeView, WritingView } from '@/features/whiteboards/ShapeView';
import { cn } from '@/lib/utils';
import { NO_PRESSURE, strokePath } from '@/features/whiteboards/strokePath';
import {
  eraserRadius,
  newShapeId,
  TEXT_SIZES,
  widthOf,
  type ToolState,
} from '@/features/whiteboards/tools';
import {
  PAGE_WIDTH,
  STROKE_VALUES_MAX,
  type Box,
  type Paper,
  type Shape,
  type WhiteboardPageView,
} from '@api-types/whiteboards';

/** Who is touching the board, shared by its pages and the view that scrolls them. */
export interface PointerWatch {
  /** Fingers on the glass. */
  touches: Map<number, Point>;
  penDown: boolean;
  penAt: number;
  /** Drops what a finger has begun to draw: a second finger makes it a pinch. */
  cancelDrawing: (() => void) | null;
}

/** An area marked for the AI. `saved`: the AI now draws in it, and only there. */
export interface Marked {
  box: Box;
  saved: boolean;
}

interface PageProps {
  paper: Paper;
  marked: Marked | null;
  onMark: (pageId: string, box: Box) => void;
  /** What can be done with the marked area. */
  markMenu: ReactNode;
  store: BoardStore;
  page: WhiteboardPageView;
  number: number;
  tool: ToolState;
  watch: RefObject<PointerWatch>;
  /** What drops the drawing just begun; null once it ended. */
  onDrawing: (cancel: (() => void) | null) => void;
  selected: readonly string[];
  onSelect: (pageId: string, ids: readonly string[]) => void;
  onUse: (pageId: string) => void;
  onPictureError: () => void;
  /** The pen is near the bottom of this page: the notebook should grow. */
  onNearEnd?: (() => void) | undefined;
  /** The pages this one sits between, so a selection can cross the join. */
  beside: {
    prev: { id: string; height: number } | null;
    next: { id: string; height: number } | null;
  };
}

/** The shapes of a page: lines and text as SVG, formulas as HTML on top. */
export const PageShapes = memo(function PageShapes({
  objects,
  height,
  hidden,
  moving,
}: {
  objects: readonly Placed[];
  height: number;
  hidden?: ReadonlySet<string> | undefined;
  moving?: { ids: ReadonlySet<string>; dx: number; dy: number } | undefined;
}) {
  const arrows = `arrow${useId().replace(/[^A-Za-z0-9]/g, '')}`;
  const shown = objects
    .filter(({ id }) => hidden?.has(id) !== true)
    .map(({ id, author, shape }) => ({
      author,
      shape: moving?.ids.has(id) === true ? movedShape(shape, moving.dx, moving.dy) : shape,
    }));
  return (
    <>
      <svg
        data-board-shapes=""
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${String(PAGE_WIDTH)} ${String(height)}`}
        width={PAGE_WIDTH}
        height={height}
        className="pointer-events-none absolute inset-0"
        aria-hidden="true"
      >
        <ArrowHeads prefix={arrows} />
        {shown.map(({ shape }) =>
          shape.op === 'math' || shape.op === 'write' ? null : (
            <ShapeView key={shape.id} shape={shape} arrows={arrows} />
          ),
        )}
      </svg>
      {shown.map(({ author, shape }) =>
        shape.op === 'math' ? (
          <FormulaView key={shape.id} shape={shape} />
        ) : shape.op === 'write' ? (
          <WritingView key={shape.id} shape={shape} hand={author === 'ai'} />
        ) : null,
      )}
    </>
  );
});

interface TextDraft {
  id: string;
  x: number;
  y: number;
  text: string;
  size: number;
  colour: ToolState['colour'];
}

/** Text being typed on the page, in its place and size; kept when the box loses focus. */
function TextBox({ draft, onDone }: { draft: TextDraft; onDone: (text: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState(draft.text);
  const lines = text.split('\n');
  return (
    <textarea
      autoFocus
      dir="auto"
      aria-label={t('whiteboards.tools.text')}
      value={text}
      maxLength={2000}
      rows={lines.length}
      className="absolute z-10 resize-none overflow-hidden rounded-sm border-2 border-dashed border-blue-600 bg-(--board-paper) p-0 leading-[1.3] outline-none"
      style={{
        left: draft.x - 2,
        top: draft.y - 2,
        fontSize: draft.size,
        color: INK[draft.colour],
        width: Math.max(260, Math.max(...lines.map((line) => line.length)) * draft.size * 0.6 + 40),
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onChange={(event) => {
        setText(event.target.value);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        onDone(text.trim());
      }}
    />
  );
}

/** What the pointer is doing between down and up. Kept out of React: it changes every frame. */
type Doing =
  | { kind: 'stroke'; points: number[]; times: number[] }
  | { kind: 'shape'; from: Point; to: Point }
  | { kind: 'erase'; ids: Set<string>; points: Point[]; moved: boolean }
  | { kind: 'loop'; points: Point[] }
  | { kind: 'move'; from: Point; dx: number; dy: number };

const MARKING = {
  fill: 'rgb(37 99 235 / 0.06)',
  'fill-opacity': '1',
  stroke: '#2563eb',
  'stroke-width': '3',
  'stroke-dasharray': '10 8',
};

const loopPath = (points: readonly Point[]): string =>
  points.map(({ x, y }, i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

const markedBox = (from: Point, to: Point): Box => ({
  x: Math.round(Math.max(0, Math.min(from.x, to.x))),
  y: Math.round(Math.max(0, Math.min(from.y, to.y))),
  w: Math.round(Math.abs(to.x - from.x)),
  h: Math.round(Math.abs(to.y - from.y)),
});

function drawnShape(tool: ToolState, from: Point, to: Point): Shape | null {
  if (Math.hypot(to.x - from.x, to.y - from.y) < 8) {
    return null;
  }
  const base = { id: newShapeId(), color: tool.colour, width: widthOf(tool) };
  const r = Math.round;
  if (tool.tool === 'rect') {
    return {
      ...base,
      op: 'rect',
      x: r(Math.min(from.x, to.x)),
      y: r(Math.min(from.y, to.y)),
      w: r(Math.abs(to.x - from.x)),
      h: r(Math.abs(to.y - from.y)),
    };
  }
  if (tool.tool === 'ellipse') {
    return {
      ...base,
      op: 'ellipse',
      cx: r((from.x + to.x) / 2),
      cy: r((from.y + to.y) / 2),
      rx: r(Math.abs(to.x - from.x) / 2),
      ry: r(Math.abs(to.y - from.y) / 2),
    };
  }
  return {
    ...base,
    op: 'line',
    x1: r(from.x),
    y1: r(from.y),
    x2: r(to.x),
    y2: r(to.y),
    ...(tool.tool === 'arrow' ? { arrow: true } : {}),
  };
}

export const BoardPage = memo(function BoardPage({
  store,
  page,
  paper,
  marked,
  onMark,
  markMenu,
  number,
  tool,
  watch,
  onDrawing,
  selected,
  onSelect,
  onUse,
  onPictureError,
  onNearEnd,
  beside,
}: PageProps) {
  const { t } = useTranslation();
  const objects = useSyncExternalStore(store.subscribe, () => store.on(page.id));
  const surface = useRef<HTMLDivElement>(null);
  const livePath = useRef<SVGPathElement>(null);
  const doing = useRef<Doing | null>(null);
  const pointer = useRef<number | null>(null);
  /** One new page per stroke that reaches the bottom of the last page. */
  const extended = useRef(false);
  const frame = useRef(0);
  const [erasing, setErasing] = useState<ReadonlySet<string>>();
  const [preview, setPreview] = useState<Shape | null>(null);
  const [moving, setMoving] = useState<{ dx: number; dy: number } | null>(null);
  const [draft, setDraft] = useState<TextDraft | null>(null);

  const chosen = useMemo(() => new Set(selected), [selected]);
  const selectionBox = useMemo(
    () => boxAround(objects.filter(({ id }) => chosen.has(id)).map(({ shape }) => shape)),
    [objects, chosen],
  );

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
    },
    [],
  );

  const at = (event: { clientX: number; clientY: number }): Point => {
    const rect = surface.current?.getBoundingClientRect();
    if (rect === undefined) {
      return { x: 0, y: 0 };
    }
    const scale = rect.width / PAGE_WIDTH;
    return {
      x: Math.round(((event.clientX - rect.left) / scale) * 10) / 10,
      y: Math.round(((event.clientY - rect.top) / scale) * 10) / 10,
    };
  };

  const showLive = (d: string, look: Record<string, string>) => {
    const path = livePath.current;
    if (path === null) {
      return;
    }
    for (const [name, value] of Object.entries({ d, ...look })) {
      path.setAttribute(name, value);
    }
  };

  const reset = () => {
    cancelAnimationFrame(frame.current);
    doing.current = null;
    pointer.current = null;
    extended.current = false;
    onDrawing(null);
    showLive('', {});
    setErasing(undefined);
    setPreview(null);
    setMoving(null);
  };

  const commitStroke = (points: number[], times: number[]) => {
    if (points.length < 3) {
      return;
    }
    const id = newShapeId();
    const snapped = heldStill(times, points) ? snapStroke(points) : null;
    if (snapped !== null && tool.tool === 'highlighter') {
      const simplified = markerPoints(snapped);
      if (simplified.length >= 6) {
        store.apply({
          upsert: [
            {
              id,
              pageId: page.id,
              shape: {
                op: 'stroke',
                id,
                tool: 'highlighter',
                color: tool.colour,
                width: widthOf(tool),
                points: simplified,
              },
            },
          ],
        });
        return;
      }
    }
    if (snapped !== null && tool.tool !== 'highlighter') {
      store.apply({
        upsert: [
          {
            id,
            pageId: page.id,
            shape: snappedShape(snapped, { id, color: tool.colour, width: widthOf(tool) }),
          },
        ],
      });
      return;
    }
    store.apply({
      upsert: [
        {
          id,
          pageId: page.id,
          shape: {
            op: 'stroke',
            id,
            tool: tool.tool === 'highlighter' ? 'highlighter' : 'pen',
            color: tool.colour,
            width: widthOf(tool),
            points,
          },
        },
      ],
    });
  };

  const radius = eraserRadius(tool.width);

  const eraseAt = (point: Point, ids: Set<string>) => {
    const before = ids.size;
    for (const { id, shape } of store.on(page.id)) {
      if (!ids.has(id) && touches(shape, point, radius)) {
        ids.add(id);
      }
    }
    if (ids.size !== before) {
      setErasing(new Set(ids));
    }
  };

  const erasePart = (ids: ReadonlySet<string>, points: readonly Point[]) => {
    const remove: string[] = [];
    const upsert: { id: string; pageId: string; shape: Shape }[] = [];
    for (const id of ids) {
      const placed = store.on(page.id).find((object) => object.id === id);
      const shape = placed?.shape;
      if (shape?.op !== 'stroke') {
        remove.push(id);
        continue;
      }
      let runs = [shape.points];
      for (const point of points) {
        runs = runs.flatMap((kept) => splitStroke({ ...shape, points: kept }, point, radius));
      }
      const [first, ...rest] = runs;
      if (first === undefined) {
        remove.push(id);
        continue;
      }
      upsert.push({ id, pageId: page.id, shape: { ...shape, points: first } });
      for (const kept of rest) {
        const next = newShapeId();
        upsert.push({
          id: next,
          pageId: page.id,
          shape: { ...shape, id: next, points: kept },
        });
      }
    }
    store.apply({ remove, upsert });
  };

  const begin = (event: ReactPointerEvent): Doing | null => {
    const point = at(event);
    // The pen's own eraser end, whatever tool is chosen.
    if (tool.tool === 'eraser' || (event.buttons & 32) !== 0) {
      return { kind: 'erase', ids: new Set(), points: [point], moved: false };
    }
    switch (tool.tool) {
      case 'pen':
      case 'highlighter':
        return {
          kind: 'stroke',
          points: [point.x, point.y, pressureOf(event.nativeEvent)],
          times: [performance.now()],
        };
      case 'select': {
        const box = selectionBox;
        const inside =
          box !== null &&
          point.x >= box.x - 12 &&
          point.x <= box.x + box.w + 12 &&
          point.y >= box.y - 12 &&
          point.y <= box.y + box.h + 12;
        if (inside) {
          return { kind: 'move', from: point, dx: 0, dy: 0 };
        }
        onSelect(page.id, []);
        return { kind: 'loop', points: [point] };
      }
      case 'text':
        return null;
      case 'line':
      case 'arrow':
      case 'rect':
      case 'ellipse':
      case 'block':
        return { kind: 'shape', from: point, to: point };
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { pointerType } = event;
    if (pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    if (pointerType === 'touch') {
      // A palm while the pen writes, a finger that only moves the page, a pinch.
      if (!tool.finger || watch.current.penDown || watch.current.touches.size > 1) {
        return;
      }
      if (Date.now() - watch.current.penAt < 500) {
        return;
      }
    }
    if (pointer.current !== null) {
      return;
    }
    onUse(page.id);
    // Text being typed is kept first: what follows stops the browser from moving the focus.
    if (document.activeElement instanceof HTMLTextAreaElement) {
      document.activeElement.blur();
    }
    if (tool.tool === 'text' && (event.buttons & 32) === 0) {
      event.preventDefault();
      const point = at(event);
      const old = store
        .on(page.id)
        .filter(({ shape }) => shape.op === 'write' && touches(shape, point, 4))
        .at(-1);
      setDraft(
        old?.shape.op === 'write'
          ? { ...old.shape, colour: old.shape.color }
          : {
              id: newShapeId(),
              x: Math.round(point.x),
              y: Math.round(point.y - (TEXT_SIZES[tool.width] ?? 42) / 2),
              text: '',
              size: TEXT_SIZES[tool.width] ?? 42,
              colour: tool.colour,
            },
      );
      return;
    }
    doing.current = begin(event);
    if (doing.current === null) {
      return;
    }
    pointer.current = event.pointerId;
    onDrawing(reset);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const draw = () => {
    const now = doing.current;
    if (now === null) {
      return;
    }
    if (now.kind === 'stroke') {
      const highlighter = tool.tool === 'highlighter';
      const look = { tool: highlighter ? 'highlighter' : 'pen', width: widthOf(tool) } as const;
      showLive(strokePath({ ...look, points: now.points }, false), {
        fill: INK[tool.colour],
        'fill-opacity': highlighter ? '0.3' : '1',
        stroke: 'none',
      });
    } else if (now.kind === 'loop') {
      showLive(loopPath(now.points), MARKING);
    } else if (now.kind === 'shape') {
      if (tool.tool === 'block') {
        const { x, y, w, h } = markedBox(now.from, now.to);
        showLive(`M${String(x)} ${String(y)}h${String(w)}v${String(h)}h${String(-w)}Z`, MARKING);
      } else {
        setPreview(drawnShape(tool, now.from, now.to));
      }
    } else if (now.kind === 'move') {
      setMoving({ dx: now.dx, dy: now.dy });
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const now = doing.current;
    if (now === null || event.pointerId !== pointer.current) {
      return;
    }
    const { nativeEvent } = event;
    // Every position the pen reported since the last frame, not only the last one.
    const coalesced = nativeEvent.getCoalescedEvents();
    const events = coalesced.length === 0 ? [nativeEvent] : coalesced;
    for (const each of events) {
      const point = at(each);
      if (point.y > page.height - 180 && !extended.current) {
        extended.current = true;
        onNearEnd?.();
      }
      if (now.kind === 'stroke') {
        const { points } = now;
        const [x = 0, y = 0] = points.slice(-3);
        if (Math.hypot(point.x - x, point.y - y) < 1) {
          continue;
        }
        points.push(point.x, point.y, pressureOf(each));
        now.times.push(performance.now());
        if (points.length >= STROKE_VALUES_MAX) {
          commitStroke(points, now.times);
          now.points = points.slice(-3);
          now.times = [performance.now()];
        }
      } else if (now.kind === 'loop') {
        now.points.push(point);
      } else if (now.kind === 'erase') {
        now.moved = true;
        now.points.push(point);
        eraseAt(point, now.ids);
      } else if (now.kind === 'shape') {
        now.to = point;
      } else {
        now.dx = point.x - now.from.x;
        now.dy = point.y - now.from.y;
      }
    }
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(draw);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const now = doing.current;
    if (now === null || event.pointerId !== pointer.current) {
      return;
    }
    if (now.kind === 'stroke') {
      commitStroke(now.points, now.times);
    } else if (now.kind === 'erase') {
      if (!now.moved) {
        const hit = store
          .on(page.id)
          .filter(({ shape }) => touches(shape, now.points[0] ?? { x: 0, y: 0 }, radius))
          .at(-1);
        if (hit !== undefined) {
          now.ids.add(hit.id);
        }
      }
      if (tool.eraser === 'part') {
        erasePart(now.ids, now.points);
      } else if (now.ids.size > 0) {
        store.apply({ remove: [...now.ids] });
      }
    } else if (now.kind === 'shape' && tool.tool === 'block') {
      const box = markedBox(now.from, now.to);
      const x = Math.max(0, Math.min(box.x, PAGE_WIDTH - 60));
      const y = Math.max(0, Math.min(box.y, Math.max(0, page.height - 60)));
      const fitted = {
        x,
        y,
        w: Math.min(box.w, PAGE_WIDTH - x),
        h: Math.min(box.h, page.height - y),
      };
      if (fitted.w >= 60 && fitted.h >= 60) {
        onMark(page.id, fitted);
      }
    } else if (now.kind === 'shape') {
      const shape = drawnShape(tool, now.from, now.to);
      if (shape !== null) {
        store.apply({ upsert: [{ id: shape.id, pageId: page.id, shape }] });
      }
    } else if (now.kind === 'loop') {
      const { points } = now;
      const [first] = points;
      const tapped = points.length < 4 && first !== undefined;
      const found = store
        .on(page.id)
        .filter(({ shape }) => (tapped ? touches(shape, first, 8) : insideLoop(shape, points)))
        .map(({ id }) => id);
      onSelect(page.id, tapped ? found.slice(-1) : found);
    } else if (Math.hypot(now.dx, now.dy) < 4) {
      // A tap on the selected text writes in it again.
      const { shape } = store.on(page.id).find(({ id }) => id === selected[0]) ?? {};
      if (selected.length === 1 && shape?.op === 'write') {
        setDraft({ ...shape, colour: shape.color });
      }
    } else {
      let pageId = page.id;
      let dy = now.dy;
      if (selectionBox !== null) {
        const middle = selectionBox.y + selectionBox.h / 2 + dy;
        if (beside.next !== null && middle > page.height) {
          pageId = beside.next.id;
          dy -= page.height;
        } else if (beside.prev !== null && middle < 0) {
          pageId = beside.prev.id;
          dy += beside.prev.height;
        }
      }
      const landing = pageId;
      store.apply({
        upsert: store
          .on(page.id)
          .filter(({ id }) => chosen.has(id))
          .map(({ id, shape }) => ({
            id,
            pageId: landing,
            shape: movedShape(shape, now.dx, dy),
          })),
      });
      if (landing !== page.id) {
        onSelect(landing, selected);
      }
    }
    reset();
  };

  const finishText = (text: string) => {
    if (draft === null) {
      return;
    }
    setDraft(null);
    if (text === draft.text) {
      return;
    }
    if (text === '') {
      store.apply({ remove: [draft.id] });
      return;
    }
    const { id, x, y, size, colour } = draft;
    store.apply({
      upsert: [
        { id, pageId: page.id, shape: { op: 'write', id, x, y, text, size, color: colour } },
      ],
    });
  };

  const hidden = useMemo(
    () => (draft === null ? erasing : new Set([...(erasing ?? []), draft.id])),
    [draft, erasing],
  );

  return (
    <div
      data-page-id={page.id}
      role="group"
      aria-label={t('whiteboards.pageNumber', { number })}
      className="relative mx-auto overflow-hidden border-b border-(--board-rule) bg-(--board-paper)"
      style={{
        width: 'calc(1600px * var(--board-scale))',
        height: `calc(${String(page.height)}px * var(--board-scale))`,
      }}
    >
      <div
        ref={surface}
        dir="ltr"
        className="absolute top-0 left-0 origin-top-left touch-none select-none"
        style={{
          width: PAGE_WIDTH,
          height: page.height,
          transform: 'scale(var(--board-scale))',
          ...(page.backgroundUrl === null ? paperStyle(paper) : {}),
          cursor: tool.tool === 'text' ? 'text' : 'crosshair',
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={reset}
      >
        {page.backgroundUrl === null ? null : (
          <img
            src={page.backgroundUrl}
            crossOrigin="anonymous"
            alt=""
            loading="lazy"
            draggable={false}
            onError={onPictureError}
            className="board-document pointer-events-none absolute inset-0 size-full"
          />
        )}
        <PageShapes
          objects={objects}
          height={page.height}
          hidden={hidden}
          moving={moving === null ? undefined : { ids: chosen, ...moving }}
        />
        <svg
          viewBox={`0 0 ${String(PAGE_WIDTH)} ${String(page.height)}`}
          width={PAGE_WIDTH}
          height={page.height}
          className="pointer-events-none absolute inset-0"
          aria-hidden="true"
        >
          <path ref={livePath} d="" />
          {preview === null || preview.op === 'math' || preview.op === 'write' ? null : (
            <ShapeView shape={preview} arrows="none" />
          )}
          {selectionBox === null ? null : (
            <rect
              x={selectionBox.x - 12 + (moving?.dx ?? 0)}
              y={selectionBox.y - 12 + (moving?.dy ?? 0)}
              width={selectionBox.w + 24}
              height={selectionBox.h + 24}
              rx={8}
              fill="rgb(37 99 235 / 0.05)"
              stroke="#2563eb"
              strokeWidth={3}
              strokeDasharray="10 8"
            />
          )}
        </svg>
        {marked === null ? null : (
          <>
            <div
              className={cn(
                'pointer-events-none absolute rounded-lg border-[3px] border-dashed border-primary',
                marked.saved ? '' : 'bg-primary/5',
              )}
              style={{
                left: marked.box.x,
                top: marked.box.y,
                width: marked.box.w,
                height: marked.box.h,
              }}
            />
            {/* In screen size whatever the zoom: the page's own scale is undone here. */}
            <div
              className="absolute z-10 origin-top-left cursor-default"
              style={{
                left: `clamp(0px, ${String(marked.box.x)}px, calc(1600px - 340px / var(--board-scale)))`,
                top: `max(0px, calc(${String(marked.box.y)}px - 52px / var(--board-scale)))`,
                transform: 'scale(calc(1 / var(--board-scale)))',
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
            >
              {markMenu}
            </div>
          </>
        )}
        {draft === null ? null : <TextBox key={draft.id} draft={draft} onDone={finishText} />}
      </div>
    </div>
  );
});

function pressureOf(event: PointerEvent): number {
  return event.pointerType === 'pen' && event.pressure > 0
    ? Math.round(event.pressure * 100) / 100
    : NO_PRESSURE;
}
