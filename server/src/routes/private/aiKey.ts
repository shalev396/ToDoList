import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { AiKey } from '../../classes/ai/AiKey.js';
import { requireWorkspace } from '../../middlewares/requireWorkspace.js';
import { TUTOR_MODEL_IDS } from '../../types/ai.js';
import type { WorkspaceRequest } from '../../types/express.js';
import { parseOr400 } from '../../utils/validation.js';

/**
 * A member's own OpenRouter key (classes/ai/AiKey.ts). Every answer is AiKeyStatus: whether there
 * is one, its name and model. No route answers the key or any part of it.
 */
const router = Router();
const PATH = '/workspaces/:wid/ai-key';
const member = requireWorkspace('viewer');

const Model = z.enum(TUTOR_MODEL_IDS);
const SaveBody = z.strictObject({
  key: z
    .string()
    .trim()
    .regex(/^sk-or-[A-Za-z0-9_-]{16,200}$/, 'an OpenRouter key starts with sk-or-'),
  name: z.string().trim().min(1).max(60),
  model: Model,
});
const ModelBody = z.strictObject({ model: Model });

const caller = (req: unknown): WorkspaceRequest['caller'] => (req as WorkspaceRequest).caller;

const get: RequestHandler = async (req, res) => {
  res.success(await AiKey.status(caller(req)));
};
const save: RequestHandler = async (req, res) => {
  res.success(await AiKey.save(caller(req), parseOr400(SaveBody, req.body)));
};
const setModel: RequestHandler = async (req, res) => {
  res.success(await AiKey.setModel(caller(req), parseOr400(ModelBody, req.body).model));
};
const remove: RequestHandler = async (req, res) => {
  await AiKey.remove(caller(req));
  res.success(await AiKey.status(caller(req)));
};

router.get(PATH, member, get);
router.put(PATH, member, save);
router.patch(PATH, member, setModel);
router.delete(PATH, member, remove);

export { router as aiKeyRouter };
