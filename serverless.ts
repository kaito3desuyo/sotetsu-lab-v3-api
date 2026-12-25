import type { AWS } from '@serverless/typescript';
import { SHARED_CACHE_INVALIDATE_FAILED_MESSAGE } from './src/core/modules/shared-cache/shared-cache.log.js';
import { SOCKET_SIGNAL_FAILED_MESSAGE } from './src/core/modules/socket-signal/socket-signal.log.js';
import { lambdaAlarms, logMetricAlarms } from './serverless-alarms.js';

const system = 'sotetsu-lab-v3' as const;

const alarms = lambdaAlarms([
    {
        logicalId: 'ApiUrl5xxAlarm',
        alarmName: 'sotetsu-lab-v3-prod-api-url5xx',
        description: 'api が 1 時間に 5xx を 5 件以上返した',
        functionLogicalId: 'AppLambdaFunction',
        metricName: 'Url5xxCount',
        threshold: 5,
    },
    {
        logicalId: 'ApiErrorsAlarm',
        alarmName: 'sotetsu-lab-v3-prod-api-errors',
        description:
            'api の Lambda が 1 時間に 3 回以上エラーで終わった（タイムアウトを含む）',
        functionLogicalId: 'AppLambdaFunction',
        metricName: 'Errors',
        threshold: 3,
    },
]);

// 共有キャッシュの破棄に失敗しても書き込みは成功で返す（Errors に出ない）ので、warn のログから数える。
// 破棄に失敗すると、編集した人以外には最長 24 時間古い値が残る（ADR-0021）。
// ログは pino の JSON（messageKey は message）
const sharedCacheAlarms = logMetricAlarms([
    {
        logicalIdPrefix: 'SharedCacheInvalidateFailed',
        alarmName: 'sotetsu-lab-v3-prod-api-shared-cache-invalidate-failed',
        description:
            '共有キャッシュの破棄に失敗した（古い値が最長 24 時間残る）。1 時間に 1 件以上',
        logGroupLogicalId: 'AppLogGroup',
        filterPattern: `{ $.message = "${SHARED_CACHE_INVALIDATE_FAILED_MESSAGE}*" }`,
        metricNamespace: 'sotetsu-lab-v3/api',
        metricName: 'SharedCacheInvalidateFailed',
        threshold: 1,
    },
    // socket への合図（broadcast の呼び出し）の失敗も、書き込みは成功で返すので warn から数える。
    // 失敗すると broadcast が起動せず、socket のアラームにも出ない（ほかの人の画面に知らせが届かない）。
    // 一時的なスロットルで 1〜2 件は出うるので、1 時間に 3 件から鳴らす
    {
        logicalIdPrefix: 'SocketSignalFailed',
        alarmName: 'sotetsu-lab-v3-prod-api-socket-signal-failed',
        description:
            'socket への合図に失敗した（ほかの人の画面に更新の知らせが届かない）。1 時間に 3 件以上',
        logGroupLogicalId: 'AppLogGroup',
        filterPattern: `{ $.message = "${SOCKET_SIGNAL_FAILED_MESSAGE}*" }`,
        metricNamespace: 'sotetsu-lab-v3/api',
        metricName: 'SocketSignalFailed',
        threshold: 3,
    },
]);

