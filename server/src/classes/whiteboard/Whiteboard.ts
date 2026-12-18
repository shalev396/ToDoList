/**
 * A member's whiteboard: pages they write on, and the tutor or an agent draws on. Private to its
 * owner: every read and write names them, so someone else's board is not found (404), for other
 * members, owners of the workspace and their agents alike.
 */
import { randomUUID } from 'node:crypto';

import { S3_PREFIXES } from '../../../infra/lib/constants.js';
import { AppError } from '../../errors/AppError.js';
import { NotFoundError } from '../../errors/NotFoundError.js';
import { ValidationError } from '../../errors/ValidationError.js';
import type {
  BoardScope,
  SourceChunkData,
  WhiteboardData,
  WhiteboardObjectData,
  WhiteboardPageData,
} from '../../models/definitions/Whiteboard.js';
import { getWhiteboardRepository } from '../../models/index.js';
import {
  BOARDS_MAX,
  PAGE_HEIGHT,
  PAGE_HEIGHT_MAX,
  PAGE_WIDTH,
  PAGES_MAX,
  fitInBlock,
  isInside,
  shapeBox,
  type AiBlock,
  type DrawShape,
  type Paper,
  type Shape,
  type ShapeAuthor,
  type WhiteboardChanges,
  type WhiteboardDetail,
  type WhiteboardSourceView,
  type WhiteboardView,
} from '../../types/whiteboards.js';
import {
  createPresignedUpload,
  deleteBoardPictures,
  getPresignedDownloadUrl,
  listObjectsInPrefix,
  type PresignedUpload,
} from '../../utils/s3Util.js';
import type { Caller } from '../base/Caller.js';
import { noteChunks } from './noteLayout.js';
import { chunksOf, exercisesIn } from './sourceText.js';

const PICTURE_TTL_SECONDS = 3600;
const PICTURE_MAX_BYTES = 4 * 1024 * 1024;
const LIVE_MS = 60_000;
/** Most text one question brings with it. */
const RELEVANT_CHARS = 8000;

export interface ImportedPage {
  imageKey: string;
  /** The picture's own size: the page takes its proportions. */
  width: number;
  height: number;
  text: string;
}

const scopeOf = (caller: Caller): BoardScope => ({
  workspaceId: caller.workspaceId,
  ownerUserId: caller.userId,
});

const prefixOf = (scope: BoardScope, boardId?: string): string =>
  `${S3_PREFIXES.boards}/${scope.workspaceId}/${scope.ownerUserId}/${boardId === undefined ? '' : `${boardId}/`}`;

async function deletePictures(prefix: string): Promise<void> {
  const keys = await listObjectsInPrefix(prefix);
  await deleteBoardPictures(keys);
}

/** Lambda answers with 6 MB at most. One write is at most 4 MB, so a revision always fits. */
const ANSWER_BYTES = 4_500_000;

/** As many whole revisions after `since` as one answer takes; what came late only if it fits too. */
function whatFits(
  found: readonly WhiteboardObjectData[],
  since: number,
): { objects: WhiteboardObjectData[]; rev: number; more: boolean } {
  const bytes = (object: WhiteboardObjectData): number => Buffer.byteLength(JSON.stringify(object));
  const fresh = found.filter(({ rev }) => rev > since);
  const objects: WhiteboardObjectData[] = [];
  let size = 0;
  let last = since;
  for (let i = 0; i < fresh.length; ) {
    const rev = fresh[i]?.rev ?? 0;
    const group = fresh.slice(i).filter((object) => object.rev === rev);
    const more = group.reduce((sum, object) => sum + bytes(object), 0);
    if (objects.length > 0 && size + more > ANSWER_BYTES) return { objects, rev: last, more: true };
    objects.push(...group);
    size += more;
    last = rev;
    i += group.length;
  }
  const late = found.filter(({ rev }) => rev <= since);
  size += late.reduce((sum, object) => sum + bytes(object), 0);
  return { objects: size > ANSWER_BYTES ? objects : [...late, ...objects], rev: last, more: false };
}

