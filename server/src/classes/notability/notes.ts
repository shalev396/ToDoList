/**
 * Reading Notability's tools and answers. It doesn't publish their names or shapes, so a tool is
 * chosen by what it says of itself, and an answer is read by the fields notes always have. Pure.
 */
import type { NotabilityNote } from '../../types/notability.js';
import type { NotabilityTool, ToolResult } from './notabilityApi.js';

export interface ToolUse {
  name: string;
  /** The argument that takes the question, or the note's id. Empty when the tool needs none. */
  argument: string;
  /** Required arguments we know a safe value for, such as a page size. */
  extras: Record<string, string | number>;
  /** A cursor argument the tool publishes. Empty when a list is one page. */
  cursor: string;
  /** A folder argument the tool publishes. Empty when a list is the whole library. */
  folder: string;
}

const CHANGES = /create|update|delete|write|edit|move|rename|add|remove|upload|share/i;

/** An argument that limits a list to one folder or one workspace. */
const PLACE =
  /^(?:folder|folder_?(?:name|id|path)|directory|notebook|subject|parent|parent_?id|path|workspace|workspace_?id|space|space_?id)$/i;

/** A list of notes inside a workspace or a folder. The container itself is not one of them. */
const CHILD_LIST = /^(?:notes|items|children|results|documents|library|contents)$/i;

/** A required argument we may fill without being told it. Anything else means we cannot call. */
function defaultFor(key: string): string | number | null {
  if (/^(?:limit|count|page_?size|max|top)$/i.test(key)) return 30;
  if (/^(?:cursor|offset|page|skip)$/i.test(key)) return 0;
  // A folder or a workspace is a filter. Empty means the whole library; refusing the tool finds nothing.
  if (PLACE.test(key)) return '';
  return null;
}

/**
 * The best tool whose name fits. A required argument we cannot fill (a folder, a workspace) is a
 * reason to leave the tool, so a call never sends a guess. Known page-size arguments are filled.
 */
function pick(
  tools: readonly NotabilityTool[],
  names: readonly RegExp[],
  argument: RegExp | null,
): ToolUse | null {
  for (const name of names) {
    for (const tool of tools) {
      if (!name.test(tool.name) || CHANGES.test(tool.name)) continue;
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      const required = tool.inputSchema?.required ?? [];
      const chosen =
        argument === null
          ? ''
          : (required.find((key) => argument.test(key)) ?? props.find((key) => argument.test(key)));
      if (chosen === undefined) continue;
      const extras: Record<string, string | number> = {};
      const missing = required.some((key) => {
        if (key === chosen) return false;
        const value = defaultFor(key);
        if (value === null) return true;
        extras[key] = value;
        return false;
      });
      if (!missing) {
        const cursor =
          props.find((key) => /^(?:cursor|page_?token|next_?cursor|offset|skip)$/i.test(key)) ?? '';
        const folder = props.find((key) => PLACE.test(key)) ?? '';
        return { name: tool.name, argument: chosen, extras, cursor, folder };
      }
    }
  }
  return null;
}

/** What a call sends: the one argument, plus the extras the tool requires. */
export function argumentsFor(tool: ToolUse, value: string): Record<string, string | number> {
  return tool.argument === '' ? tool.extras : { [tool.argument]: value, ...tool.extras };
}

/** The same tool, limited to one folder. A tool with no folder argument is unchanged. */
export function inFolder(tool: ToolUse, name: string): ToolUse {
  if (tool.folder === '' || name === '') return tool;
  return { ...tool, extras: { ...tool.extras, [tool.folder]: name } };
}

const ID = /^(?:note|document|doc|file|item)?_?(?:id|uuid)$/i;

export const searchTool = (tools: readonly NotabilityTool[]): ToolUse | null =>
  pick(
    tools,
    [/search.*note|note.*search/i, /search/i, /find|list/i],
    /^(?:query|q|text|search|keyword)/i,
  );

export const listTool = (tools: readonly NotabilityTool[]): ToolUse | null =>
  pick(
    tools.filter(({ name }) => !/attach|transcript|search/i.test(name)),
    [/^list_notes$/i, /list.*note|note.*list/i, /^list$/i],
    null,
  );

export const transcriptTool = (tools: readonly NotabilityTool[]): ToolUse | null =>
  pick(tools, [/^read_transcript$/i, /transcript/i], ID);

export const attachmentsTool = (tools: readonly NotabilityTool[]): ToolUse | null =>
  pick(
    tools.filter(({ name }) => !/fetch|download|get_attach/i.test(name)),
    [/^list_attachments$/i, /list.*attach|attach.*list/i],
    ID,
  );

export const fetchAttachmentTool = (tools: readonly NotabilityTool[]): ToolUse | null =>
  pick(tools, [/^fetch_attachment$/i, /fetch.*attach|attach.*fetch|download/i], /id$/i);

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

