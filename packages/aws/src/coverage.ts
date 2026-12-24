// SPDX-License-Identifier: MIT

/**
 * What this provider can read, published as data.
 *
 * ## Why a provider publishes its own catalogue
 *
 * The coverage matrix of 06-TASK-LIST.md P5-APP-1 answers a question an operator
 * asks before trusting the map at all: is something missing, and is it missing
 * because we were denied, because the customer excluded it, or because nobody
 * looked? The first two are answered by the `Coverage` rows a run produces. The
 * third cannot be: a service no run has ever mentioned leaves no trace. The app
 * therefore needs a list of what the running provider *could* have read, and it
 * has to come from the provider — a list maintained in the app would drift the
 * first time a handler shipped.
 *
 * ## Two names per service, on purpose
 *
 * A coverage row carries the {@link ServiceKey} the handler stamps on it
 * (`efs`, `opensearch`, `eventbridge`). The rows the tagging index pass emits
 * for services with no handler carry the ARN prefix instead
 * (`elasticfilesystem`, `es`, `events`), because that is all an ARN has. Both
 * spellings therefore reach the matrix, and {@link CoverageService.arnService}
 * is what lets the app fold them into one row rather than showing a service
 * twice under two names.
 *
 * Nothing here performs a call or reads a credential: it is a frozen table.
 */
import { DISCOVERY_SERVICES } from './api/operations.js';
import type { ServiceKey } from './api/operations.js';

/**
 * How completely this provider reads a service.
 *
 * `partial` is not a failure: it means the handler deliberately leaves something
 * out — a sub-resource that has no kind in the taxonomy, or a scope served from
 * another region — and {@link CoverageService.note} says what, so the matrix can
 * show the caveat instead of implying completeness.
 */
export type CoverageSupport = 'supported' | 'partial' | 'unsupported';

/** One row of the published catalogue. */
export interface CoverageService {
  readonly provider: 'aws';
  /** The `service` value a coverage row from this service's handler carries. */
  readonly service: ServiceKey;
  /** The ARN prefix the same service uses, which the tagging index reports it under. */
  readonly arnService: string;
  readonly support: CoverageSupport;
  /** CloudFormation types this provider emits for the service; empty for the non-discovery passes. */
  readonly types: readonly string[];
  /** Required whenever `support` is not `supported`: what is left out, and why. */
  readonly note?: string;
}

const row = (
  service: ServiceKey,
  arnService: string,
  types: readonly string[],
  extra: { readonly support?: CoverageSupport; readonly note?: string } = {},
): CoverageService =>
  Object.freeze({
    provider: 'aws' as const,
    service,
    arnService,
    support: extra.support ?? 'supported',
    types: Object.freeze([...types]),
    ...(extra.note === undefined ? {} : { note: extra.note }),
  });

/**
 * Every service the provider talks to, in catalogue order.
 *
 * The three passes that produce no node — `sts`, `tag`, `account` — are rows too:
 * they emit coverage of their own, and an operator who sees `tag: denied` in the
 * matrix needs to find the service that row belongs to.
 */
