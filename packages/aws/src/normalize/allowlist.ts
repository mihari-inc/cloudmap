// SPDX-License-Identifier: MIT

/**
 * The raw allowlist this provider scrubs with.
 *
 * It is the engine's `DEFAULT_RAW_ALLOWLIST` extended, through the engine's own
 * `mergeAllowlist()`, with the types this provider emits that the shared table
 * does not yet name. The rule stays the engine's: a type without an entry keeps
 * nothing, so a new handler that forgets its entry ships an empty `raw` rather
 * than an unfiltered API response.
 *
 * Nothing here ever lists a field that can carry a secret: Lambda `Environment`,
 * ECS `environment`/`command` and EC2 `UserData` are absent from the shared
 * table by design and are not reintroduced. Three FR-DIS-15 fields are left out
 * for the same reason — the EventBridge bus `Policy`, the OpenSearch
 * `AccessPolicies` and the WAFv2 `Rules[].Statement` bodies are IAM-shaped
 * documents that can name principals and addresses the map has no use for.
 */
import { DEFAULT_RAW_ALLOWLIST, mergeAllowlist } from '@mihari/cloudmap';
import type { RawAllowlist, RawAllowlistRule } from '@mihari/cloudmap';

/**
 * The member the provider writes the environment-variable NAMES into.
 *
 * The values never enter the object: the handler reads them, compares them in
 * memory against the ARN index and discards them (05-TECH-DOC.md §7.1). Keeping
 * the names in a member of the provider's own making is safer than allowlisting
 * `Environment` / `environment`, which the shared table drops on purpose.
 */
export const ENV_NAMES_FIELD = 'envNames';

/** A rule with extra `keep` entries appended; the base rule is never modified. */
const extend = (type: string, extra: readonly string[]): RawAllowlistRule => {
  const base = DEFAULT_RAW_ALLOWLIST[type];
  return Object.freeze({ ...base, keep: Object.freeze([...(base?.keep ?? []), ...extra]) });
};

/** A copy of another type's rule, for a type the same API describes under a different name. */
const sameAs = (type: string): RawAllowlistRule => extend(type, []);

