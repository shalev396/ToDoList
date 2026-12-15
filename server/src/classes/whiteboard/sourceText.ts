/**
 * A document's text in the pieces the tutor is given, and which exercises a question names. Pure.
 * A page is cut where a numbered exercise starts ("Exercise 3", "תרגיל 3", "3."), so "help me with
 * 1 to 5" finds exactly those, with nothing else sent to the model.
 */
import type { NewChunk } from '../../models/definitions/Whiteboard.js';

const WORDS = 'exercise|question|problem|ex|task|תרגיל|שאלה|בעיה';
const STARTS = new RegExp(
  `^\\s*(?:(?:${WORDS})\\.?\\s*(?:no\\.?\\s*|מספר\\s*|מס'\\s*)?#?(\\d{1,3})\\b|(\\d{1,3})\\s*[.)](?=\\s|$))`,
  'iu',
);
const CHUNK_MAX = 2500;

export function chunksOf(pages: readonly { page: number; text: string }[]): NewChunk[] {
  const chunks: NewChunk[] = [];
  // An exercise that runs over the page break stays that exercise on the next page.
  let exercise: number | null = null;
  for (const { page, text } of pages) {
    let order = 0;
    let lines: string[] = [];
    const flush = (): void => {
      const body = lines.join('\n').trim();
      lines = [];
      for (let at = 0; at < body.length; at += CHUNK_MAX) {
        chunks.push({ page, exercise, order, text: body.slice(at, at + CHUNK_MAX) });
        order += 1;
      }
    };
    for (const line of text.split(/\r?\n/)) {
      const found = STARTS.exec(line);
      if (found !== null) {
        flush();
        exercise = Number(found[1] ?? found[2]);
      }
      lines.push(line);
    }
    flush();
  }
  return chunks;
}

const RANGE = /(\d{1,3})\s*(?:-|–|—|to|until|through|עד)\s*(\d{1,3})/iu;
const NAMED = new RegExp(
  `(?:${WORDS}|exercises|questions|problems|תרגילים|שאלות)\\s*#?(\\d{1,3})`,
  'iu',
);

/** The exercises a question names: "1 to 5", "exercise 3"; null when it names none. */
export function exercisesIn(question: string): { from: number; to: number } | null {
  const range = RANGE.exec(question);
  if (range !== null) {
    const [a, b] = [Number(range[1]), Number(range[2])];
    return { from: Math.min(a, b), to: Math.min(Math.max(a, b), Math.min(a, b) + 20) };
  }
  const named = NAMED.exec(question);
  return named === null ? null : { from: Number(named[1]), to: Number(named[1]) };
}
