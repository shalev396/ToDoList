import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';

import {
  WHITEBOARD_CHUNK_TABLE_NAME,
  WHITEBOARD_OBJECT_TABLE_NAME,
  WHITEBOARD_PAGE_TABLE_NAME,
  WHITEBOARD_SOURCE_TABLE_NAME,
  WHITEBOARD_TABLE_NAME,
  type BoardScope,
  type IWhiteboardRepository,
  type SourceChunkData,
  type WhiteboardData,
  type WhiteboardObjectData,
  type WhiteboardPageData,
  type WhiteboardSourceData,
} from '../definitions/Whiteboard.js';
import { SHAPE_AUTHORS } from '../../types/whiteboards.js';
import { uuidIdField } from './common.js';

type Stored<T> = Omit<T, 'id'> & { _id: string };
type ObjectFields = BoardScope & {
  _id: string;
  boardId: string;
  shapeId: string;
  /** Its place in the write that drew it: later ones lie on top. */
  seq: number;
  updatedAt: Date;
} & Omit<WhiteboardObjectData, 'id'>;
type ChunkFields = BoardScope & { boardId: string } & Stored<SourceChunkData>;

/** A write of revision 6 can land before revision 5's: a read goes this far back in time too. */
const OVERLAP_MS = 5000;

const scopeFields = {
  workspaceId: { type: String, required: true },
  ownerUserId: { type: String, required: true },
};

const boardSchema = new mongoose.Schema<Stored<WhiteboardData>>(
  {
    _id: uuidIdField,
    ...scopeFields,
    title: { type: String, required: true },
    folder: { type: String, default: null },
    paper: { type: String, default: 'blank' },
    block: { type: mongoose.Schema.Types.Mixed, default: null },
    rev: { type: Number, default: 0 },
    pageCount: { type: Number, default: 0 },
    drawnAt: { type: Date, default: null },
    stoppedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: WHITEBOARD_TABLE_NAME },
);
boardSchema.index({ workspaceId: 1, ownerUserId: 1, updatedAt: -1 });

