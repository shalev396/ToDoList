import type { Shape } from '@api-types/whiteboards';

export type BoardColour = Shape['color'];

/** Ink on white paper, in the dark theme too: a page is paper, as the documents on it are. */
export const INK: Readonly<Record<BoardColour, string>> = {
  ink: '#1c2230',
  blue: '#1d5fd1',
  red: '#cf2f2f',
  green: '#1c8046',
  gray: '#6b7280',
};
