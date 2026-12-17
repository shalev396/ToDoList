import type { Request, RequestHandler, Response } from 'express';

import { Whiteboard } from '../classes/whiteboard/Whiteboard.js';
import {
  ChangesQuery,
  CreateWhiteboardBody,
  ImportPdfBody,
  PictureUploadsBody,
  UpdateWhiteboardBody,
  WriteShapesBody,
} from '../services/whiteboardSchemas.js';
import type { WorkspaceRequest } from '../types/express.js';
import { parseOr400, routeParam } from '../utils/validation.js';

const boardOf = (req: Request): Promise<Whiteboard> =>
  Whiteboard.find((req as WorkspaceRequest).caller, routeParam(req, 'bid'));

/** A handler given the board the path names (404 when it is not the caller's). */
function onBoard(
  run: (board: Whiteboard, req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return async (req, res): Promise<void> => {
    await run(await boardOf(req), req, res);
  };
}

const list: RequestHandler = async (req, res): Promise<void> => {
  const boards = await Whiteboard.list((req as WorkspaceRequest).caller);
  res.success(boards.map((board) => board.toView()));
};

const create: RequestHandler = async (req, res): Promise<void> => {
  const body = parseOr400(CreateWhiteboardBody, req.body);
  const board = await Whiteboard.create((req as WorkspaceRequest).caller, body);
  res.success(await board.detail(), 201);
};

const get = onBoard(async (board, _req, res) => {
  res.success(await board.detail());
});

const update = onBoard(async (board, req, res) => {
  res.success((await board.update(parseOr400(UpdateWhiteboardBody, req.body))).toView());
});

const remove = onBoard(async (board, _req, res) => {
  await board.delete();
  res.success({ ok: true });
});

const changes = onBoard(async (board, req, res) => {
  res.success(await board.changes(parseOr400(ChangesQuery, req.query).since));
});

const write = onBoard(async (board, req, res) => {
  res.success({ rev: await board.write('user', parseOr400(WriteShapesBody, req.body)) });
});

const addPage = onBoard(async (board, _req, res) => {
  res.success({ id: await board.addBlankPage() }, 201);
});

const removePage = onBoard(async (board, req, res) => {
  await board.deletePage(routeParam(req, 'pid'));
  res.success({ ok: true });
});

const uploads = onBoard(async (board, req, res) => {
  const { count, mimeType } = parseOr400(PictureUploadsBody, req.body);
  res.success(await board.pictureUploads(count, mimeType));
});

const importPdf = onBoard(async (board, req, res) => {
  const { title, pages, after } = parseOr400(ImportPdfBody, req.body);
  res.success(await board.importPdf(title, pages, after), 201);
});

const removeSource = onBoard(async (board, req, res) => {
  await board.deleteSource(routeParam(req, 'sid'));
  res.success({ ok: true });
});

const stop = onBoard(async (board, _req, res) => {
  await board.stop();
  res.success({ ok: true });
});

export const WhiteboardsController = {
  list,
  create,
  get,
  update,
  remove,
  changes,
  write,
  addPage,
  removePage,
  uploads,
  importPdf,
  removeSource,
  stop,
};
