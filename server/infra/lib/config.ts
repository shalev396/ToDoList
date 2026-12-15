import { existsSync } from 'node:fs';
import type { App } from 'aws-cdk-lib';
import {
  CLOUDFRONT_REGION,
  CONTEXT,
  DEFAULT_REGION,
  isStage,
  resolveRegion,
  STAGES,
  type Stage,
} from './constants.js';

/**
 * Everything the stack needs to know about a stage, from server/.env.<stage> or the environment:
 *
 *   DOMAIN_NAME       required
 *   AWS_REGION        optional, defaults to us-east-1
 *   CERTIFICATE_ARN   ACM certificate in us-east-1 for DOMAIN_NAME; optional only when the stack
 *                     region is us-east-1 (the stack then creates the certificate itself)
 *   WAF_WEB_ACL_ARN   optional existing global (CLOUDFRONT scope) web ACL to attach
 *
 * The hosted zone is never configured or cached: scripts/stage.ts finds the public Route 53 zone
 * that owns DOMAIN_NAME at deploy time and passes it as `-c hostedZoneId=` / `-c hostedZoneName=`.
 * DATABASE_URL is passed at deploy time as a NoEcho parameter; the account comes from the
 * deploying credentials.
 *
 * `-c fixture=true` swaps in fake values so tests and the Infrastructure Composer drawing synth
 * without credentials, env files or built layers (`-c region=`, `-c certificateArn=`,
 * `-c webAclArn=` override them).
 */
/**
 * Load protection per stage (TODO C2). Rates are requests per second, burst is the token bucket.
 *
 * - `defaultRate`/`defaultBurst`: API Gateway stage default for every route.
 * - `auth*`, `mcp*`: tighter limits on the unauthenticated surfaces, per route key: the public
 *   auth routes, and /api/mcp* with the root /.well-known discovery documents of MCP sign-in.
 *   Each route key has its own bucket.
 * - `streamReservedConcurrency`: the same for the streaming function: tutor turns at one time.
 * - `apiReservedConcurrency`: reserved concurrent executions of the API function, shared by HTTP requests and background sync jobs (5 of each stage's count are room for
 *   the jobs). Each warm execution environment holds a Mongo pool of at most MAX_POOL_SIZE
 *   connections, so this caps the stage's Atlas connections (see docs/dashboard/DEPLOY-PLAN.md,
 *   "Atlas connection math").
 *
 * dev and qa stay low (a handful of testers); prod is higher. Low is still enough for one page:
 * a dashboard loads all its blocks at once, about 20 requests in one go, and concurrency follows
 * the burst (19 at its peak behind a burst of 20). The PR-to-main suite against qa (4 workers) was
 * throttled at the old low limits twice: Lambda at 15 executions (503s), then API Gateway at a
 * burst of 20 (429s), and one person on a full dashboard was at the same edge. So low is a burst
 * of 40 at 20 a second with 40 executions, for dev and qa alike. Account-wide, Lambda keeps at
 * least 10 unreserved executions, so the sum of all reserved concurrency must leave that room.
 */
export interface StageLimits {
  readonly defaultRate: number;
  readonly defaultBurst: number;
  readonly authRate: number;
  readonly authBurst: number;
  readonly mcpRate: number;
  readonly mcpBurst: number;
  readonly apiReservedConcurrency: number;
  readonly streamReservedConcurrency: number;
}

const LOW_LIMITS: StageLimits = {
  defaultRate: 20,
  defaultBurst: 40,
  authRate: 2,
  authBurst: 5,
  mcpRate: 5,
  mcpBurst: 10,
  apiReservedConcurrency: 40,
  streamReservedConcurrency: 5,
};

export const STAGE_LIMITS: Readonly<Record<Stage, StageLimits>> = {
  dev: LOW_LIMITS,
  qa: LOW_LIMITS,
  prod: {
    defaultRate: 100,
    defaultBurst: 200,
    authRate: 10,
    authBurst: 20,
    mcpRate: 20,
    mcpBurst: 40,
    apiReservedConcurrency: 55,
    streamReservedConcurrency: 10,
  },
};

