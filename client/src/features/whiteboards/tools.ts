import type { BoardColour } from '@/features/whiteboards/colours';

export type ToolName =
  | 'pen'
  | 'highlighter'
  | 'eraser'
  | 'select'
  | 'text'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  /** Marks an area for the AI. */
  | 'block';

export type EraserMode = 'stroke' | 'part';

export interface ToolState {
  tool: ToolName;
  colour: BoardColour;
  /** Index in WIDTHS. The eraser uses the same index for its own sizes. */
  width: number;
  /** A finger draws too; otherwise it moves the page and only a pen (or the mouse) draws. */
  finger: boolean;
  /** Whole shape, or only the ink under the eraser. */
  eraser: EraserMode;
}

export const WIDTHS = [3, 5, 9] as const;
const HIGHLIGHTER_WIDTHS = [22, 34, 50] as const;
export const ERASER_RADII = [12, 28, 52] as const;
export const eraserRadius = (width: number): number => ERASER_RADII[width] ?? ERASER_RADII[1];
export const TEXT_SIZES = [32, 42, 60] as const;

export const widthOf = ({ tool, width }: ToolState): number =>
  (tool === 'highlighter' ? HIGHLIGHTER_WIDTHS[width] : WIDTHS[width]) ?? WIDTHS[1];

const STORED = 'todolist.whiteboard.tool';
const DEFAULT: ToolState = {
  tool: 'pen',
  colour: 'ink',
  width: 1,
  finger: false,
  eraser: 'stroke',
};

/** The tool last used on this device. */
export function storedTool(): ToolState {
  try {
    const stored = JSON.parse(localStorage.getItem(STORED) ?? '{}') as Partial<ToolState>;
    return { ...DEFAULT, ...stored };
  } catch {
    return DEFAULT;
  }
}

export function storeTool(tool: ToolState): void {
  try {
    localStorage.setItem(STORED, JSON.stringify(tool));
  } catch {
    // Private browsing: the choice lasts as long as the page.
  }
}

/** A new shape's id: unique on the board, letters and digits only. */
export const newShapeId = (): string => `u${crypto.randomUUID().replaceAll('-', '')}`;