export const AWS_COVERAGE: readonly CoverageService[] = Object.freeze([
  row('sts', 'sts', [], { support: 'partial', note: 'identity only: the caller ARN, the account and the partition' }),
  row('tag', 'tag', [], {
    support: 'partial',
    note: 'the index pass; it lists tagged ARNs only, so an untagged resource of a service without a handler stays invisible',
  }),
  row('account', 'account', [], { support: 'partial', note: 'optional opt-in-region lookup; a denial is a silent skip' }),
  row('ec2', 'ec2', [
    'AWS::EC2::VPC',
    'AWS::EC2::Subnet',
    'AWS::EC2::SecurityGroup',
    'AWS::EC2::NetworkAcl',
    'AWS::EC2::RouteTable',
    'AWS::EC2::InternetGateway',
    'AWS::EC2::NatGateway',
    'AWS::EC2::VPNGateway',
    'AWS::EC2::VPNConnection',
    'AWS::EC2::CustomerGateway',
    'AWS::EC2::TransitGateway',
    'AWS::EC2::TransitGatewayAttachment',
    'AWS::EC2::VPCEndpoint',
    'AWS::EC2::VPCPeeringConnection',
    'AWS::EC2::Instance',
    'AWS::EC2::NetworkInterface',
    'AWS::EC2::Volume',
    'AWS::EC2::EIP',
  ]),
  row('elbv2', 'elasticloadbalancing', [
    'AWS::ElasticLoadBalancingV2::LoadBalancer',
    'AWS::ElasticLoadBalancingV2::TargetGroup',
  ]),
  row('autoscaling', 'autoscaling', ['AWS::AutoScaling::AutoScalingGroup']),
  row('ecs', 'ecs', ['AWS::ECS::Cluster', 'AWS::ECS::Service', 'AWS::ECS::Task']),
  row('eks', 'eks', ['AWS::EKS::Cluster', 'AWS::EKS::Nodegroup']),
  row('rds', 'rds', [
    'AWS::RDS::DBInstance',
    'AWS::RDS::DBCluster',
    'AWS::DocDB::DBCluster',
    'AWS::DocDB::DBInstance',
    'AWS::Neptune::DBCluster',
    'AWS::Neptune::DBInstance',
  ]),
  row('lambda', 'lambda', ['AWS::Lambda::Function']),
  row('s3', 's3', ['AWS::S3::Bucket']),
  row('sqs', 'sqs', ['AWS::SQS::Queue']),
  row('sns', 'sns', ['AWS::SNS::Topic']),
  row('dynamodb', 'dynamodb', ['AWS::DynamoDB::Table']),
  row('cloudfront', 'cloudfront', ['AWS::CloudFront::Distribution']),
  row('route53', 'route53', ['AWS::Route53::HostedZone', 'AWS::Route53::RecordSet']),
  row('elasticache', 'elasticache', ['AWS::ElastiCache::CacheCluster', 'AWS::ElastiCache::ReplicationGroup']),
  row('apigateway', 'apigateway', ['AWS::ApiGateway::RestApi', 'AWS::ApiGatewayV2::Api', 'AWS::ApiGateway::DomainName']),
  row('efs', 'elasticfilesystem', ['AWS::EFS::FileSystem'], {
    support: 'partial',
    note: 'mount targets are read for placement and addresses but are not nodes; access points are not read',
  }),
  row('fsx', 'fsx', ['AWS::FSx::FileSystem']),
  row('redshift', 'redshift', ['AWS::Redshift::Cluster']),
  row('opensearch', 'es', ['AWS::OpenSearchService::Domain']),
  row('kinesis', 'kinesis', ['AWS::Kinesis::Stream'], {
    support: 'partial',
    note: 'data streams only; Firehose delivery streams and Video Streams have no handler',
  }),
  row('eventbridge', 'events', ['AWS::Events::EventBus'], {
    support: 'partial',
    note: 'event buses only; a rule is a routing expression with no kind in the taxonomy and is not a node',
  }),
  row('wafv2', 'wafv2', ['AWS::WAFv2::WebACL'], {
    support: 'partial',
    note: 'regional Web ACLs only; the CLOUDFRONT scope is served from us-east-1 and reaches the map through the distribution',
  }),
  row('acm', 'acm', ['AWS::CertificateManager::Certificate']),
  row('ecr', 'ecr', ['AWS::ECR::Repository'], {
    support: 'partial',
    note: 'repositories only; no image is listed or pulled',
  }),
  row('directconnect', 'directconnect', ['AWS::DirectConnect::Connection'], {
    support: 'partial',
    note: 'connections only; a virtual interface has no row in the bundled CloudFormation registry',
  }),
]);

const BY_SERVICE: ReadonlyMap<string, CoverageService> = new Map(AWS_COVERAGE.map((entry) => [entry.service, entry]));

const BY_ARN_SERVICE: ReadonlyMap<string, CoverageService> = new Map(AWS_COVERAGE.map((entry) => [entry.arnService, entry]));

/**
 * The service list the coverage matrix fills its holes from.
 *
 * Only services that produce nodes are in it: `sts`, `tag` and `account` report
 * coverage of their own but a matrix cell saying "identity: not seen" would be
 * noise, and a service the provider cannot read at all must never be listed —
 * `unobserved` would then read as a gap the operator could close, which it is not.
 *
 * @returns the service names, sorted and unique.
 */
export const awsCoverageCatalogue = (): readonly string[] =>
  Object.freeze(
    AWS_COVERAGE.filter((entry) => entry.support !== 'unsupported' && DISCOVERY_SERVICES.includes(entry.service))
      .map((entry) => entry.service)
      .sort(),
  );

/**
 * Looks a catalogue row up.
 *
 * @param service - a {@link ServiceKey} or the ARN prefix a tagging-index
 *   coverage row carries (`elasticfilesystem` for `efs`).
 * @returns the row, or `undefined` when this provider does not know the service.
 */
export const awsCoverageOf = (service: string): CoverageService | undefined =>
  BY_SERVICE.get(service) ?? BY_ARN_SERVICE.get(service);