function oneNote(row: Record<string, unknown>): NotabilityNote | null {
  const id = textAt(row, ['id', 'noteId', 'note_id', 'uuid', 'documentId', 'document_id']);
  const title = textAt(row, ['title', 'name', 'noteTitle', 'note_title', 'noteName']);
  if (id === null || title === null || id.length > 300) return null;
  const place = textAt(row, [
    'folder',
    'folderName',
    'folder_name',
    'folderPath',
    'folder_path',
    'path',
    'subject',
    'notebook',
    'workspace',
    'workspaceName',
  ]);
  const preview = textAt(row, ['snippet', 'excerpt', 'preview', 'updatedAt', 'updated_at']);
  const detail = [place, preview].filter((part) => part !== null).join(' · ');
  return { id, title: title.slice(0, 200), detail: detail === '' ? null : detail.slice(0, 200) };
}

/**
 * The notes in an answer. A workspace that has its own list of notes is not a note: Private
 * Workspace was offered as one, and adding it asked Notability to read a folder.
 */
export function notesIn(data: unknown, depth = 0): NotabilityNote[] {
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return [];
    try {
      return notesIn(JSON.parse(trimmed) as unknown, depth);
    } catch {
      return [];
    }
  }
  if (Array.isArray(data)) {
    const seen = new Set<string>();
    const notes: NotabilityNote[] = [];
    for (const row of data) {
      for (const note of notesIn(row, depth + 1)) {
        if (seen.has(note.id)) continue;
        seen.add(note.id);
        notes.push(note);
      }
    }
    return notes;
  }
  if (!isRecord(data) || depth > 4) return [];
  const nested = Object.entries(data)
    .filter(([key, value]) => Array.isArray(value) && CHILD_LIST.test(key))
    .flatMap(([, value]) => notesIn(value, depth + 1));
  if (nested.length > 0) return nested;
  const note = oneNote(data);
  if (note !== null) return [note];
  for (const value of Object.values(data)) {
    const notes = notesIn(value, depth + 1);
    if (notes.length > 0) return notes;
  }
  return [];
}

/** The next page, when the answer names one. `next_offset` is a number, not a token. */
export function pageCursor(data: unknown): string | null {
  if (!isRecord(data)) return null;
  const named = textAt(data, ['nextCursor', 'next_cursor', 'next', 'cursor']);
  if (named !== null) return named;
  const offset = data['next_offset'] ?? data['nextOffset'];
  if (typeof offset === 'number' && Number.isFinite(offset) && offset > 0) {
    return String(Math.trunc(offset));
  }
  return null;
}

/** Notes whose title or folder contains the question. An empty question is the whole list. */
export function matching(notes: readonly NotabilityNote[], query: string): NotabilityNote[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...notes];
  return notes.filter((note) =>
    `${note.title}\n${note.detail ?? ''}`.toLowerCase().includes(needle),
  );
}

const NOT_TEXT = /id$|url|uri|date|time|_at$|At$|^type$|colou?r|mime/i;

/** What a note says: its text fields in order, or the answer as it came when it is plain text. */
export function textIn({ text, data }: Pick<ToolResult, 'text' | 'data'>): string {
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

export interface NoteFile {
  name: string;
  mime: string;
  /** Base64, or an https URL when that is all the answer gave. */
  body: string;
  kind: 'base64' | 'url';
}

const FILE_MIME = /^image\/(?:png|jpeg|webp)$|^application\/pdf$/;

function fileOf(row: Record<string, unknown>): NoteFile | null {
  const mime = textAt(row, ['mime', 'mimeType', 'mime_type', 'contentType', 'content_type']);
  const name = textAt(row, ['name', 'filename', 'file_name', 'title']) ?? 'attachment';
  const encoded = textAt(row, ['data', 'base64', 'blob', 'content']);
  const url = textAt(row, ['url', 'downloadUrl', 'download_url', 'href']);
  if (mime === null || !FILE_MIME.test(mime)) return null;
  if (encoded !== null && encoded.length > 40 && !encoded.startsWith('http')) {
    return { name, mime, body: encoded, kind: 'base64' };
  }
  if (url?.startsWith('https://') === true) return { name, mime, body: url, kind: 'url' };
  return null;
}

/** Ids of files in a list, so each can be fetched. A note's own id is not one of these. */
export function attachmentIds(data: unknown, depth = 0): string[] {
  if (Array.isArray(data)) return data.flatMap((row) => attachmentIds(row, depth + 1));
  if (!isRecord(data) || depth > 5) return [];
  const id = textAt(data, ['id', 'attachmentId', 'attachment_id', 'fileId', 'file_id']);
  const looks =
    textAt(data, ['mime', 'mimeType', 'mime_type', 'filename', 'file_name']) !== null ||
    /attach|file|pdf|image/i.test(typeof data['type'] === 'string' ? data['type'] : '');
  const nested = Object.values(data).flatMap((value) => attachmentIds(value, depth + 1));
  return id !== null && looks && id.length <= 300 ? [id, ...nested] : nested;
}

/** Pictures and PDFs wherever an attachment answer keeps them. */
export function filesIn(data: unknown, depth = 0): NoteFile[] {
  if (Array.isArray(data)) return data.flatMap((row) => filesIn(row, depth + 1));
  if (!isRecord(data) || depth > 5) return [];
  const file = fileOf(data);
  const nested = Object.values(data).flatMap((value) => filesIn(value, depth + 1));
  return file === null ? nested : [file, ...nested];
}
