/**
 * A member's own Notability, read only. Signing in follows the same rules as every other OAuth
 * sign-in (integration/OAuthFlow.ts): a single-use ten-minute state bound to the member and the
 * browser, PKCE, a fixed page to come back to. The tokens are sealed like credentials, opened for
 * one request at a time and never leave the server: anyone may learn only NotabilityStatus.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import { AppError } from '../../errors/AppError.js';
import { ValidationError } from '../../errors/ValidationError.js';
import type { NotabilityLinkData } from '../../models/definitions/NotabilityLink.js';
import { OAUTH_STATE_TTL_MS } from '../../models/definitions/OAuthState.js';
import { getNotabilityLinkRepository } from '../../models/index.js';
import { open, seal } from '../../services/crypto/envelope.js';
import { sha256Hex } from '../../services/crypto/hashing.js';
import { stageKeyProvider } from '../../services/crypto/stageKeyProvider.js';
import { logger } from '../../services/logger.js';
import {
  callbackUrl,
  DEFAULT_LANGUAGE,
  languageOf,
  randomToken,
  TOKEN_SHAPE,
} from '../../services/oauth/common.js';
import type { NotabilityNote, NotabilityStatus } from '../../types/notability.js';
import { AuditLog } from '../AuditLog.js';
import { Actor, type ActorOrigin } from '../base/Actor.js';
import { AuditTarget } from '../base/AuditTarget.js';
import { Caller } from '../base/Caller.js';
import {
  argumentsFor,
  attachmentsTool,
  fetchAttachmentTool,
  attachmentIds,
  filesIn,
  inFolder,
  listTool,
  matching,
  notesIn,
  pageCursor,
  readTool,
  searchTool,
  textIn,
  transcriptTool,
  type NoteFile,
  type ToolUse,
} from './notes.js';
import {
  authorizeUrl,
  exchangeCode,
  NotabilityError,
  NotabilitySession,
  refreshTokens,
  registerClient,
  type NotabilityTokens,
  type ToolResult,
} from './notabilityApi.js';

const PROVIDER = 'notability';
const CALLBACK_PATH = '/api/public/oauth/notability/callback';
/** A token about to run out is renewed before it is used. */
const RENEW_BEFORE_MS = 60_000;
/** A long lecture is about this much text; more is cut. */
const TEXT_MAX = 400_000;

const Sealed = z.object({
  accessToken: z.string(),
  refreshToken: z.string().nullable(),
  expiresAt: z.number().nullable(),
});

type Link = Pick<NotabilityLinkData, 'id' | 'workspaceId'>;
const contextOf = ({
  id,
  workspaceId,
}: Link): { workspaceId: string; integrationId: string; provider: string } => ({
  workspaceId,
  integrationId: id,
  provider: PROVIDER,
});

async function saveTokens(
  link: Link,
  clientId: string,
  tokens: NotabilityTokens,
): Promise<boolean> {
  const plaintext = Buffer.from(JSON.stringify(tokens), 'utf8');
  try {
    const enc = await seal(plaintext, contextOf(link), stageKeyProvider());
    const links = await getNotabilityLinkRepository();
    return await links.saveTokens(link.workspaceId, link.id, clientId, enc);
  } finally {
    plaintext.fill(0);
  }
}

const sameBrowser = (nonce: string | null, hash: string): boolean =>
  nonce !== null &&
  TOKEN_SHAPE.test(nonce) &&
  timingSafeEqual(Buffer.from(sha256Hex(nonce), 'hex'), Buffer.from(hash, 'hex'));

const backTo = (lng: string, result: 'connected' | 'failed'): string =>
  `/${languageOf(lng)}/settings/ai?notability=${result}`;

const reconnect = (): AppError =>
  new AppError(409, 'Connect Notability first', { code: 'notability_not_connected' });

function notesFrom(found: Pick<ToolResult, 'data' | 'text'>): NotabilityNote[] {
  const structured = notesIn(found.data);
  return structured.length > 0 ? structured : notesIn(found.text);
}

