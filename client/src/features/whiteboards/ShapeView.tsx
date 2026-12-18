import { memo, useMemo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { INK, type BoardColour } from '@/features/whiteboards/colours';
import { isRtl } from '@/features/whiteboards/direction';
import { strokePath } from '@/features/whiteboards/strokePath';
import { BOARD_COLOURS, PAGE_WIDTH, WRITE_LINE_HEIGHT, type Shape } from '@api-types/whiteboards';

const TINT = 0.14;

/** Arrow heads, one per colour (Safari can't take a marker's colour from its line). */
export function ArrowHeads({ prefix }: { prefix: string }) {
  return (
    <defs>
      {BOARD_COLOURS.map((colour) => (
        <marker
          key={colour}
          id={`${prefix}-${colour}`}
          viewBox="0 0 10 10"
          refX="7"
          refY="5"
          markerWidth="4.5"
          markerHeight="4.5"
          orient="auto-start-reverse"
        >
          <path d="M0 0.5 L10 5 L0 9.5 Z" fill={INK[colour]} />
        </marker>
      ))}
    </defs>
  );
}

type Formula = Extract<Shape, { op: 'math' }>;
type Writing = Extract<Shape, { op: 'write' }>;

/**
 * Writing as HTML. SVG text on iPad draws Hebrew in the wrong order and toward the left of x,
 * so a note landed on the figure beside it. x stays the left edge in both directions.
 */
export const WritingView = memo(function WritingView({
  shape,
  hand = false,
}: {
  shape: Writing;
  hand?: boolean;
}) {
  return (
    <div
      data-writing=""
      data-writing-id={shape.id}
      data-x={shape.x}
      data-y={shape.y}
      data-size={shape.size}
      data-color={shape.color}
      data-hand={hand ? 'true' : 'false'}
      dir={isRtl(shape.text) ? 'rtl' : 'ltr'}
      className="pointer-events-none absolute whitespace-pre-wrap"
      style={{
        left: shape.x,
        top: shape.y,
        maxWidth: Math.max(80, PAGE_WIDTH - shape.x - 40),
        fontSize: shape.size,
        lineHeight: WRITE_LINE_HEIGHT,
        color: INK[shape.color],
        textAlign: shape.anchor === 'middle' ? 'center' : 'start',
        transform: shape.anchor === 'middle' ? 'translateX(-50%)' : undefined,
        fontFamily: hand ? 'Caveat, "IBM Plex Sans Hebrew", cursive' : 'inherit',
        textDecoration: shape.underline === true ? 'underline' : undefined,
      }}
    >
      {shape.text}
    </div>
  );
});

/** A formula, as HTML over the drawing. KaTeX runs untrusted: no links, no HTML of its own. */
export const FormulaView = memo(function FormulaView({ shape }: { shape: Formula }) {
  const html = useMemo(
    () =>
      katex.renderToString(shape.tex, {
        displayMode: true,
        throwOnError: false,
        trust: false,
        strict: 'ignore',
        maxSize: 20,
        maxExpand: 200,
      }),
    [shape.tex],
  );
  return (
    <div
      dir="ltr"
      data-formula=""
      data-formula-id={shape.id}
      data-x={shape.x}
      data-y={shape.y}
      className="pointer-events-none absolute whitespace-nowrap [&_.katex-display]:m-0"
      style={{ left: shape.x, top: shape.y, fontSize: shape.size, color: INK[shape.color] }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

const marker = (prefix: string, colour: BoardColour): string => `url(#${prefix}-${colour})`;

/** Any other shape, as SVG. */
export const ShapeView = memo(function ShapeView({
  shape,
  arrows,
}: {
  shape: Exclude<Shape, Formula | Writing>;
  /** The prefix of this page's ArrowHeads. */
  arrows: string;
}) {
  const colour = INK[shape.color];
  const outline = {
    stroke: colour,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  const fillOf = (fill: BoardColour | undefined) =>
    fill === undefined ? { fill: 'none' } : { fill: INK[fill], fillOpacity: TINT };
  const headsOf = (arrow: boolean | 'both' | undefined) => ({
    ...(arrow === true || arrow === 'both' ? { markerEnd: marker(arrows, shape.color) } : {}),
    ...(arrow === 'both' ? { markerStart: marker(arrows, shape.color) } : {}),
  });
  const dashOf = (dash: boolean | undefined, width: number) =>
    dash === true ? { strokeDasharray: `${String(width * 2.5)} ${String(width * 2.5)}` } : {};

  switch (shape.op) {
    case 'stroke':
      return (
        <path
          d={strokePath(shape)}
          fill={colour}
          {...(shape.tool === 'highlighter' ? { fillOpacity: 0.3 } : {})}
        />
      );
    case 'line':
      return (
        <line
          {...outline}
          {...headsOf(shape.arrow)}
          {...dashOf(shape.dash, shape.width)}
          x1={shape.x1}
          y1={shape.y1}
          x2={shape.x2}
          y2={shape.y2}
          strokeWidth={shape.width}
        />
      );
    case 'rect':
      return (
        <rect
          {...outline}
          {...fillOf(shape.fill)}
          x={shape.x}
          y={shape.y}
          width={shape.w}
          height={shape.h}
          strokeWidth={shape.width}
        />
      );
    case 'ellipse':
      return (
        <ellipse
          {...outline}
          {...fillOf(shape.fill)}
          cx={shape.cx}
          cy={shape.cy}
          rx={shape.rx}
          ry={shape.ry}
          strokeWidth={shape.width}
          {...(shape.rotate === undefined
            ? {}
            : {
                transform: `rotate(${String(shape.rotate)} ${String(shape.cx)} ${String(shape.cy)})`,
              })}
        />
      );
    case 'path':
      return (
        <path
          {...outline}
          {...fillOf(shape.fill)}
          {...headsOf(shape.arrow)}
          {...dashOf(shape.dash, shape.width)}
          d={shape.d}
          strokeWidth={shape.width}
        />
      );
  }
});
