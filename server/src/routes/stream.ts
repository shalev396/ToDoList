import express, { Router } from 'express';

import { boardLimiter } from '../middlewares/index.js';
import { ID_TOKEN_HEADER, serveAsk } from '../services/tutorStream.js';

/**
 * POST /api/stream/workspaces/:wid/whiteboards/:bid/ask, as Express serves it (locally and in
 * tests). On a stage CloudFront sends /api/stream/* to the streaming function (stream.ts) instead:
 * through API Gateway this would answer all at once.
 */
const router = Router();

router.post(/.*/, boardLimiter, express.json({ limit: '4mb' }), async (req, res) => {
  await serveAsk(
    {
      method: req.method,
      path: `${req.baseUrl}${req.path}`,
      idToken: req.get(ID_TOKEN_HEADER),
      body: req.body as unknown,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    },
    {
      start: (status, contentType) => {
        res.status(status).set({ 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        res.flushHeaders();
      },
      write: (text) => {
        res.write(text);
      },
      end: () => {
        res.end();
      },
    },
  );
});

export { router as streamRouter };
