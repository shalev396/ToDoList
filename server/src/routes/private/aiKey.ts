import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { AiKey } from '../../classes/ai/AiKey.js';
import { listModels } from '../../classes/ai/openRouter.js';
import { requireWorkspace } from '../../middlewares/requireWorkspace.js';
import { MODEL_ID, REASONING_EFFORTS } from '../../types/ai.js';
import type { WorkspaceRequest } from '../../types/express.js';
import { parseOr400 } from '../../utils/validation.js';

/**
 * A member's own OpenRouter key (classes/ai/AiKey.ts). Every answer is AiKeyStatus: whether there
 * is one, its name, model and how hard it thinks. No route answers the key or any part of it.
 * The model list is OpenRouter's public catalog.
 */
const router = Router();
const PATH = '/workspaces/:wid/ai-key';
const member = requireWorkspace('viewer');

const Model = z.string().regex(MODEL_ID, 'an OpenRouter model id');
const Effort = z.enum(REASONING_EFFORTS);
const SaveBody = z.strictObject({
  key: z
    .string()
    .trim()
    .regex(/^sk-or-[A-Za-z0-9_-]{16,200}$/, 'an OpenRouter key starts with sk-or-'),
  name: z.string().trim().min(1).max(60),
  model: Model,
  effort: Effort.optional(),
});
const ChoiceBody = z
  .strictObject({ model: Model.optional(), effort: Effort.optional() })
  .refine((choice) => choice.model !== undefined || choice.effort !== undefined, {
    message: 'model or effort',
  });

const caller = (req: unknown): WorkspaceRequest['caller'] => (req as WorkspaceRequest).caller;

const get: RequestHandler = async (req, res) => {
  res.success(await AiKey.status(caller(req)));
};
const save: RequestHandler = async (req, res) => {
  const body = parseOr400(SaveBody, req.body);
  res.success(
    await AiKey.save(caller(req), {
      key: body.key,
      name: body.name,
      model: body.model,
      ...(body.effort === undefined ? {} : { effort: body.effort }),
    }),
  );
};
const setChoice: RequestHandler = async (req, res) => {
  const choice = parseOr400(ChoiceBody, req.body);
  res.success(
    await AiKey.setChoice(caller(req), {
      ...(choice.model === undefined ? {} : { model: choice.model }),
      ...(choice.effort === undefined ? {} : { effort: choice.effort }),
    }),
  );
};
const remove: RequestHandler = async (req, res) => {
  await AiKey.remove(caller(req));
  res.success(await AiKey.status(caller(req)));
};

/** A search of the public catalog. `id` is the model already chosen, so its reasoning flag comes too. */
const search: RequestHandler = async (req, res) => {
  const rawQuery = req.query['q'];
  const rawId = req.query['id'];
  const query = typeof rawQuery === 'string' ? rawQuery.trim().toLowerCase().slice(0, 80) : '';
  const id = typeof rawId === 'string' ? rawId.slice(0, 160) : '';
  const models = await listModels();
  const matched =
    query === ''
      ? models
      : models.filter(
          (model) =>
            model.id.toLowerCase().includes(query) || model.name.toLowerCase().includes(query),
        );
  const listed = matched.slice(0, 40);
  const current = models.find((model) => model.id === id) ?? null;
  if (current !== null && !listed.some((model) => model.id === current.id)) listed.unshift(current);
  res.success({ models: listed });
};

router.get(PATH, member, get);
router.put(PATH, member, save);
router.patch(PATH, member, setChoice);
router.delete(PATH, member, remove);
router.get('/workspaces/:wid/ai-models', member, search);

export { router as aiKeyRouter };