export class Whiteboard {
  readonly #scope: BoardScope;
  readonly #data: WhiteboardData;

  private constructor(scope: BoardScope, data: WhiteboardData) {
    this.#scope = scope;
    this.#data = data;
  }

  // ─── Finding ──────────────────────────────────────────────────────────────

  static async list(caller: Caller): Promise<Whiteboard[]> {
    const scope = scopeOf(caller);
    const rows = await (await getWhiteboardRepository()).list(scope);
    return rows.map((row) => new Whiteboard(scope, row));
  }

  static async find(caller: Caller, id: string): Promise<Whiteboard> {
    const scope = scopeOf(caller);
    const row = await (await getWhiteboardRepository()).find(scope, id);
    if (row === null) throw new NotFoundError();
    return new Whiteboard(scope, row);
  }

  /** A new board with one blank page. */
  static async create(
    caller: Caller,
    input: { title: string; folder?: string | null | undefined },
  ): Promise<Whiteboard> {
    const scope = scopeOf(caller);
    const boards = await getWhiteboardRepository();
    if ((await boards.count(scope)) >= BOARDS_MAX) {
      throw new AppError(409, `You can have at most ${String(BOARDS_MAX)} whiteboards`);
    }
    const board = new Whiteboard(
      scope,
      await boards.create(scope, { title: input.title, folder: input.folder ?? null }),
    );
    await board.addBlankPage();
    return Whiteboard.find(caller, board.id);
  }

  get id(): string {
    return this.#data.id;
  }

  get title(): string {
    return this.#data.title;
  }

  toView(): WhiteboardView {
    const { id, title, folder, pageCount, paper, block, createdAt, updatedAt } = this.#data;
    return { id, title, folder, pageCount, paper, block, createdAt, updatedAt };
  }