/** Mongo connections one execution environment can hold (config/providers/mongoose.ts maxPoolSize). */
export const MAX_POOL_SIZE = 2;

export interface StageConfig {
  readonly stage: Stage;
  readonly isProd: boolean;
  readonly domainName: string;
  /** Public hosted zone that owns domainName, resolved at deploy time. */
  readonly hostedZoneId: string;
  readonly hostedZoneName: string;
  readonly account: string;
  readonly region: string;
  /** Existing certificate to use; undefined means the stack creates one (us-east-1 only). */
  readonly certificateArn: string | undefined;
  /** Existing global WAF web ACL to attach; undefined means no WAF. */
  readonly webAclArn: string | undefined;
  readonly fixture: boolean;
  readonly limits: StageLimits;
}

export const FIXTURE_ACCOUNT = '123456789012';
export const FIXTURE_ZONE_ID = 'Z0000000000000FIXTURE';
export const FIXTURE_ZONE_NAME = 'example.com';

/** Longest bucket name the stack creates from DOMAIN_NAME: `<DOMAIN_NAME>-assets`. */
export const ASSETS_BUCKET_SUFFIX = '-assets';
const MAX_BUCKET_NAME = 63;

const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d$/;
const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ZONE_ID_PATTERN = /^Z[A-Z0-9]+$/;
const CERTIFICATE_ARN_PATTERN = new RegExp(
  `^arn:aws:acm:${CLOUDFRONT_REGION}:\\d{12}:certificate/[0-9a-f-]+$`,
);
const WEB_ACL_ARN_PATTERN = new RegExp(
  `^arn:aws:wafv2:${CLOUDFRONT_REGION}:\\d{12}:global/webacl/[\\w-]+/[0-9a-f-]+$`,
);

const optional = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/**
 * DOMAIN_NAME doubles as the client bucket name (and `<DOMAIN_NAME>-assets` as the assets bucket),
 * so it must also be a valid S3 bucket name.
 */
export function validateDomainName(stage: Stage, domainName: string): void {
  if (!DOMAIN_PATTERN.test(domainName)) {
    throw new Error(
      `DOMAIN_NAME is missing or invalid for stage "${stage}" (got "${domainName}").`,
    );
  }
  if (domainName.length + ASSETS_BUCKET_SUFFIX.length > MAX_BUCKET_NAME) {
    throw new Error(
      `DOMAIN_NAME for stage "${stage}" is too long: the assets bucket "${domainName}${ASSETS_BUCKET_SUFFIX}" ` +
        `must be at most ${String(MAX_BUCKET_NAME)} characters.`,
    );
  }
}

/** The hosted zone must own DOMAIN_NAME (be the domain itself or one of its parents). */
export function validateHostedZone(input: {
  stage: Stage;
  domainName: string;
  hostedZoneId: string | undefined;
  hostedZoneName: string | undefined;
}): { hostedZoneId: string; hostedZoneName: string } {
  const { stage, domainName } = input;
  const hostedZoneId = input.hostedZoneId;
  const hostedZoneName = input.hostedZoneName?.replace(/\.$/, '').toLowerCase();

  if (hostedZoneId === undefined || hostedZoneName === undefined) {
    throw new Error(
      `No hosted zone for stage "${stage}". Run through \`npm run deploy:backend -- ${stage}\`, ` +
        `which looks up the Route 53 zone for DOMAIN_NAME.`,
    );
  }
  if (!ZONE_ID_PATTERN.test(hostedZoneId)) {
    throw new Error(`Hosted zone id "${hostedZoneId}" for stage "${stage}" is not valid.`);
  }
  if (domainName !== hostedZoneName && !domainName.endsWith(`.${hostedZoneName}`)) {
    throw new Error(
      `Hosted zone "${hostedZoneName}" does not contain DOMAIN_NAME "${domainName}" (stage "${stage}").`,
    );
  }
  return { hostedZoneId, hostedZoneName };
}

/**
 * Certificate rule: use CERTIFICATE_ARN when given (it must be in us-east-1); otherwise the stack
 * can only create one when it is itself deployed in us-east-1.
 */
