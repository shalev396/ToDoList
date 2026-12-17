/**
 * Whiteboards: a member's private notebooks. Every read and write names the owner as well as the
 * workspace. A board has pages; a page's shapes are one document each, stamped with the board's
 * revision when they changed, so a screen asks only for what is new since the one it holds. An
 * erased shape stays as a mark with no shape, so other screens learn it went.
 */
import type { AiBlock, Paper, Shape, ShapeAuthor } from '../../types/whiteboards.js';

/** Who and where: part of every query. */
export interface BoardScope {
  workspaceId: string;
  ownerUserId: string;
}

export interface WhiteboardData extends BoardScope {
  id: string;
  title: string;
  folder: string | null;
  paper: Paper;
  /** Where the tutor and agents may draw; null: anywhere. */
  block: AiBlock | null;
  /** Goes up by one with every write of shapes or pages. */
  rev: number;
  pageCount: number;
  /** The last time the tutor or an agent drew. */
  drawnAt: Date | null;
  /** The last time the member pressed Stop: a tutor turn started before it ends. */
  stoppedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WhiteboardPageData extends BoardScope {
  id: string;
  boardId: string;
  order: number;
  width: number;
  height: number;
  /** The S3 key of the imported page's picture. */
  backgroundKey: string | null;
  sourceId: string | null;
  sourcePage: number | null;
}

export interface WhiteboardObjectData {
  id: string;
  pageId: string;
  author: ShapeAuthor;
  rev: number;
  shape: Shape | null;
}

export interface WhiteboardSourceData extends BoardScope {
  id: string;
  boardId: string;
  title: string;
  kind: 'pdf' | 'notability';
  createdAt: Date;
}

export interface SourceChunkData {
  id: string;
  sourceId: string;
  page: number;
  /** The exercise it starts with, when it names one. */
  exercise: number | null;
  order: number;
  text: string;
}

export type NewPage = Omit<WhiteboardPageData, 'workspaceId' | 'ownerUserId' | 'boardId'>;
export type NewChunk = Omit<SourceChunkData, 'id' | 'sourceId'>;

export interface IWhiteboardRepository {
  create(
    scope: BoardScope,
    input: { title: string; folder: string | null },
  ): Promise<WhiteboardData>;
  list(scope: BoardScope): Promise<WhiteboardData[]>;
  count(scope: BoardScope): Promise<number>;
  find(scope: BoardScope, id: string): Promise<WhiteboardData | null>;
  update(
    scope: BoardScope,
    id: string,
    patch: {
      title?: string | undefined;
      folder?: string | null | undefined;
      paper?: Paper | undefined;
      block?: AiBlock | null | undefined;
      stoppedAt?: Date;
    },
  ): Promise<WhiteboardData | null>;
  /** The board with its pages, shapes, sources and their text, hard-deleted. */
  delete(scope: BoardScope, id: string): Promise<boolean>;

  pages(scope: BoardScope, boardId: string): Promise<WhiteboardPageData[]>;
  addPages(scope: BoardScope, boardId: string, pages: readonly NewPage[]): Promise<number>;
  /** Puts `page` at its `order`, moving every later page down by one. */
  insertPage(scope: BoardScope, boardId: string, page: NewPage): Promise<number>;
  deletePage(scope: BoardScope, boardId: string, pageId: string): Promise<boolean>;

  objects(scope: BoardScope, boardId: string): Promise<WhiteboardObjectData[]>;
  /** Changed after `rev`, plus anything written in the last seconds (a slower, lower revision). */
  objectsSince(scope: BoardScope, boardId: string, rev: number): Promise<WhiteboardObjectData[]>;
  /** Writes shapes and erases ids under one new revision, which it answers. */
  writeObjects(
    scope: BoardScope,
    boardId: string,
    author: ShapeAuthor,
    change: { upsert: readonly { pageId: string; shape: Shape }[]; remove: readonly string[] },
  ): Promise<number>;

  sources(scope: BoardScope, boardId: string): Promise<WhiteboardSourceData[]>;
  addSource(
    scope: BoardScope,
    boardId: string,
    source: { id: string; title: string; kind: 'pdf' | 'notability' },
    chunks: readonly NewChunk[],
  ): Promise<WhiteboardSourceData>;
  deleteSource(scope: BoardScope, boardId: string, sourceId: string): Promise<boolean>;
  chunksByExercise(
    scope: BoardScope,
    boardId: string,
    from: number,
    to: number,
  ): Promise<SourceChunkData[]>;
  chunksByPage(scope: BoardScope, sourceId: string, page: number): Promise<SourceChunkData[]>;
  searchChunks(
    scope: BoardScope,
    boardId: string,
    text: string,
    limit: number,
  ): Promise<SourceChunkData[]>;

  /** A membership ended. Answers the S3 keys its pages used. */
  deleteForMember(workspaceId: string, ownerUserId: string): Promise<void>;
  deleteForWorkspace(workspaceId: string): Promise<void>;
}

export const WHITEBOARD_TABLE_NAME = 'Whiteboards';
export const WHITEBOARD_PAGE_TABLE_NAME = 'WhiteboardPages';
export const WHITEBOARD_OBJECT_TABLE_NAME = 'WhiteboardObjects';
export const WHITEBOARD_SOURCE_TABLE_NAME = 'WhiteboardSources';
export const WHITEBOARD_CHUNK_TABLE_NAME = 'WhiteboardChunks';