  async detail(): Promise<WhiteboardDetail> {
    const boards = await getWhiteboardRepository();
    const [pages, objects, sources] = await Promise.all([
      boards.pages(this.#scope, this.id),
      boards.objects(this.#scope, this.id),
      this.sources(),
    ]);
    const first = whatFits(objects, 0);
    return {
      ...this.toView(),
      // What doesn't fit is asked for as changes since this revision.
      rev: first.more ? first.rev : this.#data.rev,
      pages: await Promise.all(
        pages.map(async ({ id, order, width, height, backgroundKey }) => ({
          id,
          order,
          width,
          height,
          backgroundUrl:
            backgroundKey === null
              ? null
              : await getPresignedDownloadUrl(backgroundKey, PICTURE_TTL_SECONDS),
        })),
      ),
      objects: first.objects,
      sources,
    };
  }

  async pages(): Promise<WhiteboardPageData[]> {
    return (await getWhiteboardRepository()).pages(this.#scope, this.id);
  }

  async objects(): Promise<WhiteboardObjectData[]> {
    return (await getWhiteboardRepository()).objects(this.#scope, this.id);
  }

  /** What changed after revision `since`. */
  async changes(since: number, now: Date = new Date()): Promise<WhiteboardChanges> {
    const { rev, pageCount, drawnAt, updatedAt } = this.#data;
    // A write takes its revision first and its shapes land after: for a while after the last one,
    // shapes of a revision already told may still be arriving.
    const quiet = rev <= since && now.getTime() - updatedAt.getTime() > LIVE_MS;
    const found = quiet
      ? []
      : await (await getWhiteboardRepository()).objectsSince(this.#scope, this.id, since);
    const { objects, more, rev: told } = whatFits(found, since);
    return {
      rev: more ? told : rev,
      pageCount,
      objects,
      more,
      live: drawnAt !== null && now.getTime() - drawnAt.getTime() < LIVE_MS,
    };
  }

  // ─── Changing ─────────────────────────────────────────────────────────────

  async update(patch: {
    title?: string | undefined;
    folder?: string | null | undefined;
    paper?: Paper | undefined;
    block?: AiBlock | null | undefined;
  }): Promise<Whiteboard> {
    const { block } = patch;
    if (
      block !== null &&
      block !== undefined &&
      !(await this.pages()).some(({ id }) => id === block.pageId)
    ) {
      throw new ValidationError('block.pageId: not a page of this whiteboard');
    }
    const row = await (await getWhiteboardRepository()).update(this.#scope, this.id, patch);
    if (row === null) throw new NotFoundError();
    return new Whiteboard(this.#scope, row);
  }

  async delete(): Promise<void> {
    await (await getWhiteboardRepository()).delete(this.#scope, this.id);
    await deletePictures(prefixOf(this.#scope, this.id));
  }

  /** A blank page. With `afterPageId`, it follows that page, so a document at the end is not in the way. */
  async addBlankPage(afterPageId?: string): Promise<string> {
    const id = randomUUID();
    const blank = {
      id,
      width: PAGE_WIDTH,
      height: PAGE_HEIGHT,
      backgroundKey: null,
      sourceId: null,
      sourcePage: null,
    };
    const held = await this.pages();
    if (held.length >= PAGES_MAX) {
      throw new AppError(409, `A whiteboard can have at most ${String(PAGES_MAX)} pages`);
    }
    const after =
      afterPageId === undefined ? undefined : held.find((page) => page.id === afterPageId);
    if (after === undefined) {
      await this.#addPages([blank]);
      return id;
    }
    await (
      await getWhiteboardRepository()
    ).insertPage(this.#scope, this.id, { ...blank, order: after.order + 1 });
    return id;
  }

  async deletePage(pageId: string): Promise<void> {
    const pages = await this.pages();
    const page = pages.find(({ id }) => id === pageId);
    if (page === undefined) throw new NotFoundError();
    if (pages.length === 1) throw new AppError(409, 'A whiteboard keeps at least one page');
    await (await getWhiteboardRepository()).deletePage(this.#scope, this.id, pageId);
    if (page.backgroundKey !== null) await deleteBoardPictures([page.backgroundKey]);
  }

  async #addPages(
    pages: readonly Omit<WhiteboardPageData, keyof BoardScope | 'boardId' | 'order'>[],
  ): Promise<void> {
    const held = await this.pages();
    if (held.length + pages.length > PAGES_MAX) {
      throw new AppError(409, `A whiteboard can have at most ${String(PAGES_MAX)} pages`);
    }
    const last = held.at(-1)?.order ?? 0;
    await (
      await getWhiteboardRepository()
    ).addPages(
      this.#scope,
      this.id,
      pages.map((page, index) => ({ ...page, order: last + index + 1 })),
    );
  }

  /** Where the tutor and agents may draw; null: anywhere. */
  get block(): AiBlock | null {
    return this.#data.block;
  }

  /** What the tutor or an agent asked to draw, as it may be: null when it is outside the block. */
  allowed(pageId: string, shape: DrawShape): DrawShape | null {
    const { block } = this.#data;
    if (block === null) return shape;
    return pageId === block.pageId ? fitInBlock(shape, block) : null;
  }

  /** The ids the tutor or an agent may erase: not the member's own, and none outside the block. */
  async erasable(): Promise<Set<string>> {
    const { block } = this.#data;
    return new Set(
      (await this.objects())
        .filter(
          ({ author, pageId, shape }) =>
            author !== 'user' &&
            shape !== null &&
            (block === null || (pageId === block.pageId && isInside(shapeBox(shape), block))),
        )
        .map(({ id }) => id),
    );
  }

  /**
   * Draws shapes and erases ids, at once: the new revision. A shape with an id the board already
   * has replaces it. A page that is not the board's is a 400.
   */
  async write(
    author: ShapeAuthor,
    change: {
      upsert?: readonly { pageId: string; shape: Shape }[];
      remove?: readonly string[];
    },
  ): Promise<number> {
    const upsert = change.upsert ?? [];
    const remove = change.remove ?? [];
    if (upsert.length === 0 && remove.length === 0) return this.#data.rev;
    if (upsert.length > 0) {
      const pages = new Set((await this.pages()).map(({ id }) => id));
      if (upsert.some(({ pageId }) => !pages.has(pageId))) {
        throw new ValidationError('pageId: not a page of this whiteboard');
      }
    }
    const boards = await getWhiteboardRepository();
    return boards.writeObjects(this.#scope, this.id, author, { upsert, remove });
  }

  /** The member pressed Stop: the tutor's turn ends at its next look (TutorTurn). */
  async stop(now: Date = new Date()): Promise<void> {
    await (await getWhiteboardRepository()).update(this.#scope, this.id, { stoppedAt: now });
  }

  async stoppedSince(start: Date): Promise<boolean> {
    const row = await (await getWhiteboardRepository()).find(this.#scope, this.id);
    return row === null || (row.stoppedAt !== null && row.stoppedAt >= start);
  }

  // ─── Documents ────────────────────────────────────────────────────────────

  /** Upload forms for the pictures of an imported document's pages. */
  async pictureUploads(
    count: number,
    mimeType: 'image/webp' | 'image/jpeg' | 'image/png',
  ): Promise<(PresignedUpload & { key: string })[]> {
    const folder = prefixOf(this.#scope, this.id);
    return Promise.all(
      Array.from({ length: count }, async () => {
        const key = `${folder}${randomUUID()}.${mimeType.slice('image/'.length)}`;
        const upload = await createPresignedUpload({
          s3Key: key,
          mimeType,
          maxBytes: PICTURE_MAX_BYTES,
          expiresInSeconds: 900,
        });
        return { ...upload, key };
      }),
    );
  }

  /**
   * A document the browser read once: its pages to write on, and its text for the tutor.
   * `afterPageId` puts it behind the page on screen. Appending always left it after the blank
   * pages the notebook adds as you scroll, so a photo landed in the wrong place.
   */
  async importPdf(
    title: string,
    pages: readonly ImportedPage[],
    afterPageId?: string,
  ): Promise<WhiteboardSourceView> {
    const folder = prefixOf(this.#scope, this.id);
    if (pages.some(({ imageKey }) => !imageKey.startsWith(folder) || imageKey.includes('..'))) {
      throw new ValidationError('imageKey: not an upload of this whiteboard');
    }
    const id = randomUUID();
    const made = pages.map(({ imageKey, width, height }, index) => ({
      id: randomUUID(),
      width: PAGE_WIDTH,
      height: Math.min(Math.round((PAGE_WIDTH * height) / width), PAGE_HEIGHT_MAX),
      backgroundKey: imageKey,
      sourceId: id,
      sourcePage: index + 1,
    }));
    const held = await this.pages();
    const after =
      afterPageId === undefined ? undefined : held.find((page) => page.id === afterPageId);
    if (after === undefined) {
      await this.#addPages(made);
    } else if (held.length + made.length > PAGES_MAX) {
      throw new AppError(409, `A whiteboard can have at most ${String(PAGES_MAX)} pages`);
    } else {
      const boards = await getWhiteboardRepository();
      for (const [index, page] of made.entries()) {
        await boards.insertPage(this.#scope, this.id, { ...page, order: after.order + 1 + index });
      }
    }
    const texts = pages.map(({ text }, index) => ({ page: index + 1, text }));
    return this.#addSource({ id, title, kind: 'pdf' }, texts);
  }

  /** Text only (a Notability note or transcript): something for the tutor to read. */
  async importText(title: string, text: string): Promise<WhiteboardSourceView> {
    return this.#addSource({ id: randomUUID(), title, kind: 'notability' }, [{ page: 1, text }]);
  }

  /**
   * A note that arrived as text, with no pages of its own: written onto the board so opening it
   * is the note, not a title over a blank page. The full text stays in the source. Capped so a
   * very long note cannot fill every page the board allows.
   */
  async layOutNote(text: string): Promise<void> {
    const notes = noteChunks(text);
    if (notes.length === 0) return;
    const held = await this.pages();
    const drawn = await this.objects();
    let pageId = held[0]?.id;
    if (pageId === undefined) return;
    const busy =
      held[0]?.backgroundKey !== null ||
      drawn.some((object) => object.pageId === pageId && object.shape !== null);
    if (busy) {
      try {
        pageId = await this.addBlankPage();
      } catch {
        return;
      }
    }
    let y = 80;
    let used = 1;
    let batch: { pageId: string; shape: Shape }[] = [];
    const flush = async (): Promise<void> => {
      if (batch.length === 0) return;
      await this.write('user', { upsert: batch });
      batch = [];
    };
    for (const note of notes) {
      if (used > 60) break;
      let shape: Shape = {
        op: 'write',
        id: randomUUID(),
        x: 80,
        y,
        text: note,
        size: 36,
        color: 'ink',
      };
      if (y > 80 && y + shapeBox(shape).h > PAGE_HEIGHT - 40) {
        await flush();
        if (used >= 60) break;
        try {
          pageId = await this.addBlankPage(pageId);
        } catch {
          break;
        }
        used += 1;
        y = 80;
        shape = { ...shape, y };
      }
      batch.push({ pageId, shape });
      y += shapeBox(shape).h + 28;
      if (batch.length >= 40) await flush();
    }
    await flush();
  }

  async #addSource(
    source: { id: string; title: string; kind: 'pdf' | 'notability' },
    texts: readonly { page: number; text: string }[],
  ): Promise<WhiteboardSourceView> {
    const boards = await getWhiteboardRepository();
    const row = await boards.addSource(this.#scope, this.id, source, chunksOf(texts));
    return { id: row.id, title: row.title, kind: row.kind, createdAt: row.createdAt };
  }

  async sources(): Promise<WhiteboardSourceView[]> {
    const rows = await (await getWhiteboardRepository()).sources(this.#scope, this.id);
    return rows.map(({ id, title, kind, createdAt }) => ({ id, title, kind, createdAt }));
  }

  async deleteSource(sourceId: string): Promise<void> {
    const boards = await getWhiteboardRepository();
    if (!(await boards.deleteSource(this.#scope, this.id, sourceId))) throw new NotFoundError();
  }

  /**
   * The parts of the board's documents a question is about: the exercises it names, else the text
   * of the page being written on, then the best matches of its words. Cut to RELEVANT_CHARS.
   */
  async findRelevant(question: string, pageId?: string): Promise<SourceChunkData[]> {
    const boards = await getWhiteboardRepository();
    const found: SourceChunkData[] = [];
    const named = exercisesIn(question);
    if (named !== null) {
      found.push(...(await boards.chunksByExercise(this.#scope, this.id, named.from, named.to)));
    }
    if (found.length === 0 && pageId !== undefined) {
      const page = (await this.pages()).find(({ id }) => id === pageId);
      if (typeof page?.sourceId === 'string' && page.sourcePage !== null) {
        found.push(...(await boards.chunksByPage(this.#scope, page.sourceId, page.sourcePage)));
      }
    }
    if (named === null || found.length === 0) {
      // Quotes and minus signs are operators of a text search: the words alone are wanted.
      const words = question.replace(/["'\\-]/g, ' ').trim();
      if (words !== '') found.push(...(await boards.searchChunks(this.#scope, this.id, words, 6)));
    }
    const kept = new Map<string, SourceChunkData>();
    let size = 0;
    for (const chunk of found) {
      if (kept.has(chunk.id)) continue;
      size += chunk.text.length;
      if (size > RELEVANT_CHARS && kept.size > 0) break;
      kept.set(chunk.id, chunk);
    }
    return [...kept.values()];
  }

  // ─── Endings ──────────────────────────────────────────────────────────────

  /** A membership ended: the member's boards and their pictures go. */
  static async forgetMember(workspaceId: string, userId: string): Promise<void> {
    await (await getWhiteboardRepository()).deleteForMember(workspaceId, userId);
    await deletePictures(prefixOf({ workspaceId, ownerUserId: userId }));
  }

  static async forgetWorkspace(workspaceId: string): Promise<void> {
    await (await getWhiteboardRepository()).deleteForWorkspace(workspaceId);
    await deletePictures(`${S3_PREFIXES.boards}/${workspaceId}/`);
  }
}
