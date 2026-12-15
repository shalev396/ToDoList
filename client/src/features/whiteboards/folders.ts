import type { WhiteboardView } from '@api-types/whiteboards.ts';

export interface FolderRow {
  /** The whole path: "Algebra 1/Exercises". */
  path: string;
  name: string;
  depth: number;
  boards: WhiteboardView[];
}

/** Folders as a tree in rows, a folder before what is in it. "A/B" is B inside A. */
export function foldersOf(boards: readonly WhiteboardView[]): FolderRow[] {
  const rows = new Map<string, FolderRow>();
  for (const board of boards) {
    const parts = (board.folder ?? '')
      .split('/')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    parts.forEach((name, depth) => {
      const path = parts.slice(0, depth + 1).join('/');
      const row = rows.get(path) ?? { path, name, depth, boards: [] };
      rows.set(path, row);
      if (depth === parts.length - 1) {
        row.boards.push(board);
      }
    });
  }
  // By part, so "A/B" follows "A" whatever else starts with an A.
  return [...rows.values()].sort((a, b) =>
    a.path.replaceAll('/', '\u0000').localeCompare(b.path.replaceAll('/', '\u0000')),
  );
}
