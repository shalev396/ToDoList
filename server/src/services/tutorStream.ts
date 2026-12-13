/**
 * The tutor's answer as it is made: newline-delimited JSON (types/ai.ts TutorEvent), each line sent
 * at once. One core for both servers: the streaming Lambda (stream.ts; API Gateway holds a whole
 * answer back until it is complete) and Express, locally and in tests (routes/stream.ts).
 *
 * CloudFront signs its requests to the function in `Authorization`, so the member's ID token
 * travels in `X-Id-Token`. It is verified here, before anything is read.
 */
import { Actor } from '../classes/base/Actor.js';
import { Caller } from '../classes/base/Caller.js';
import { runTutorTurn, TutorTurnBody } from '../classes/ai/TutorTurn.js';
import { User } from '../classes/User.js';
import { Whiteboard } from '../classes/whiteboard/Whiteboard.js';
import { AppError } from '../errors/AppError.js';
import { verifyToken } from '../utils/cognitoUtil.js';
import { parseOr400 } from '../utils/validation.js';
import { logger } from './logger.js';

export const STREAM_PATH =
  /^\/api\/stream\/workspaces\/([A-Za-z0-9-]{1,64})\/whiteboards\/([A-Za-z0-9-]{1,64})\/ask$/;
export const ID_TOKEN_HEADER = 'x-id-token';
/** A blank line this often keeps the connection open while the model thinks. */
const HEARTBEAT_MS = 10_000;

export interface AskRequest {
  method: string;
  path: string;
  idToken: string | undefined;
  /** The parsed JSON body. */
  body: unknown;
  ip?: string | undefined;
  userAgent?: string | undefined;
}

export interface AskSink {
  /** Once, before anything is written. */
  start(status: number, contentType: string): void;
  write(text: string): void;
  end(): void;
}

async function callerOf(request: AskRequest, workspaceId: string): Promise<Caller> {
  const { idToken } = request;
  if (idToken === undefined || idToken === '') throw new AppError(401, 'No token provided');
  let sub: string | undefined;
  try {
    ({ sub } = await verifyToken(idToken));
  } catch {
    throw new AppError(401, 'Authentication failed');
  }
  const user = sub === undefined ? null : await User.findByCognitoSub(sub);
  if (user === null) throw new AppError(401, 'Authentication failed');
  const actor = Actor.user(user.id, { ip: request.ip, userAgent: request.userAgent });
  const caller = await Caller.enter(workspaceId, actor);
  if (caller === null) throw new AppError(404, 'Not found');
  return caller;
}

export async function serveAsk(request: AskRequest, sink: AskSink): Promise<void> {
  let started = false;
  try {
    const [, workspaceId, boardId] = STREAM_PATH.exec(request.path) ?? [];
    if (request.method !== 'POST' || workspaceId === undefined || boardId === undefined) {
      throw new AppError(404, 'Not found');
    }
    const caller = await callerOf(request, workspaceId);
    const board = await Whiteboard.find(caller, boardId);
    const input = parseOr400(TutorTurnBody, request.body);
    if (!(await board.pages()).some(({ id }) => id === input.pageId)) {
      throw new AppError(400, 'pageId: not a page of this whiteboard');
    }
    sink.start(200, 'application/x-ndjson; charset=utf-8');
    started = true;
    const beat = setInterval(() => {
      sink.write('\n');
    }, HEARTBEAT_MS);
    try {
      await runTutorTurn(caller, board, input, (event) => {
        sink.write(`${JSON.stringify(event)}\n`);
      });
    } finally {
      clearInterval(beat);
    }
  } catch (error) {
    const known = error instanceof AppError && error.statusCode < 500;
    if (!known) logger.error('tutor stream failed', { name: (error as Error | null)?.name });
    if (!started) {
      sink.start(known ? error.statusCode : 500, 'application/json');
      sink.write(JSON.stringify({ message: known ? error.message : 'Something went wrong' }));
    }
  }
  sink.end();
}