const pageSchema = new mongoose.Schema<Stored<WhiteboardPageData>>(
  {
    _id: uuidIdField,
    ...scopeFields,
    boardId: { type: String, required: true },
    order: { type: Number, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    backgroundKey: { type: String, default: null },
    sourceId: { type: String, default: null },
    sourcePage: { type: Number, default: null },
  },
  { collection: WHITEBOARD_PAGE_TABLE_NAME },
);
pageSchema.index({ workspaceId: 1, boardId: 1, order: 1 });

const objectSchema = new mongoose.Schema<ObjectFields>(
  {
    // `<boardId>:<shapeId>`: a shape id is unique in its board, whoever drew it.
    _id: { type: String, required: true },
    ...scopeFields,
    boardId: { type: String, required: true },
    shapeId: { type: String, required: true },
    pageId: { type: String, default: '' },
    author: { type: String, enum: SHAPE_AUTHORS, required: true },
    rev: { type: Number, required: true },
    seq: { type: Number, default: 0 },
    shape: { type: mongoose.Schema.Types.Mixed, default: null },
    updatedAt: { type: Date, required: true },
  },
  { collection: WHITEBOARD_OBJECT_TABLE_NAME, minimize: false },
);
objectSchema.index({ workspaceId: 1, boardId: 1, rev: 1 });
objectSchema.index({ workspaceId: 1, boardId: 1, updatedAt: 1 });

const sourceSchema = new mongoose.Schema<Stored<WhiteboardSourceData>>(
  {
    _id: uuidIdField,
    ...scopeFields,
    boardId: { type: String, required: true },
    title: { type: String, required: true },
    kind: { type: String, enum: ['pdf', 'notability'], required: true },
    createdAt: { type: Date, required: true },
  },
  { collection: WHITEBOARD_SOURCE_TABLE_NAME },
);
sourceSchema.index({ workspaceId: 1, boardId: 1, createdAt: 1 });

const chunkSchema = new mongoose.Schema<ChunkFields>(
  {
    _id: uuidIdField,
    ...scopeFields,
    boardId: { type: String, required: true },
    sourceId: { type: String, required: true },
    page: { type: Number, required: true },
    exercise: { type: Number, default: null },
    order: { type: Number, required: true },
    text: { type: String, required: true },
  },
  { collection: WHITEBOARD_CHUNK_TABLE_NAME },
);
chunkSchema.index({ workspaceId: 1, boardId: 1, exercise: 1 });
chunkSchema.index({ workspaceId: 1, sourceId: 1, page: 1 });
// No stemming or stop words: the text is Hebrew as often as English.
chunkSchema.index({ workspaceId: 1, boardId: 1, text: 'text' }, { default_language: 'none' });

export const WhiteboardMongoModel = mongoose.model('Whiteboard', boardSchema);
export const WhiteboardPageMongoModel = mongoose.model('WhiteboardPage', pageSchema);
export const WhiteboardObjectMongoModel = mongoose.model('WhiteboardObject', objectSchema);
export const WhiteboardSourceMongoModel = mongoose.model('WhiteboardSource', sourceSchema);
export const WhiteboardChunkMongoModel = mongoose.model('WhiteboardChunk', chunkSchema);

/** A board's documents besides itself; every one carries the scope and its board. */
type PartFields = BoardScope & { _id: string; boardId: string };

const PARTS = [
  WhiteboardPageMongoModel,
  WhiteboardObjectMongoModel,
  WhiteboardSourceMongoModel,
  WhiteboardChunkMongoModel,
] as unknown as readonly mongoose.Model<PartFields>[];

/** Only the two scope fields, whatever else the caller's object carries. */
const only = ({ workspaceId, ownerUserId }: BoardScope): BoardScope => ({
  workspaceId,
  ownerUserId,
});

function toBoard(doc: Stored<WhiteboardData>): WhiteboardData {
  return {
    id: doc._id,
    ...only(doc),
    title: doc.title,
    folder: doc.folder ?? null,
    // Boards from before there was a choice have neither.
    paper: (doc as Partial<WhiteboardData>).paper ?? 'blank',
    block: doc.block ?? null,
    rev: doc.rev,
    pageCount: doc.pageCount,
    drawnAt: doc.drawnAt ?? null,
    stoppedAt: doc.stoppedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function toPage(doc: Stored<WhiteboardPageData>): WhiteboardPageData {
  return {
    id: doc._id,
    ...only(doc),
    boardId: doc.boardId,
    order: doc.order,
    width: doc.width,
    height: doc.height,
    backgroundKey: doc.backgroundKey ?? null,
    sourceId: doc.sourceId ?? null,
    sourcePage: doc.sourcePage ?? null,
  };
}

function toObject(doc: ObjectFields): WhiteboardObjectData {
  return {
    id: doc.shapeId,
    pageId: doc.pageId,
    author: doc.author,
    rev: doc.rev,
    shape: doc.shape ?? null,
  };
}

function toSource(doc: Stored<WhiteboardSourceData>): WhiteboardSourceData {
  return {
    id: doc._id,
    ...only(doc),
    boardId: doc.boardId,
    title: doc.title,
    kind: doc.kind,
    createdAt: doc.createdAt,
  };
}

function toChunk(doc: ChunkFields): SourceChunkData {
  return {
    id: doc._id,
    sourceId: doc.sourceId,
    page: doc.page,
    exercise: doc.exercise ?? null,
    order: doc.order,
    text: doc.text,
  };
}

const IN_ORDER = { page: 1, order: 1 } as const;

export const WhiteboardRepository: IWhiteboardRepository = {
  async create(scope, input) {
    const doc = await WhiteboardMongoModel.create({
      ...only(scope),
      title: input.title,
      folder: input.folder,
    });
    return toBoard(doc);
  },

  async list(scope) {
    const docs = await WhiteboardMongoModel.find(only(scope))
      .sort({ updatedAt: -1, _id: 1 })
      .lean<Stored<WhiteboardData>[]>();
    return docs.map(toBoard);
  },

  async count(scope) {
    return WhiteboardMongoModel.countDocuments(only(scope));
  },

  async find(scope, id) {
    const doc = await WhiteboardMongoModel.findOne({ ...only(scope), _id: id }).lean<
      Stored<WhiteboardData>
    >();
    return doc ? toBoard(doc) : null;
  },

  async update(scope, id, patch) {
    const set: Record<string, unknown> = {};
    if (patch.title !== undefined) set['title'] = patch.title;
    if (patch.folder !== undefined) set['folder'] = patch.folder;
    if (patch.paper !== undefined) set['paper'] = patch.paper;
    if (patch.block !== undefined) set['block'] = patch.block;
    if (patch.stoppedAt !== undefined) set['stoppedAt'] = patch.stoppedAt;
    const doc = await WhiteboardMongoModel.findOneAndUpdate(
      { ...only(scope), _id: id },
      { $set: set },
      { returnDocument: 'after' },
    ).lean<Stored<WhiteboardData>>();
    return doc ? toBoard(doc) : null;
  },

  async delete(scope, id) {
    const { deletedCount } = await WhiteboardMongoModel.deleteOne({ ...only(scope), _id: id });
    if (deletedCount === 0) return false;
    for (const model of PARTS) await model.deleteMany({ ...only(scope), boardId: id });
    return true;
  },

  async pages(scope, boardId) {
    const docs = await WhiteboardPageMongoModel.find({ ...only(scope), boardId })
      .sort({ order: 1, _id: 1 })
      .lean<Stored<WhiteboardPageData>[]>();
    return docs.map(toPage);
  },

  async addPages(scope, boardId, pages) {
    await WhiteboardPageMongoModel.insertMany(
      pages.map(({ id, ...page }) => ({ _id: id, ...only(scope), boardId, ...page })),
    );
    const board = await WhiteboardMongoModel.findOneAndUpdate(
      { ...only(scope), _id: boardId },
      { $inc: { rev: 1, pageCount: pages.length } },
      { returnDocument: 'after' },
    ).lean<Stored<WhiteboardData>>();
    return board?.rev ?? 0;
  },

  async insertPage(scope, boardId, page) {
    const { id, ...fields } = page;
    await WhiteboardPageMongoModel.updateMany(
      { ...only(scope), boardId, order: { $gte: page.order } },
      { $inc: { order: 1 } },
    );
    await WhiteboardPageMongoModel.create({ _id: id, ...only(scope), boardId, ...fields });
    const board = await WhiteboardMongoModel.findOneAndUpdate(
      { ...only(scope), _id: boardId },
      { $inc: { rev: 1, pageCount: 1 } },
      { returnDocument: 'after' },
    ).lean<Stored<WhiteboardData>>();
    return board?.rev ?? 0;
  },

  async deletePage(scope, boardId, pageId) {
    const where = { ...only(scope), boardId };
    const { deletedCount } = await WhiteboardPageMongoModel.deleteOne({ ...where, _id: pageId });
    if (deletedCount === 0) return false;
    await WhiteboardObjectMongoModel.deleteMany({ ...where, pageId });
    await WhiteboardMongoModel.updateOne(
      { ...only(scope), _id: boardId },
      { $inc: { rev: 1, pageCount: -1 } },
    );
    return true;
  },

  async objects(scope, boardId) {
    const docs = await WhiteboardObjectMongoModel.find({
      ...only(scope),
      boardId,
      shape: { $ne: null },
    })
      .sort({ rev: 1, seq: 1, _id: 1 })
      .lean<ObjectFields[]>();
    return docs.map(toObject);
  },

  async objectsSince(scope, boardId, rev) {
    const docs = await WhiteboardObjectMongoModel.find({
      ...only(scope),
      boardId,
      $or: [{ rev: { $gt: rev } }, { updatedAt: { $gte: new Date(Date.now() - OVERLAP_MS) } }],
    })
      .sort({ rev: 1, seq: 1, _id: 1 })
      .lean<ObjectFields[]>();
    return docs.map(toObject);
  },

  async writeObjects(scope, boardId, author, { upsert, remove }) {
    const now = new Date();
    const board = await WhiteboardMongoModel.findOneAndUpdate(
      { ...only(scope), _id: boardId },
      { $inc: { rev: 1 }, ...(author === 'user' ? {} : { $set: { drawnAt: now } }) },
      { returnDocument: 'after' },
    ).lean<Stored<WhiteboardData>>();
    if (board === null) return 0;
    const { rev } = board;
    // The scope is in every filter: a shape id another member's board holds can never match.
    await WhiteboardObjectMongoModel.bulkWrite([
      ...upsert.map(({ pageId, shape }, seq) => ({
        updateOne: {
          filter: { _id: `${boardId}:${shape.id}`, ...only(scope), boardId },
          update: {
            $set: { pageId, rev, seq, shape, updatedAt: now },
            $setOnInsert: { shapeId: shape.id, author },
          },
          upsert: true,
        },
      })),
      ...remove.map((id) => ({
        updateOne: {
          filter: { _id: `${boardId}:${id}`, ...only(scope), boardId },
          update: { $set: { rev, shape: null, updatedAt: now } },
        },
      })),
    ]);
    return rev;
  },

  async sources(scope, boardId) {
    const docs = await WhiteboardSourceMongoModel.find({ ...only(scope), boardId })
      .sort({ createdAt: 1 })
      .lean<Stored<WhiteboardSourceData>[]>();
    return docs.map(toSource);
  },

  async addSource(scope, boardId, source, chunks) {
    const createdAt = new Date();
    if (chunks.length > 0) {
      await WhiteboardChunkMongoModel.insertMany(
        chunks.map((chunk) => ({
          _id: randomUUID(),
          ...only(scope),
          boardId,
          sourceId: source.id,
          ...chunk,
        })),
      );
    }
    const doc = await WhiteboardSourceMongoModel.create({
      _id: source.id,
      ...only(scope),
      boardId,
      title: source.title,
      kind: source.kind,
      createdAt,
    });
    return toSource(doc);
  },

  async deleteSource(scope, boardId, sourceId) {
    const where = { ...only(scope), boardId };
    const { deletedCount } = await WhiteboardSourceMongoModel.deleteOne({
      ...where,
      _id: sourceId,
    });
    await WhiteboardChunkMongoModel.deleteMany({ ...where, sourceId });
    return deletedCount > 0;
  },

  async chunksByExercise(scope, boardId, from, to) {
    const docs = await WhiteboardChunkMongoModel.find({
      ...only(scope),
      boardId,
      exercise: { $gte: from, $lte: to },
    })
      .sort(IN_ORDER)
      .limit(40)
      .lean<ChunkFields[]>();
    return docs.map(toChunk);
  },

  async chunksByPage(scope, sourceId, page) {
    const docs = await WhiteboardChunkMongoModel.find({ ...only(scope), sourceId, page })
      .sort(IN_ORDER)
      .limit(40)
      .lean<ChunkFields[]>();
    return docs.map(toChunk);
  },

  async searchChunks(scope, boardId, text, limit) {
    const docs = await WhiteboardChunkMongoModel.find({
      ...only(scope),
      boardId,
      $text: { $search: text },
    })
      .sort({ score: { $meta: 'textScore' } })
      .limit(limit)
      .lean<ChunkFields[]>();
    return docs.map(toChunk);
  },

  async deleteForMember(workspaceId, ownerUserId) {
    await WhiteboardMongoModel.deleteMany({ workspaceId, ownerUserId });
    for (const model of PARTS) await model.deleteMany({ workspaceId, ownerUserId });
  },

  async deleteForWorkspace(workspaceId) {
    await WhiteboardMongoModel.deleteMany({ workspaceId });
    for (const model of PARTS) await model.deleteMany({ workspaceId });
  },
};
