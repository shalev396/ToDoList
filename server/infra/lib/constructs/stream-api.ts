import { Duration } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigateway';
import type * as cognito from 'aws-cdk-lib/aws-cognito';
import type * as lambda from 'aws-cdk-lib/aws-lambda';
import { Construct } from 'constructs';
import type { StageConfig } from '../config.js';
import { resourceName } from '../naming.js';

export interface StreamApiProps {
  readonly config: StageConfig;
  readonly handler: lambda.IFunction;
  readonly userPool: cognito.IUserPool;
}

/**
 * The tutor's answers, streamed as they are made: one route, `POST /api/stream/{proxy+}`. A REST
 * API, since the HTTP API holds an answer back until it is complete, and Lambda function URLs do
 * not exist in il-central-1. Cognito's authorizer reads the ID token from `X-Id-Token`; the app
 * verifies it again (src/services/tutorStream.ts).
 */
export class StreamApi extends Construct {
  readonly restApi: apigw.RestApi;

  constructor(scope: Construct, id: string, { config, handler, userPool }: StreamApiProps) {
    super(scope, id);
    this.restApi = new apigw.RestApi(this, 'RestApi', {
      restApiName: resourceName(config.stage, 'stream'),
      endpointTypes: [apigw.EndpointType.REGIONAL],
      // The account-wide logging role belongs to the account, not to a stage of this app.
      cloudWatchRole: false,
      deployOptions: {
        stageName: 'live',
        throttlingRateLimit: config.limits.streamReservedConcurrency * 2,
        throttlingBurstLimit: config.limits.streamReservedConcurrency * 4,
      },
    });
    // The stack's outputs are what the deploy reads; nothing reads this one.
    this.restApi.node.tryRemoveChild('Endpoint');
    const authorizer = new apigw.CognitoUserPoolsAuthorizer(this, 'Authorizer', {
      cognitoUserPools: [userPool],
      identitySource: apigw.IdentitySource.header('X-Id-Token'),
    });
    this.restApi.root
      .addResource('api')
      .addResource('stream')
      .addResource('{proxy+}')
      .addMethod(
        'POST',
        new apigw.LambdaIntegration(handler, {
          responseTransferMode: apigw.ResponseTransferMode.STREAM,
          // As long as the function itself may run.
          timeout: Duration.seconds(120),
          // The console's "test" button would need a second permission on the function.
          allowTestInvoke: false,
        }),
        { authorizer, authorizationType: apigw.AuthorizationType.COGNITO },
      );
  }
}