/** How many top-level folders one search will open. A library is not walked without a bound. */
const FOLDERS_MAX = 6;

function remember(
  into: NotabilityNote[],
  seen: Set<string>,
  notes: readonly NotabilityNote[],
): void {
  for (const note of notes) {
    if (seen.has(note.id)) continue;
    seen.add(note.id);
    into.push(note);
  }
}

/**
 * The notes inside each named folder. A folder whose name is not a folder is skipped, and a
 * refused sign-in still fails the search.
 */
async function within(
  session: NotabilitySession,
  tool: ToolUse | null,
  places: readonly NotabilityNote[],
  value: string,
): Promise<{ notes: NotabilityNote[]; containers: Set<string> }> {
  const notes: NotabilityNote[] = [];
  const containers = new Set<string>();
  if (tool === null || tool.folder === '') return { notes, containers };
  const seen = new Set<string>();
  for (const place of places.slice(0, FOLDERS_MAX)) {
    let found: NotabilityNote[] = [];
    try {
      found = await gather(session, inFolder(tool, place.title), value);
    } catch (error) {
      if (error instanceof NotabilityError && error.status === 401) throw error;
    }
    if (found.length === 0 && place.id !== place.title) {
      try {
        found = await gather(session, inFolder(tool, place.id), value);
      } catch (error) {
        if (error instanceof NotabilityError && error.status === 401) throw error;
      }
    }
    const inside = found.filter((note) => note.id !== place.id);
    if (inside.length > 0) containers.add(place.id);
    remember(notes, seen, inside);
  }
  return { notes, containers };
}

/** One tool's pages, in order, without repeating a note. A later page that fails keeps the earlier ones. */
async function gather(
  session: NotabilitySession,
  tool: ToolUse,
  value: string,
): Promise<NotabilityNote[]> {
  const notes: NotabilityNote[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 4; page += 1) {
    const args = argumentsFor(tool, value);
    if (cursor !== null) {
      if (tool.cursor === '') break;
      args[tool.cursor] = cursor;
    }
    let found: ToolResult;
    try {
      found = await session.call(tool.name, args);
    } catch (error) {
      if (page === 0) throw error;
      break;
    }
    for (const note of notesFrom(found)) {
      if (seen.has(note.id)) continue;
      seen.add(note.id);
      notes.push(note);
    }
    const next = pageCursor(found.data);
    if (next === null || next === cursor) break;
    cursor = next;
  }
  return notes;
}

/** Notability's failure as ours: never its text. */
function failure(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof NotabilityError) {
    if (error.status === 429) return new AppError(429, 'Notability is busy. Try again soon.');
    logger.warn('Notability request failed', { status: error.status });
  }
  return new AppError(502, 'Notability could not be reached. Try again in a moment.');
}

/** Notability changed its tools: their names (no content) are what it takes to follow. */
function unknownTools(tools: readonly { name: string }[]): AppError {
  logger.warn('Notability has no tool we know how to use', {
    tools: tools.map(({ name }) => name.slice(0, 60)).slice(0, 40),
  });
  return new AppError(502, 'Notability shares notes in a way this app does not know yet.');
}