export function validateEdgeInputs(input: {
  stage: Stage;
  region: string;
  certificateArn: string | undefined;
  webAclArn: string | undefined;
}): void {
  const { stage, region, certificateArn, webAclArn } = input;

  if (!REGION_PATTERN.test(region)) {
    throw new Error(`AWS_REGION "${region}" is not a valid region for stage "${stage}".`);
  }

  if (certificateArn !== undefined && !CERTIFICATE_ARN_PATTERN.test(certificateArn)) {
    throw new Error(
      `CERTIFICATE_ARN for stage "${stage}" must be an ACM certificate in ${CLOUDFRONT_REGION} ` +
        `(CloudFront requirement). Got "${certificateArn}".`,
    );
  }
  if (certificateArn === undefined && region !== CLOUDFRONT_REGION) {
    throw new Error(
      `CERTIFICATE_ARN is required for stage "${stage}": the stack is in ${region}, and CloudFront ` +
        `only accepts certificates from ${CLOUDFRONT_REGION}. Request a certificate for DOMAIN_NAME ` +
        `in ${CLOUDFRONT_REGION} and set CERTIFICATE_ARN (or deploy the stack to ${CLOUDFRONT_REGION}).`,
    );
  }

  if (webAclArn !== undefined && !WEB_ACL_ARN_PATTERN.test(webAclArn)) {
    throw new Error(
      `WAF_WEB_ACL_ARN for stage "${stage}" must be a global (CLOUDFRONT scope) web ACL in ` +
        `${CLOUDFRONT_REGION}. Got "${webAclArn}".`,
    );
  }
}

export function loadConfig(app: App): StageConfig {
  const context = (key: string): string | undefined => optional(app.node.tryGetContext(key));

  const stage: unknown = app.node.tryGetContext(CONTEXT.stage);
  if (!isStage(stage)) {
    throw new Error(`Pass the stage with -c stage=<${STAGES.join('|')}> (got "${String(stage)}").`);
  }

  const fixture = context(CONTEXT.fixture) === 'true';
  if (fixture) {
    const domainName = `${stage}.${FIXTURE_ZONE_NAME}`;
    const region = context(CONTEXT.region) ?? DEFAULT_REGION;
    const certificateArn = context(CONTEXT.certificateArn);
    const webAclArn = context(CONTEXT.webAclArn);
    validateDomainName(stage, domainName);
    validateEdgeInputs({ stage, region, certificateArn, webAclArn });
    return {
      stage,
      isProd: stage === 'prod',
      domainName,
      hostedZoneId: FIXTURE_ZONE_ID,
      hostedZoneName: FIXTURE_ZONE_NAME,
      account: FIXTURE_ACCOUNT,
      region,
      certificateArn,
      webAclArn,
      fixture,
      limits: STAGE_LIMITS[stage],
    };
  }

  const envFile = `.env.${stage}`;
  if (existsSync(envFile)) {
    process.loadEnvFile(envFile); // never overrides variables already set (CI wins)
  }

  const domainName = (process.env['DOMAIN_NAME'] ?? '').trim().toLowerCase();
  validateDomainName(stage, domainName);

  const account = process.env['CDK_DEFAULT_ACCOUNT'] ?? '';
  if (!/^\d{12}$/.test(account)) {
    throw new Error(
      'No AWS account resolved from credentials. Configure AWS credentials and retry.',
    );
  }

  const zone = validateHostedZone({
    stage,
    domainName,
    hostedZoneId: context(CONTEXT.hostedZoneId),
    hostedZoneName: context(CONTEXT.hostedZoneName),
  });

  const region = resolveRegion();
  const certificateArn = optional(process.env['CERTIFICATE_ARN']);
  const webAclArn = optional(process.env['WAF_WEB_ACL_ARN']);
  validateEdgeInputs({ stage, region, certificateArn, webAclArn });

  return {
    stage,
    isProd: stage === 'prod',
    domainName,
    ...zone,
    account,
    region,
    certificateArn,
    webAclArn,
    fixture,
    limits: STAGE_LIMITS[stage],
  };
}
