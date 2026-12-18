/** How a Notability note's text is cut into notes the board can draw. */

const CHUNK = 1500;

/** Paragraphs packed into pieces a write can hold. A piece with no break is cut at CHUNK. */
export function noteChunks(text: string): string[] {
  const parts = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const chunks: string[] = [];
  let current = '';
  const take = (piece: string): void => {
    for (let index = 0; index < piece.length; index += CHUNK) {
      chunks.push(piece.slice(index, index + CHUNK));
    }
  };
  for (const part of parts) {
    const next = current === '' ? part : `${current}\n\n${part}`;
    if (next.length <= CHUNK) {
      current = next;
      continue;
    }
    if (current !== '') chunks.push(current);
    if (part.length <= CHUNK) current = part;
    else {
      take(part);
      current = '';
    }
  }
  if (current !== '') chunks.push(current);
  return chunks;
}
