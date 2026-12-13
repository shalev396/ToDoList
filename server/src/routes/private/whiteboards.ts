import { Router } from 'express';

import { WhiteboardsController } from '../../controllers/whiteboards.js';
import { requireWorkspace } from '../../middlewares/requireWorkspace.js';

/**
 * Whiteboards (classes/whiteboard/Whiteboard.ts): a member's own notebooks. Any member has them,
 * a viewer too (they are theirs, not the workspace's); anyone else's is a 404.
 */
const router = Router();
const BASE = '/workspaces/:wid/whiteboards';
const member = requireWorkspace('viewer');

/** WhiteboardView[], the last changed first. */
router.get(BASE, member, WhiteboardsController.list);
/** 201 with the WhiteboardDetail: one blank page. 409 at the cap. */
router.post(BASE, member, WhiteboardsController.create);
/** WhiteboardDetail: pages (with hour-long picture links), shapes and documents. */
router.get(`${BASE}/:bid`, member, WhiteboardsController.get);
router.patch(`${BASE}/:bid`, member, WhiteboardsController.update);
/** Deleted for good, with its pictures and documents. */
router.delete(`${BASE}/:bid`, member, WhiteboardsController.remove);
/** WhiteboardChanges after `?since=<rev>`. */
router.get(`${BASE}/:bid/changes`, member, WhiteboardsController.changes);
/** Draws and erases: `{ rev }`. */
router.post(`${BASE}/:bid/shapes`, member, WhiteboardsController.write);
/** 201 `{ id }`: a blank page at the end. */
router.post(`${BASE}/:bid/pages`, member, WhiteboardsController.addPage);
router.delete(`${BASE}/:bid/pages/:pid`, member, WhiteboardsController.removePage);
/** Upload forms for page pictures (send each like POST /uploads/presign's). */
router.post(`${BASE}/:bid/uploads`, member, WhiteboardsController.uploads);
/** 201 with the document: the browser read the PDF and uploaded its pages' pictures. */
router.post(`${BASE}/:bid/import`, member, WhiteboardsController.importPdf);
router.delete(`${BASE}/:bid/sources/:sid`, member, WhiteboardsController.removeSource);
/** Ends the tutor's turn. */
router.post(`${BASE}/:bid/stop`, member, WhiteboardsController.stop);

export { router as whiteboardsRouter };
