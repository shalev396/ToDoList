/** Request shapes of the whiteboard routes (zod 4). Strict: an unknown key is a 400. */
import { z } from 'zod';

import {
  AiBlockSchema,
  PAGES_MAX,
  PAPERS,
  SHAPES_PER_WRITE,
  ShapeId,
  ShapeSchema,
} from '../types/whiteboards.js';

const Id = z.string().min(1).max(100);
const Title = z.string().trim().min(1).max(200);
const Folder = z.string().trim().min(1).max(100).nullable();

export const CreateWhiteboardBody = z.strictObject({ title: Title, folder: Folder.optional() });

export const UpdateWhiteboardBody = z
  .strictObject({
    title: Title.optional(),
    folder: Folder.optional(),
    paper: z.enum(PAPERS).optional(),
    block: AiBlockSchema.nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'At least one change is required');

export const ChangesQuery = z.object({ since: z.coerce.number().int().min(0).default(0) });

export const WriteShapesBody = z.strictObject({
  upsert: z
    .array(z.strictObject({ pageId: Id, shape: ShapeSchema }))
    .max(SHAPES_PER_WRITE)
    .default([]),
  remove: z.array(ShapeId).max(1000).default([]),
});

export const PictureUploadsBody = z.strictObject({
  count: z.number().int().min(1).max(PAGES_MAX),
  mimeType: z.enum(['image/webp', 'image/jpeg', 'image/png']),
});

export const ImportPdfBody = z.strictObject({
  title: Title,
  /** The page this document follows. Absent: it goes at the end. */
  after: z.string().min(1).max(100).optional(),
  pages: z
    .array(
      z.strictObject({
        imageKey: z.string().min(1).max(500),
        width: z.number().positive().max(20_000),
        height: z.number().positive().max(20_000),
        text: z.string().max(40_000),
      }),
    )
    .min(1)
    .max(PAGES_MAX),
});
