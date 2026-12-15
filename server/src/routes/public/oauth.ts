import { Router } from 'express';
import { Actor } from '../../classes/base/Actor.js';
import { NotabilityLink } from '../../classes/notability/NotabilityLink.js';
import { browserNonceOf } from '../../controllers/googleCalendarOAuth.js';
import { GoogleCalendarOAuthController, ProviderOAuthController } from '../../controllers/index.js';
import { OAUTH_COOKIE, OAUTH_COOKIE_ATTRIBUTES } from '../../services/oauth/common.js';

/**
 * OAuth callbacks (INTEGRATIONS-SETUP.md, conventions): the provider redirects the browser here,
 * so they are public. Authenticated by the single-use `state` (bound to the user, the workspace
 * and the browser) and PKCE; see classes/integration/OAuthFlow.ts.
 */
const router = Router();

// ─── GET /api/public/oauth/google-calendar/callback?code&state ──────────────

/**
 * Always a 302 to the fixed client page: `/<lng>/integrations?connected=<iid>`, or
 * `?oauth_error=<code>` (types/errorCodes.ts). Never a token, a code or a caller-supplied URL.
 */
router.get('/google-calendar/callback', GoogleCalendarOAuthController.callback);

// ─── GET /api/public/oauth/notability/callback?code&state ───────────────────

/** The whiteboards' Notability: always a 302 to `/<lng>/settings/ai?notability=<result>`. */
router.get('/notability/callback', async (req, res) => {
  const location = await NotabilityLink.consume(
    req.query,
    browserNonceOf(req),
    Actor.originOf(req),
  );
  res.clearCookie(OAUTH_COOKIE, OAUTH_COOKIE_ATTRIBUTES);
  res.set('Cache-Control', 'no-store');
  // The callback URL carries the code: the next page never sees it as a referrer.
  res.set('Referrer-Policy', 'no-referrer');
  res.redirect(302, location);
});

// ─── GET /api/public/oauth/:provider/callback?code&state ────────────────────

/**
 * GitHub, Jira, ClickUp and Linear (OAuthFlow, the same flow): the same contract as Google
 * Calendar's callback. Any other `:provider` is a 404.
 */
router.get('/:provider/callback', ProviderOAuthController.callback);

export { router as oauthRouter };
