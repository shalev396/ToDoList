import { CfnOutput, CfnParameter, Stack, type StackProps } from 'aws-cdk-lib';
import * as route53 from 'aws-cdk-lib/aws-route53';
import type { Construct } from 'constructs';
import type { StageConfig } from './config.js';
import { APP_DISPLAY_NAME, DATABASE_URL_PARAMETER, OUTPUTS } from './constants.js';
import { Api } from './constructs/api.js';
import { Auth } from './constructs/auth.js';
import { Compute } from './constructs/compute.js';
import { Edge } from './constructs/edge.js';
import { Email } from './constructs/email.js';
import { Kms } from './constructs/kms.js';
import { HourlySync } from './constructs/schedule.js';
import { Storage } from './constructs/storage.js';
import { StreamApi } from './constructs/stream-api.js';

export interface TodoListStackProps extends StackProps {
  readonly config: StageConfig;
}

/**
 * One independent stack per stage. Wiring and deploy order only — no business logic.
 *
 * Order (enforced by references and explicit dependencies):
 *   Storage, Email (identity + DKIM records), Kms, Api (HttpApi only)
 *     → Edge (certificate → distribution, after the DKIM records → alias record)
 *       → Auth (the user pool, after the distribution: Cognito needs the SES domain verified, and
 *          the distribution takes long enough to create for SES to verify it)
 *         → Compute (one function, two layers, one role) → Api routes
 *
 * No queue and no worker function: background syncs are async invocations of the function by
 * itself, started every hour by one EventBridge rule, and emails go straight to SES from the
 * request that sends them.
 */
export class TodoListStack extends Stack {
  constructor(scope: Construct, id: string, props: TodoListStackProps) {
    const { config } = props;
    super(scope, id, {
      ...props,
      env: { account: config.account, region: config.region },
      description: `${APP_DISPLAY_NAME} (${config.stage}): CloudFront, S3, HTTP API + Lambda, Cognito, SES`,
      terminationProtection: config.isProd,
      analyticsReporting: false,
      // Tags: applied app-wide by tags.ts, never per stack or resource.
    });

    const databaseUrl = new CfnParameter(this, DATABASE_URL_PARAMETER, {
      type: 'String',
      noEcho: true,
      minLength: 1,
      description:
        'DATABASE_URL connection string. Passed at deploy time; never stored in the template.',
    });

    // Resolved at deploy time (scripts/stage.ts), so nothing is looked up or cached in cdk.context.json.
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.hostedZoneName,
    });

    const storage = new Storage(this, 'Storage', config);
    const email = new Email(this, 'Email', { config, zone });
    const kms = new Kms(this, 'Kms', config);
    const api = new Api(this, 'Api', config);

    // SES before Cognito, by dependencies alone (no wait function): the DKIM records first, then the
    // user pool. If SES has not verified the domain by then, the first deploy of a new stage fails
    // and is re-run (docs/deployment.md). The distribution can't come in between: it needs the
    // streaming API, whose authorizer needs the user pool.
    const auth = new Auth(this, 'Auth', {
      config,
      waitFor: email.dkimRecords,
    });

    const compute = new Compute(this, 'Compute', {
      config,
      userPool: auth.userPool,
      userPoolClient: auth.userPoolClient,
      assetsBucket: storage.assetsBucket,
      databaseUrl: databaseUrl.valueAsString,
      credentialsKey: kms.key,
    });
    const streamApi = new StreamApi(this, 'StreamApi', {
      config,
      handler: compute.streamFunction,
      userPool: auth.userPool,
    });
    const edge = new Edge(this, 'Edge', {
      config,
      zone,
      clientBucket: storage.clientBucket,
      assetsBucket: storage.assetsBucket,
      httpApi: api.httpApi,
      streamApi: streamApi.restApi,
    });

    kms.grantCredentialEnvelope(compute.role);
    new HourlySync(this, 'Schedule', { config, function: compute.function });

    api.addRoutes({
      handler: compute.function,
      userPool: auth.userPool,
      userPoolClient: auth.userPoolClient,
    });

    // Stack-scope outputs keep their logical IDs exactly equal to the keys consumers read.
    new CfnOutput(this, OUTPUTS.clientBucketName, { value: storage.clientBucket.bucketName });
    new CfnOutput(this, OUTPUTS.distributionId, { value: edge.distribution.distributionId });
    new CfnOutput(this, OUTPUTS.apiFunctionName, { value: compute.function.functionName });
    new CfnOutput(this, OUTPUTS.apiRoleArn, { value: compute.role.roleArn });
    new CfnOutput(this, OUTPUTS.userPoolId, { value: auth.userPool.userPoolId });
    new CfnOutput(this, OUTPUTS.userPoolClientId, { value: auth.userPoolClient.userPoolClientId });
    new CfnOutput(this, OUTPUTS.assetsBucketName, { value: storage.assetsBucket.bucketName });
    new CfnOutput(this, OUTPUTS.kmsKeyId, { value: kms.key.keyId });
  }
}
