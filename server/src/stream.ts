/**
 * The streaming Lambda's entry (handler `stream.handler`, server/lambda/stream.mjs): the tutor's
 * answers only. The same bundle, layers and role as the API; behind CloudFront's /api/stream/*,
 * through a function URL that only this distribution may call.
 */
import { ID_TOKEN_HEADER, serveAsk } from './services/tutorStream.js';

interface UrlEvent {
  rawPath?: string;
  headers?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string; sourceIp?: string } };
}

/**
 * Only Lambda's Node.js runtime has it; elsewhere a library may leave an object of that name with
 * nothing to stream through, so the function itself is what is looked for.
 */
const runtime =
  typeof awslambda !== 'undefined' &&
  typeof (awslambda as Partial<typeof awslambda>).streamifyResponse === 'function'
    ? awslambda
    : undefined;

function bodyOf(event: UrlEvent): unknown {
  const raw = event.body ?? '';
  try {
    return JSON.parse(
      event.isBase64Encoded === true ? Buffer.from(raw, 'base64').toString('utf8') : raw,
    ) as unknown;
  } catch {
    return null;
  }
}

/** Undefined outside Lambda (a test, the layer check), where there is nothing to stream through. */
export const streamHandler = runtime?.streamifyResponse<UrlEvent>(async (event, stream) => {
  let out = stream;
  await serveAsk(
    {
      method: event.requestContext?.http?.method ?? '',
      path: event.rawPath ?? '',
      idToken: event.headers?.[ID_TOKEN_HEADER],
      body: bodyOf(event),
      // CloudFront's own address is the source here; the viewer is the first it forwarded for.
      ip: event.headers?.['x-forwarded-for']?.split(',')[0]?.trim(),
      userAgent: event.headers?.['user-agent'],
    },
    {
      start: (statusCode, contentType) => {
        out = runtime.HttpResponseStream.from(stream, {
          statusCode,
          headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
        });
      },
      write: (text) => {
        out.write(text);
      },
      end: () => {
        out.end();
      },
    },
  );
});
