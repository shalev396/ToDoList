import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import type { PointerWatch } from '@/features/whiteboards/BoardPage';
import type { Point } from '@/features/whiteboards/geometry';
import { PAGE_WIDTH } from '@api-types/whiteboards';

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 5;
const PAGE_MAX_CSS = 1000;
const MARGIN = 24;

const middle = (points: readonly Point[]): Point => ({
  x: points.reduce((sum, { x }) => sum + x, 0) / points.length,
  y: points.reduce((sum, { y }) => sum + y, 0) / points.length,
});

const spread = ([a, b]: readonly Point[]): number =>
  a === undefined || b === undefined ? 0 : Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Moving and zooming the board. The pages take every pointer themselves (`touch-action: none`),
 * because a browser can't be told "fingers scroll, the pen does not": so fingers scroll here, with
 * a glide, two pinch, and a touch while the pen writes (a palm) does nothing.
 */
export function useBoardGestures(
  fingerDraws: boolean,
  gestures: { onTwoFingerTap?: () => void; onPenButton?: () => void; onPen?: () => void } = {},
) {
  const view = useRef<HTMLDivElement>(null);
  const watch = useRef<PointerWatch>({
    touches: new Map(),
    penDown: false,
    penAt: 0,
    cancelDrawing: null,
  });
  const [fit, setFit] = useState(0.5);
  const [zoom, setZoom] = useState(1);
  const last = useRef<{ at: Point; spread: number; time: number } | null>(null);
  const speed = useRef<Point>({ x: 0, y: 0 });
  const glide = useRef(0);
  const zoomNow = useRef(1);
  const tap = useRef<{ at: number; moved: number } | null>(null);

  useEffect(() => {
    const element = view.current;
    if (element === null) {
      return;
    }
    const observer = new ResizeObserver(() => {
      const width = Math.min(element.clientWidth - MARGIN, PAGE_MAX_CSS);
      setFit(Math.max(0.1, width / PAGE_WIDTH));
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(glide.current);
    };
  }, [view]);

  const zoomTo = useCallback(
    (next: number, at?: Point) => {
      const element = view.current;
      const bounded = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
      if (element === null || bounded === zoomNow.current) {
        return;
      }
      const rect = element.getBoundingClientRect();
      const point = at ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const ratio = bounded / zoomNow.current;
      const [x, y] = [point.x - rect.left, point.y - rect.top];
      zoomNow.current = bounded;
      // Written straight to the page, not through a render: a pinch changes it every frame.
      const scale = Number(element.style.getPropertyValue('--board-scale'));
      element.style.setProperty('--board-scale', String(scale * ratio));
      element.scrollLeft = (element.scrollLeft + x) * ratio - x;
      element.scrollTop = (element.scrollTop + y) * ratio - y;
      setZoom(bounded);
    },
    [view],
  );

  // Ctrl + wheel, and a trackpad's pinch (which arrives as one).
  useEffect(() => {
    const element = view.current;
    if (element === null) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      zoomTo(zoomNow.current * Math.exp(-event.deltaY / 300), {
        x: event.clientX,
        y: event.clientY,
      });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
    };
  }, [view, zoomTo]);

  const start = () => {
    const points = [...watch.current.touches.values()];
    last.current =
      points.length === 0
        ? null
        : { at: middle(points), spread: spread(points), time: performance.now() };
  };

  const onPointerDownCapture = (event: PointerEvent) => {
    cancelAnimationFrame(glide.current);
    // A barrel or pen button, if a browser ever delivers one. The squeeze does not.
    if (event.pointerType === 'pen' && event.button !== 0) {
      gestures.onPenButton?.();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.pointerType === 'pen') {
      gestures.onPen?.();
      watch.current.penDown = true;
      watch.current.penAt = Date.now();
      watch.current.touches.clear();
      last.current = null;
      return;
    }
    if (
      event.pointerType !== 'touch' ||
      watch.current.penDown ||
      Date.now() - watch.current.penAt < 500
    ) {
      return;
    }
    watch.current.touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (watch.current.touches.size > 1) {
      watch.current.cancelDrawing?.();
      tap.current = { at: performance.now(), moved: 0 };
    }
    speed.current = { x: 0, y: 0 };
    start();
  };

  const onPointerMoveCapture = (event: PointerEvent) => {
    if (event.pointerType === 'pen') {
      watch.current.penAt = Date.now();
      return;
    }
    const element = view.current;
    const before = last.current;
    if (!watch.current.touches.has(event.pointerId) || element === null || before === null) {
      return;
    }
    watch.current.touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    // One finger draws when it may: BoardPage has it.
    if (fingerDraws && watch.current.touches.size === 1) {
      return;
    }
    const points = [...watch.current.touches.values()];
    const at = middle(points);
    const time = performance.now();
    element.scrollLeft -= at.x - before.at.x;
    element.scrollTop -= at.y - before.at.y;
    const took = Math.max(1, time - before.time);
    speed.current = { x: (at.x - before.at.x) / took, y: (at.y - before.at.y) / took };
    if (tap.current !== null && points.length >= 2) {
      tap.current.moved += Math.hypot(at.x - before.at.x, at.y - before.at.y);
    }
    const apart = spread(points);
    if (before.spread > 0 && apart > 0) {
      zoomTo(zoomNow.current * (apart / before.spread), at);
    }
    last.current = { at, spread: apart, time };
  };

  const onPointerEndCapture = (event: PointerEvent) => {
    if (event.pointerType === 'pen') {
      watch.current.penDown = false;
      watch.current.penAt = Date.now();
      return;
    }
    if (!watch.current.touches.delete(event.pointerId)) {
      return;
    }
    const held = tap.current;
    if (
      held !== null &&
      watch.current.touches.size < 2 &&
      performance.now() - held.at < 280 &&
      held.moved < 24
    ) {
      tap.current = null;
      gestures.onTwoFingerTap?.();
      return;
    }
    if (watch.current.touches.size < 2) {
      tap.current = null;
    }
    const rested = last.current === null || performance.now() - last.current.time > 60;
    start();
    if (watch.current.touches.size > 0 || rested || fingerDraws) {
      return;
    }
    const step = () => {
      const element = view.current;
      const { x, y } = speed.current;
      if (element === null || Math.hypot(x, y) < 0.03) {
        return;
      }
      element.scrollLeft -= x * 16;
      element.scrollTop -= y * 16;
      speed.current = { x: x * 0.95, y: y * 0.95 };
      glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  };

  const onDrawing = useCallback((cancel: (() => void) | null) => {
    watch.current.cancelDrawing = cancel;
  }, []);

  return {
    view,
    watch,
    onDrawing,
    zoom,
    zoomTo,
    scale: fit * zoom,
    handlers: {
      onPointerDownCapture,
      onPointerMoveCapture,
      onPointerUpCapture: onPointerEndCapture,
      onPointerCancelCapture: onPointerEndCapture,
    },
  };
}