/** Types this provider emits that the engine's shared allowlist does not cover. */
export const AWS_PROVIDER_RAW_RULES: RawAllowlist = Object.freeze({
  'AWS::EC2::VPNGateway': Object.freeze({
    keep: Object.freeze(['VpnGatewayId', 'State', 'Type', 'AvailabilityZone', 'AmazonSideAsn', 'VpcAttachments']),
  }),
  'AWS::EC2::TransitGatewayAttachment': Object.freeze({
    keep: Object.freeze([
      'TransitGatewayAttachmentId',
      'TransitGatewayId',
      'TransitGatewayOwnerId',
      'ResourceOwnerId',
      'ResourceType',
      'ResourceId',
      'State',
      'Association',
      'CreationTime',
    ]),
  }),
  'AWS::ECS::Task': Object.freeze({
    keep: Object.freeze([
      'taskArn',
      'taskDefinitionArn',
      'clusterArn',
      'group',
      'lastStatus',
      'desiredStatus',
      'healthStatus',
      'launchType',
      'platformVersion',
      'cpu',
      'memory',
      'availabilityZone',
      'connectivity',
      'startedAt',
      'createdAt',
      'capacityProviderName',
      'attachments[].type',
      'attachments[].status',
      'attachments[].details',
      'containers[].name',
      'containers[].lastStatus',
      'containers[].healthStatus',
      'containers[].image',
      'containers[].networkInterfaces',
    ]),
  }),
  'AWS::Lambda::Function': extend('AWS::Lambda::Function', [ENV_NAMES_FIELD]),
  'AWS::ECS::Service': extend('AWS::ECS::Service', [ENV_NAMES_FIELD]),
  'AWS::FSx::FileSystem': Object.freeze({
    keep: Object.freeze([
      'FileSystemId',
      'ResourceARN',
      'FileSystemType',
      'FileSystemTypeVersion',
      'Lifecycle',
      'StorageCapacity',
      'StorageType',
      'VpcId',
      'SubnetIds',
      'NetworkInterfaceIds',
      'DNSName',
      'KmsKeyId',
      'CreationTime',
      'OwnerId',
    ]),
  }),
  'AWS::Redshift::Cluster': Object.freeze({
    keep: Object.freeze([
      'ClusterIdentifier',
      'ClusterStatus',
      'ClusterAvailabilityStatus',
      'NodeType',
      'NumberOfNodes',
      'ClusterVersion',
      'DBName',
      'Endpoint.Address',
      'Endpoint.Port',
      'VpcId',
      'ClusterSubnetGroupName',
      'VpcSecurityGroups',
      'AvailabilityZone',
      'PubliclyAccessible',
      'Encrypted',
      'KmsKeyId',
      'ClusterCreateTime',
      'MultiAZ',
    ]),
  }),
  'AWS::OpenSearchService::Domain': Object.freeze({
    keep: Object.freeze([
      'DomainId',
      'DomainName',
      'ARN',
      'Created',
      'Deleted',
      'Processing',
      'EngineVersion',
      'Endpoint',
      'Endpoints',
      'ClusterConfig',
      'EBSOptions',
      'VPCOptions',
      'EncryptionAtRestOptions',
      'NodeToNodeEncryptionOptions',
      'DomainEndpointOptions',
      'IPAddressType',
    ]),
  }),
  'AWS::Events::EventBus': Object.freeze({
    keep: Object.freeze(['Name', 'Arn', 'Description', 'CreationTime', 'LastModifiedTime']),
  }),
  'AWS::WAFv2::WebACL': Object.freeze({
    keep: Object.freeze(['Name', 'Id', 'ARN', 'Description', 'Capacity', 'DefaultAction', 'Rules[].Name', 'Rules[].Priority', 'Rules[].Action']),
  }),
  'AWS::DirectConnect::Connection': Object.freeze({
    keep: Object.freeze([
      'connectionId',
      'connectionName',
      'connectionState',
      'region',
      'location',
      'bandwidth',
      'vlan',
      'ownerAccount',
      'partnerName',
      'providerName',
      'awsDevice',
      'awsDeviceV2',
      'awsLogicalDeviceId',
      'jumboFrameCapable',
      'lagId',
      'macSecCapable',
      'encryptionMode',
    ]),
  }),
  'AWS::EC2::VPNConnection': Object.freeze({
    keep: Object.freeze(['VpnConnectionId', 'State', 'Type', 'Category', 'CustomerGatewayId', 'VpnGatewayId', 'TransitGatewayId', 'Routes', 'Options']),
  }),
  'AWS::EC2::CustomerGateway': Object.freeze({
    keep: Object.freeze(['CustomerGatewayId', 'State', 'Type', 'IpAddress', 'BgpAsn', 'BgpAsnExtended', 'DeviceName', 'CertificateArn']),
  }),
  // DocumentDB and Neptune answer the RDS API, so they keep the RDS fields; the
  // allowlist is looked up by type and cannot follow the ARN's `rds:` prefix.
  'AWS::DocDB::DBCluster': sameAs('AWS::RDS::DBCluster'),
  'AWS::DocDB::DBInstance': sameAs('AWS::RDS::DBInstance'),
  'AWS::Neptune::DBCluster': sameAs('AWS::RDS::DBCluster'),
  'AWS::Neptune::DBInstance': sameAs('AWS::RDS::DBInstance'),
  'AWS::ApiGateway::DomainName': Object.freeze({
    keep: Object.freeze([
      'domainName',
      'regionalDomainName',
      'distributionDomainName',
      'endpointConfiguration',
      'domainNameStatus',
      'securityPolicy',
      'certificateArn',
      'regionalCertificateArn',
    ]),
  }),
});

/** The engine allowlist plus {@link AWS_PROVIDER_RAW_RULES}. */
export const AWS_RAW_ALLOWLIST: RawAllowlist = mergeAllowlist(DEFAULT_RAW_ALLOWLIST, AWS_PROVIDER_RAW_RULES);
