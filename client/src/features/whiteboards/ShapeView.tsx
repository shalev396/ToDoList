import { memo, useMemo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { INK, type BoardColour } from '@/features/whiteboards/colours';
import { isRtl } from '@/features/whiteboards/direction';
import { strokePath } from '@/features/whiteboards/strokePath';
import { BOARD_COLOURS, type Shape } from '@api-types/whiteboards';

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
  hand = false,
}: {
  shape: Exclude<Shape, Formula>;
  /** The prefix of this page's ArrowHeads. */
  arrows: string;
  /** The tutor's writing, in a face we ship. The student's own text stays the page face. */
  hand?: boolean;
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
    case 'write': {
      const rtl = isRtl(shape.text);
      // x is the text's left edge in both directions: for right-to-left text that is its end.
      const anchor = shape.anchor === 'middle' ? 'middle' : rtl ? 'end' : 'start';
      return (
        <text
          direction={rtl ? 'rtl' : 'ltr'}
          textAnchor={anchor}
          fontSize={shape.size}
          fill={colour}
          fontFamily={hand ? 'Caveat, "IBM Plex Sans Hebrew", cursive' : 'inherit'}
          textDecoration={shape.underline === true ? 'underline' : undefined}
        >
          {shape.text.split('\n').map((line, i) => (
            <tspan key={i} x={shape.x} y={shape.y + shape.size * (0.98 + i * 1.3)}>
              {line}
            </tspan>
          ))}
        </text>
      );
    }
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
