import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { NotabilityLink } from '../../classes/notability/NotabilityLink.js';
import { Whiteboard } from '../../classes/whiteboard/Whiteboard.js';
import { ValidationError } from '../../errors/ValidationError.js';
import { requireWorkspace } from '../../middlewares/requireWorkspace.js';
import { OAUTH_STATE_TTL_MS } from '../../models/definitions/OAuthState.js';
import {
  OAUTH_COOKIE,
  OAUTH_COOKIE_PATH,
  OAUTH_LANGUAGES,
  type OAuthCookieOptions,
} from '../../services/oauth/common.js';
import type { WorkspaceRequest } from '../../types/express.js';
import { parseOr400, routeParam } from '../../utils/validation.js';

/**
 * A member's own Notability (classes/notability/NotabilityLink.ts), read only: connect, search,
 * and put a note's text with a whiteboard for the tutor to read. No route answers a token.
 */
const router = Router();
const PATH = '/workspaces/:wid/notability';
const member = requireWorkspace('viewer');

const StartBody = z.strictObject({ lng: z.enum(OAUTH_LANGUAGES).optional() });
const SearchQuery = z.strictObject({ q: z.string().trim().max(200).optional() });
const AttachBody = z.strictObject({
  noteId: z.string().min(1).max(300),
  title: z.string().trim().min(1).max(200),
});

const caller = (req: unknown): WorkspaceRequest['caller'] => (req as WorkspaceRequest).caller;

const status: RequestHandler = async (req, res) => {
  res.success(await NotabilityLink.status(caller(req)));
};
/** `{authorizeUrl}`, and the browser-binding cookie. */
const start: RequestHandler = async (req, res) => {
  const { lng } = parseOr400(StartBody, req.body ?? {});
  const started = await NotabilityLink.start(caller(req), lng);
  const cookie: OAuthCookieOptions = {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: OAUTH_COOKIE_PATH,
    maxAge: OAUTH_STATE_TTL_MS,
  };
  res.cookie(OAUTH_COOKIE, started.browserNonce, cookie);
  res.set('Cache-Control', 'no-store');
  res.success({ authorizeUrl: started.authorizeUrl });
};
const remove: RequestHandler = async (req, res) => {
  await NotabilityLink.remove(caller(req));
  res.success(await NotabilityLink.status(caller(req)));
};
const search: RequestHandler = async (req, res) => {
  res.success(await NotabilityLink.search(caller(req), parseOr400(SearchQuery, req.query).q ?? ''));
};

/** An attachment the browser can import. A private or huge file is left out. */
async function deliver(file: {
  name: string;
  mime: string;
  body: string;
  kind: 'base64' | 'url';
}): Promise<{ name: string; mime: string; base64: string } | null> {
  const MAX = 1_500_000;
  let raw: Buffer;
  if (file.kind === 'base64') {
    raw = Buffer.from(file.body, 'base64');
  } else {
    let url: URL;
    try {
      url = new URL(file.body);
    } catch {
      return null;
    }
    const host = url.hostname;
    const blocked =
      url.protocol !== 'https:' ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host);
    if (blocked) return null;
    const response = await fetch(file.body, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    raw = Buffer.from(await response.arrayBuffer());
  }
  if (raw.length === 0 || raw.length > MAX) return null;
  return { name: file.name.slice(0, 200), mime: file.mime, base64: raw.toString('base64') };
}

const attach: RequestHandler = async (req, res) => {
  const { noteId, title } = parseOr400(AttachBody, req.body);
  const board = await Whiteboard.find(caller(req), routeParam(req, 'bid'));
  const note = await NotabilityLink.read(caller(req), noteId);
  if (note.text === '' && note.files.length === 0) {
    throw new ValidationError('noteId: this note has no text to read');
  }
  const source = await board.importText(title, note.text === '' ? title : note.text);
  const files = (
    await Promise.all(note.files.slice(0, 8).map((file) => deliver(file).catch(() => null)))
  ).flatMap((file) => file ?? []);
  // Pages of their own are imported by the browser. Text alone would otherwise be a titled blank board.
  if (files.length === 0 && note.text !== '') await board.layOutNote(note.text);
  res.success({ ...source, files }, 201);
};

router.get(PATH, member, status);
router.delete(PATH, member, remove);
router.post(`${PATH}/oauth/start`, member, start);
/** NotabilityNote[] for `?q=`. */
router.get(`${PATH}/notes`, member, search);
/** 201 with the document: a note's text and transcript, for this whiteboard's tutor. */
router.post('/workspaces/:wid/whiteboards/:bid/notability', member, attach);

export { router as notabilityRouter };