const serverlessConfiguration: AWS = {
    service: `${system}-api`,
    frameworkVersion: '3',
    plugins: [
        'serverless-deployment-bucket',
        'serverless-layers',
        'serverless-plugin-warmup',
    ],
    provider: {
        name: 'aws',
        stage: 'prod',
        region: 'ap-northeast-1',
        architecture: 'arm64',
        runtime: 'nodejs24.x',
        // 1769MB で vCPU 1 つ分。885MB は約半分で、trip-blocks・運用表の trips の組み立てが CPU で詰まっていた
        // （手元の CPU で trips が 2.3 倍速い。料金はメモリ×時間なので、縮んだ分で増え方は 2 倍未満）
        memorySize: 1769,
        timeout: 3,
        logRetentionInDays: 30,
        stackName: '${param:prefix}-cfstack',
        stackTags: {
            System: system,
            Stage: '${sls:stage}',
            Serverless: 'true',
        },
        deploymentBucket: {
            name: '${param:prefix}-sls-deployment-bucket',
            serverSideEncryption: 'AES256',
        },
        // vpc: {
        //     subnetIds: {
        //         'Fn::Split': [
        //             ',',
        //             '${ssm:sotetsu-lab-v3-api-subnet-ids-param}',
        //         ],
        //     },
        //     securityGroupIds: [
        //         '${ssm:sotetsu-lab-v3-api-security-group-id-param}',
        //     ],
        // },
        ecr: {
            images: {
                app: {
                    path: '.',
                    file: 'Dockerfile',
                    platform: 'linux/amd64',
                },
            },
        },
        // httpApi: {
        //     name: '${param:prefix}-apigw',
        // },
        iam: {
            role: {
                name: '${param:prefix}-lambda-role',
                statements: [
                    {
                        Effect: 'Allow',
                        Action: ['lambda:InvokeFunction'],
                        Resource: [
                            `arn:aws:lambda:\${aws:region}:\${aws:accountId}:function:${system}-\${sls:stage}-socket-broadcast-lambda`,
                        ],
                    },
                    {
                        Effect: 'Allow',
                        Action: ['cloudfront:CreateInvalidation'],
                        Resource: [
                            `arn:aws:cloudfront::\${aws:accountId}:distribution/\${cf:${system}-\${sls:stage}-client-cfstack.WebDistributionId}`,
                        ],
                    },
                    {
                        Effect: 'Allow',
                        Action: [
                            'dynamodb:BatchGetItem',
                            'dynamodb:BatchWriteItem',
                            'dynamodb:UpdateItem',
                        ],
                        Resource: [
                            { 'Fn::GetAtt': ['SharedCacheTable', 'Arn'] },
                        ],
                    },
                ],
            },
        },
        environment: {
            AWS_LAMBDA_EXEC_WRAPPER: '/opt/bootstrap',
            AWS_LWA_PORT: '3000',
            // HOME: '/tmp',
            TZ: 'Asia/Tokyo',
            NODE_ENV: 'production',
            CORS_HEADER_ORIGIN: 'https://v3.sotetsu-lab.com',
            DATABASE_URL:
                'postgresql://${self:custom.databaseSecrets.username}:${self:custom.databaseSecrets.password}@${self:custom.databaseSecrets.host}:${self:custom.databaseSecrets.port}/${self:custom.databaseSecrets.dbname}',
            SUPABASE_URL: '${ssm:sotetsu-lab-v3-supabase-url}',
            SOCKET_BROADCAST_FUNCTION_NAME: `${system}-\${sls:stage}-socket-broadcast-lambda`,
            CDN_DISTRIBUTION_ID: `\${cf:${system}-\${sls:stage}-client-cfstack.WebDistributionId}`,
            SHARED_CACHE_TABLE_NAME: { Ref: 'SharedCacheTable' },
        },
    },
    // import the function via paths
    functions: {
        // app: {
        //     name: '${param:prefix}-lambda',
        //     url: true,
        //     image: {
        //         name: 'app',
        //     },
        //     memorySize: 1769,
        //     timeout: 25,
        //     // reservedConcurrency: 1000,
        //     environment: {
        //         HOME: '/tmp',
        //         NODE_ENV: 'production',
        //         CORS_HEADER_ORIGIN: 'https://v3.sotetsu-lab.com',
        //         DATABASE_URL:
        //             'postgresql://${self:custom.databaseSecrets.username}:${self:custom.databaseSecrets.password}@${ssm:sotetsu-lab-v3-database-rds-proxy-host-param}/sotetsu_lab_v3',
        //         COGNITO_USERPOOL_ID:
        //             '${ssm:sotetsu-lab-v3-auth-cognito-userpool-id}',
        //     },
        //     events: [
        //         // {
        //         //     httpApi: '*',
        //         // },
        //     ],
        // },
        app: {
            handler: `dist/run.sh`,
            name: '${param:prefix}-lambda',
            // url: true,
            url: {
                authorizer: 'aws_iam',
            },
            package: {
                patterns: ['!**', 'dist/**'],
            },
        },
    },
    package: { individually: true },
    params: {
        default: {
            prefix: `${system}-\${sls:stage}-api`,
        },
    },
    custom: {
        databaseSecrets:
            '${ssm:/aws/reference/secretsmanager/sotetsu-lab-v3-database-supabase-secrets}',
        deploymentBucket: {
            blockPublicAccess: true,
        },
        'serverless-layers': [
            {
                default: {
                    dependenciesPath: 'package.json',
                },
            },
            {
                lambdaWebAdapter: {
                    arn: 'arn:aws:lambda:ap-northeast-1:753240598075:layer:LambdaAdapterLayerArm64:23',
                },
            },
        ],
        warmup: {
            defaultWarmer: {
                enabled: false,
                name: '${param:prefix}-warmup-lambda',
                vpc: false,
                events: [
                    {
                        schedule: 'cron(0/5 0-14 ? * * *)',
                    },
                    {
                        schedule: 'cron(0/5 21-23 ? * * *)',
                    },
                ],
                concurrency: 40,
                logRetentionInDays: 7,
            },
        },
    },
    resources: {
        Conditions: alarms.Conditions,
        Resources: {
            ...alarms.Resources,
            ...sharedCacheAlarms,
            SharedCacheTable: {
                Type: 'AWS::DynamoDB::Table',
                Properties: {
                    TableName: '${param:prefix}-shared-cache-table',
                    BillingMode: 'PAY_PER_REQUEST',
                    AttributeDefinitions: [
                        { AttributeName: 'pk', AttributeType: 'S' },
                    ],
                    KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
                    TimeToLiveSpecification: {
                        AttributeName: 'expiresAt',
                        Enabled: true,
                    },
                },
            },
            AppCloudFrontDistribution: {
                Type: 'AWS::CloudFront::Distribution',
                Properties: {
                    DistributionConfig: {
                        Enabled: true,
                        HttpVersion: 'http2and3',
                        Aliases: ['api.sotetsu-lab.com'],
                        ViewerCertificate: {
                            AcmCertificateArn:
                                'arn:aws:acm:us-east-1:442730633672:certificate/1c93cef5-5e62-4b35-a5ac-321040f3ff1b',
                            MinimumProtocolVersion: 'TLSv1.2_2021',
                            SslSupportMethod: 'sni-only',
                        },
                        Origins: [
                            {
                                Id: 'Sotetsu Lab v3 API Lambda Function URL',
                                DomainName: {
                                    'Fn::Join': [
                                        '',
                                        {
                                            'Fn::Split': [
                                                '/',
                                                {
                                                    'Fn::Join': [
                                                        '',
                                                        {
                                                            'Fn::Split': [
                                                                'https://',
                                                                {
                                                                    'Fn::GetAtt':
                                                                        [
                                                                            'AppLambdaFunctionUrl',
                                                                            'FunctionUrl',
                                                                        ],
                                                                },
                                                            ],
                                                        },
                                                    ],
                                                },
                                            ],
                                        },
                                    ],
                                },
                                OriginAccessControlId: {
                                    Ref: 'AppCloudFrontOriginAccessConrtolToLambdaFunctionURL',
                                },
                                CustomOriginConfig: {
                                    OriginProtocolPolicy: 'https-only',
                                    OriginSSLProtocols: ['TLSv1.2'],
                                },
                            },
                        ],
                        DefaultCacheBehavior: {
                            TargetOriginId:
                                'Sotetsu Lab v3 API Lambda Function URL',
                            CachePolicyId: { Ref: 'AppCloudFrontCachePolicy' },
                            OriginRequestPolicyId:
                                'b689b0a8-53d0-40ab-baf2-68738e2966ac',
                            ResponseHeadersPolicyId:
                                'eaab4381-ed33-4a86-88ca-d9558dc6cd63',
                            ViewerProtocolPolicy: 'redirect-to-https',
                            AllowedMethods: [
                                'GET',
                                'HEAD',
                                'OPTIONS',
                                'PUT',
                                'POST',
                                'PATCH',
                                'DELETE',
                            ],
                            Compress: true,
                        },
                        // 同時実行の山（1 ブラウザが 128 本を一斉に取りに来る）の出どころを調べるため、
                        // アクセスログを S3 に出す（2026-10-14）
                        Logging: {
                            Bucket: {
                                'Fn::GetAtt': [
                                    'AppCloudFrontAccessLogBucket',
                                    'DomainName',
                                ],
                            },
                            IncludeCookies: false,
                            Prefix: 'api/',
                        },
                    },
                },
            },
            AppCloudFrontAccessLogBucket: {
                Type: 'AWS::S3::Bucket',
                Properties: {
                    BucketName: '${param:prefix}-cloudfront-access-log-bucket',
                    // CloudFront は ACL でログを書き込むので、ACL を無効（BucketOwnerEnforced）にできない
                    OwnershipControls: {
                        Rules: [{ ObjectOwnership: 'BucketOwnerPreferred' }],
                    },
                    PublicAccessBlockConfiguration: {
                        BlockPublicAcls: true,
                        BlockPublicPolicy: true,
                        IgnorePublicAcls: true,
                        RestrictPublicBuckets: true,
                    },
                    BucketEncryption: {
                        ServerSideEncryptionConfiguration: [
                            {
                                ServerSideEncryptionByDefault: {
                                    SSEAlgorithm: 'AES256',
                                },
                            },
                        ],
                    },
                    LifecycleConfiguration: {
                        Rules: [
                            {
                                Id: 'ExpireAccessLogs',
                                Status: 'Enabled',
                                ExpirationInDays: 30,
                            },
                        ],
                    },
                },
            },
            AppCloudFrontOriginAccessConrtolToLambdaFunctionURL: {
                Type: 'AWS::CloudFront::OriginAccessControl',
                Properties: {
                    OriginAccessControlConfig: {
                        Name: 'Sotetsu Lab v3 API Lambda Function URL',
                        OriginAccessControlOriginType: 'lambda',
                        SigningBehavior: 'always',
                        SigningProtocol: 'sigv4',
                    },
                },
            },
            AppCloudFrontCachePolicy: {
                Type: 'AWS::CloudFront::CachePolicy',
                Properties: {
                    CachePolicyConfig: {
                        Name: 'Sotetsu_Lab_v3_API_CloudFront_Cache_Policy',
                        // MinTTL が 0 より大きいと、private / no-store の返答でも CloudFront が
                        // その秒数キャッシュし、認証を通らずに返してしまう（2026-10-07）。
                        DefaultTTL: 0,
                        MaxTTL: 31536000,
                        MinTTL: 0,
                        ParametersInCacheKeyAndForwardedToOrigin: {
                            HeadersConfig: {
                                HeaderBehavior: 'none',
                            },
                            CookiesConfig: {
                                CookieBehavior: 'none',
                            },
                            QueryStringsConfig: {
                                QueryStringBehavior: 'all',
                            },
                            EnableAcceptEncodingGzip: true,
                            EnableAcceptEncodingBrotli: true,
                        },
                    },
                },
            },
            AppLambdaPermissionFromCloudFront: {
                Type: 'AWS::Lambda::Permission',
                Properties: {
                    FunctionName: { Ref: 'AppLambdaFunction' },
                    FunctionUrlAuthType: 'AWS_IAM',
                    Action: 'lambda:InvokeFunctionUrl',
                    Principal: 'cloudfront.amazonaws.com',
                    SourceArn: {
                        'Fn::Join': [
                            '',
                            [
                                'arn:aws:cloudfront::${aws:accountId}:distribution/',
                                { Ref: 'AppCloudFrontDistribution' },
                            ],
                        ],
                    },
                },
            },
        },
    },
};

module.exports = serverlessConfiguration;
