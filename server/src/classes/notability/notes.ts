/**
 * Reading Notability's tools and answers. It doesn't publish their names or shapes, so a tool is
 * chosen by what it says of itself, and an answer is read by the fields notes always have. Pure.
 */
import type { NotabilityNote } from '../../types/notability.js';
import type { NotabilityTool, ToolResult } from './notabilityApi.js';

export interface ToolUse {
  name: string;
  /** The argument that takes the question, or the note's id. */
  argument: string;
}

const CHANGES = /create|update|delete|write|edit|move|rename|add|remove|upload|share/i;

/** The best tool whose name fits and which needs that one argument and nothing else. */
function pick(
  tools: readonly NotabilityTool[],
  names: readonly RegExp[],
  argument: RegExp,
): ToolUse | null {
  for (const name of names) {
    for (const tool of tools) {
      if (!name.test(tool.name) || CHANGES.test(tool.name)) continue;
      const takes = Object.keys(tool.inputSchema?.properties ?? {}).filter((key) =>
        argument.test(key),
      );
      const required = tool.inputSchema?.required ?? [];
      const chosen = takes.find((key) => required.includes(key)) ?? takes[0];
      if (chosen !== undefined && required.every((key) => key === chosen)) {
        return { name: tool.name, argument: chosen };
      }
    }
  }
  return null;
}

const ID = /^(?:note|document|doc|file|item)?_?(?:id|uuid)$/i;

export const searchTool = (tools: readonly NotabilityTool[]): ToolUse | null =>
  pick(
    tools,
    [/search.*note|note.*search/i, /search/i, /find|list/i],
    /^(?:query|q|text|search|keyword)/i,
  );

export const transcriptTool = (tools: readonly NotabilityTool[]): ToolUse | null =>
  pick(tools, [/transcript/i], ID);

export const readTool = (tools: readonly NotabilityTool[]): ToolUse | null =>
  pick(
    tools.filter(({ name }) => !/transcript|image|picture|thumbnail|audio/i.test(name)),
    [
      /(?:read|get|fetch).*(?:note|content|text)|note.*(?:read|get|content|text)/i,
      /read|get|fetch/i,
    ],
    ID,
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function textAt(row: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/** The first list of things with an id and a title, wherever the answer keeps it. */
export function notesIn(data: unknown, depth = 0): NotabilityNote[] {
  if (Array.isArray(data)) {
    const seen = new Set<string>();
    return data.flatMap((row): NotabilityNote[] => {
      if (!isRecord(row)) return [];
      const id = textAt(row, ['id', 'noteId', 'note_id', 'uuid', 'documentId', 'document_id']);
      const title = textAt(row, ['title', 'name', 'noteTitle', 'note_title', 'noteName']);
      if (id === null || title === null || id.length > 300 || seen.has(id)) return [];
      seen.add(id);
      const detail = textAt(row, ['snippet', 'excerpt', 'preview', 'updatedAt', 'updated_at']);
      return [{ id, title: title.slice(0, 200), detail: detail?.slice(0, 200) ?? null }];
    });
  }
  if (!isRecord(data) || depth > 3) return [];
  for (const value of Object.values(data)) {
    const notes = notesIn(value, depth + 1);
    if (notes.length > 0) return notes;
  }
  return [];
}

const NOT_TEXT = /id$|url|uri|date|time|_at$|At$|^type$|colou?r|mime/i;

/** What a note says: its text fields in order, or the answer as it came when it is plain text. */
export function textIn({ text, data }: ToolResult): string {
  const lines: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.trim() !== '') lines.push(value.trim());
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (isRecord(value)) {
      for (const [key, inner] of Object.entries(value)) if (!NOT_TEXT.test(key)) walk(inner);
    }
  };
  walk(data);
  return lines.length > 0 ? lines.join('\n') : text.trim();
}