export const NotabilityLink = {
  async status(caller: Caller): Promise<NotabilityStatus> {
    const links = await getNotabilityLinkRepository();
    const row = await links.findMeta(caller.workspaceId, caller.userId);
    return { connected: row?.connected ?? false, expired: row?.expired ?? false };
  },

  async start(
    caller: Caller,
    lng: string | undefined,
  ): Promise<{ authorizeUrl: string; browserNonce: string }> {
    const redirectUri = callbackUrl(CALLBACK_PATH);
    let clientId: string;
    try {
      clientId = await registerClient(redirectUri);
    } catch (error) {
      throw failure(error);
    }
    const [state, codeVerifier, browserNonce] = [randomToken(), randomToken(), randomToken()];
    await (
      await getNotabilityLinkRepository()
    ).begin(caller.workspaceId, caller.userId, {
      stateHash: sha256Hex(state),
      browserHash: sha256Hex(browserNonce),
      codeVerifier,
      clientId,
      lng: lng ?? DEFAULT_LANGUAGE,
      startedAt: new Date(),
    });
    const challenge = createHash('sha256').update(codeVerifier).digest('base64url');
    return {
      authorizeUrl: authorizeUrl({ clientId, redirectUri, state, challenge }),
      browserNonce,
    };
  },

  /** The public callback: always the settings page, with one word of how it went. */
  async consume(
    query: Readonly<Record<string, unknown>>,
    browserNonce: string | null,
    origin: ActorOrigin,
  ): Promise<string> {
    const { state, code } = query;
    if (typeof state !== 'string' || !TOKEN_SHAPE.test(state)) {
      return backTo(DEFAULT_LANGUAGE, 'failed');
    }
    const link = await (await getNotabilityLinkRepository()).claim(sha256Hex(state));
    if (link === null) return backTo(DEFAULT_LANGUAGE, 'failed');
    const { pending } = link;
    if (
      Date.now() - pending.startedAt.getTime() > OAUTH_STATE_TTL_MS ||
      !sameBrowser(browserNonce, pending.browserHash) ||
      typeof code !== 'string' ||
      code === '' ||
      code.length > 4096
    ) {
      return backTo(pending.lng, 'failed');
    }
    try {
      // Still a member of the workspace it was started from.
      const caller = await Caller.enter(link.workspaceId, Actor.user(link.ownerUserId, origin));
      if (caller === null) return backTo(pending.lng, 'failed');
      const tokens = await exchangeCode({
        clientId: pending.clientId,
        redirectUri: callbackUrl(CALLBACK_PATH),
        code,
        verifier: pending.codeVerifier,
      });
      if (!(await saveTokens(link, pending.clientId, tokens))) {
        return backTo(pending.lng, 'failed');
      }
      await AuditLog.record(caller, 'notability.connect', AuditTarget.of('notability', link.id));
      return backTo(pending.lng, 'connected');
    } catch (error) {
      logger.warn('A Notability sign-in failed', {
        errorName: error instanceof Error ? error.name : typeof error,
        ...(error instanceof NotabilityError ? { status: error.status } : {}),
      });
      return backTo(pending.lng, 'failed');
    }
  },

  async remove(caller: Caller): Promise<void> {
    const links = await getNotabilityLinkRepository();
    const row = await links.findMeta(caller.workspaceId, caller.userId);
    if (row === null) return;
    await links.delete(caller.workspaceId, caller.userId);
    await AuditLog.record(caller, 'notability.disconnect', AuditTarget.of('notability', row.id));
  },

  async search(caller: Caller, query: string): Promise<NotabilityNote[]> {
    return NotabilityLink.use(caller, async (session) => {
      const tools = await session.tools();
      const listed = listTool(tools);
      const looked = query === '' ? null : searchTool(tools);
      if (looked === null && listed === null) throw unknownTools(tools);
      // Search matches a whole title or a folder. A partial name still has to find the note, so an
      // empty search answer is followed by the library, filtered here.
      let found: NotabilityNote[] = [];
      if (looked !== null) {
        try {
          found = await gather(session, looked, query);
        } catch (error) {
          if (listed === null || (error instanceof NotabilityError && error.status === 401)) {
            throw error;
          }
        }
      }
      if (found.length > 0 || listed === null) return found.slice(0, 30);
      // A list of the library can be one folder. The notes are inside it, so open each folder
      // the list named and keep the ones the question matches.
      const library = await gather(session, listed, '');
      // list_notes may not take a folder, while search does. Either one can open a workspace.
      const opener = listed.folder !== '' ? listed : looked;
      const opened = await within(session, opener, library, query);
      const notes = library.filter((note) => !opened.containers.has(note.id));
      const pooled =
        query === '' ? [...notes, ...opened.notes] : matching([...notes, ...opened.notes], query);
      if (pooled.length > 0 || looked === null) return pooled.slice(0, 30);
      return (await within(session, looked, library, query)).notes.slice(0, 30);
    });
  },

  /**
   * A note's text and transcript, and the pictures or PDFs attached to it. `read_note` drops
   * figures, so the original files are what an exercise looks like.
   */
  async read(caller: Caller, noteId: string): Promise<{ text: string; files: NoteFile[] }> {
    return NotabilityLink.use(caller, async (session) => {
      const tools = await session.tools();
      const tool = readTool(tools);
      if (tool === null) throw unknownTools(tools);
      let read: Awaited<ReturnType<NotabilitySession['call']>>;
      try {
        read = await session.call(tool.name, argumentsFor(tool, noteId));
      } catch (error) {
        // A workspace id is not a note. The old path reported that as an internal error.
        if (error instanceof NotabilityError && error.status === 422) {
          throw new ValidationError('noteId: that row is a workspace, not a note');
        }
        throw error;
      }
      const parts = [textIn(read)];
      const spoken = transcriptTool(tools);
      if (spoken !== null) {
        try {
          parts.push(textIn(await session.call(spoken.name, argumentsFor(spoken, noteId))));
        } catch (error) {
          // Most notes have no recording: the note itself is still worth having.
          if (!(error instanceof NotabilityError) || error.status === 401) throw error;
        }
      }
      const files = [...read.files, ...filesIn(read.data)];
      const listed = attachmentsTool(tools);
      const fetch = fetchAttachmentTool(tools);
      if (listed !== null) {
        try {
          const page = await session.call(listed.name, argumentsFor(listed, noteId));
          files.push(...page.files, ...filesIn(page.data));
          if (fetch !== null) {
            for (const id of attachmentIds(page.data).slice(0, 8)) {
              const got = await session.call(fetch.name, argumentsFor(fetch, id));
              files.push(...got.files, ...filesIn(got.data));
            }
          }
        } catch (error) {
          if (!(error instanceof NotabilityError) || error.status === 401) throw error;
        }
      }
      return {
        text: parts
          .filter((part) => part !== '')
          .join('\n\n')
          .slice(0, TEXT_MAX),
        files: files.slice(0, 8),
      };
    });
  },

  /** Runs `fn` signed in as the caller; 409 when they are not connected (or no longer). */
  async use<T>(caller: Caller, fn: (session: NotabilitySession) => Promise<T>): Promise<T> {
    const links = await getNotabilityLinkRepository();
    const row = await links.findSealedTokens(caller.workspaceId, caller.userId);
    const clientId = row?.clientId ?? null;
    if (row === null || clientId === null) throw reconnect();
    const plaintext = await open(
      row.enc as Parameters<typeof open>[0],
      contextOf(row),
      stageKeyProvider(),
    );
    let tokens: NotabilityTokens = Sealed.parse(JSON.parse(plaintext.toString('utf8')));
    plaintext.fill(0);
    const expired = async (): Promise<AppError> => {
      await links.setExpired(row.workspaceId, row.id);
      return reconnect();
    };
    if (tokens.expiresAt !== null && tokens.expiresAt - Date.now() < RENEW_BEFORE_MS) {
      if (tokens.refreshToken === null) throw await expired();
      try {
        tokens = await refreshTokens(clientId, tokens.refreshToken);
      } catch (error) {
        // 400 (invalid_grant) or 401: the refresh token no longer works.
        if (error instanceof NotabilityError && [400, 401].includes(error.status)) {
          throw await expired();
        }
        throw failure(error);
      }
      await saveTokens(row, clientId, tokens);
    }
    try {
      return await fn(await NotabilitySession.open(tokens.accessToken));
    } catch (error) {
      if (error instanceof NotabilityError && error.status === 401) throw await expired();
      throw failure(error);
    }
  },

  async forgetMember(workspaceId: string, userId: string): Promise<void> {
    await (await getNotabilityLinkRepository()).delete(workspaceId, userId);
  },

  async forgetWorkspace(workspaceId: string): Promise<void> {
    await (await getNotabilityLinkRepository()).deleteForWorkspace(workspaceId);
  },
};
