import type { CSSProperties } from 'react';
import type { Paper, Shape } from '@api-types/whiteboards';

export type BoardColour = Shape['color'];

/**
 * Ink by name. An open board gives each name its value (`.board-ink` in index.css), so on dark
 * paper black ink turns white and the rest lighten. Anywhere else (print, the picture the tutor
 * sees) there is no such value, and it is ink on white paper.
 */
export const INK: Readonly<Record<BoardColour, string>> = {
  ink: 'var(--board-black, #1c2230)',
  blue: 'var(--board-blue, #1d5fd1)',
  red: 'var(--board-red, #cf2f2f)',
  green: 'var(--board-green, #1c8046)',
  gray: 'var(--board-gray, #6b7280)',
  yellow: 'var(--board-yellow, #e6b325)',
};

const RULE = 'var(--board-rule, #d5dbe6)';
/** Lines, squares or dots, in page units (1600 wide). */
const RULED: Readonly<Record<Paper, CSSProperties>> = {
  blank: {},
  lines: {
    backgroundImage: `linear-gradient(to bottom, transparent 61px, ${RULE} 61px)`,
    backgroundSize: '100% 64px',
  },
  grid: {
    backgroundImage: `linear-gradient(to right, transparent 45px, ${RULE} 45px), linear-gradient(to bottom, transparent 45px, ${RULE} 45px)`,
    backgroundSize: '48px 48px',
  },
  dots: {
    backgroundImage: `radial-gradient(circle, ${RULE} 3px, transparent 3.5px)`,
    backgroundSize: '48px 48px',
  },
};

export const paperStyle = (paper: Paper): CSSProperties => ({
  ...RULED[paper],
  printColorAdjust: 'exact',
});
