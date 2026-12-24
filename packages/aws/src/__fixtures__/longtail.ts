// SPDX-License-Identifier: MIT

/**
 * Recorded responses for the FR-DIS-15 long tail.
 *
 * Same form as `estate.ts`: a `RecordedResponses` map replayed through the
 * {@link AwsApi} port by `createRecordedApi`. Nothing here was captured from a
 * live account — the member names and their shapes are transcribed from the
 * `dist-types` of the pinned `@aws-sdk/client-*` 3.1127.0 packages, so a field
 * a handler reads exists in the SDK model rather than in a guess.
 *
 * The file is also the policy evidence: `policy-coverage.test.ts` replays a scan
 * over `LONGTAIL_FIXTURE` merged with the estate and asserts that the set of IAM
 * actions the run issued equals the shipped policy exactly. An operation with no
 * fixture entry is therefore an unexercised grant, and CI says so.
 */
import type { RecordedResponses } from '../testing.js';
import { ESTATE_FIXTURE } from './estate.js';

const ARN = 'arn:aws:';
const REGION = 'eu-west-1';
const ACCOUNT = '123456789012';

const EFS_ARN = `${ARN}elasticfilesystem:${REGION}:${ACCOUNT}:file-system/fs-0abc`;
const FSX_ARN = `${ARN}fsx:${REGION}:${ACCOUNT}:file-system/fs-1234`;
const REDSHIFT_ARN = `${ARN}redshift:${REGION}:${ACCOUNT}:cluster:analytics`;
const OPENSEARCH_ARN = `${ARN}es:${REGION}:${ACCOUNT}:domain/logs`;
const KINESIS_ARN = `${ARN}kinesis:${REGION}:${ACCOUNT}:stream/events`;
const EVENT_BUS_ARN = `${ARN}events:${REGION}:${ACCOUNT}:event-bus/orders`;
const WEB_ACL_ARN = `${ARN}wafv2:${REGION}:${ACCOUNT}:regional/webacl/edge/a1b2c3`;
const CERTIFICATE_ARN = `${ARN}acm:${REGION}:${ACCOUNT}:certificate/2f1c-4d0e`;
const REPOSITORY_ARN = `${ARN}ecr:${REGION}:${ACCOUNT}:repository/web`;
const CONNECTION_ARN = `${ARN}directconnect:${REGION}:${ACCOUNT}:dxcon/dxcon-0abc`;
const NETWORK_ACL_ARN = `${ARN}ec2:${REGION}:${ACCOUNT}:network-acl/acl-1`;
const VPC_ENDPOINT_ARN = `${ARN}ec2:${REGION}:${ACCOUNT}:vpc-endpoint/vpce-1`;
const TRANSIT_GATEWAY_ARN = `${ARN}ec2:${REGION}:${ACCOUNT}:transit-gateway/tgw-1`;
const VPN_CONNECTION_ARN = `${ARN}ec2:${REGION}:${ACCOUNT}:vpn-connection/vpn-1`;
const CUSTOMER_GATEWAY_ARN = `${ARN}ec2:${REGION}:${ACCOUNT}:customer-gateway/cgw-1`;
const DOCDB_CLUSTER_ARN = `${ARN}rds:${REGION}:${ACCOUNT}:cluster:docs`;
const DOCDB_INSTANCE_ARN = `${ARN}rds:${REGION}:${ACCOUNT}:db:docs-1`;
const NEPTUNE_CLUSTER_ARN = `${ARN}rds:${REGION}:${ACCOUNT}:cluster:graph`;

/** The load balancer the WAF and the certificate both point at; the estate owns the node. */
const PROTECTED_ALB_ARN = `${ARN}elasticloadbalancing:${REGION}:${ACCOUNT}:loadbalancer/app/web/50dc6c495c0c9188`;

const GIGABYTE = 1024 ** 3;

/** ARNs the long-tail fixture contains, for assertions. */
export const LONGTAIL_ARNS = Object.freeze({
  fileSystem: EFS_ARN,
  fsxFileSystem: FSX_ARN,
  redshiftCluster: REDSHIFT_ARN,
  openSearchDomain: OPENSEARCH_ARN,
  stream: KINESIS_ARN,
  eventBus: EVENT_BUS_ARN,
  webAcl: WEB_ACL_ARN,
  certificate: CERTIFICATE_ARN,
  repository: REPOSITORY_ARN,
  dxConnection: CONNECTION_ARN,
  networkAcl: NETWORK_ACL_ARN,
  vpcEndpoint: VPC_ENDPOINT_ARN,
  transitGateway: TRANSIT_GATEWAY_ARN,
  vpnConnection: VPN_CONNECTION_ARN,
  customerGateway: CUSTOMER_GATEWAY_ARN,
  docDbCluster: DOCDB_CLUSTER_ARN,
  docDbInstance: DOCDB_INSTANCE_ARN,
  neptuneCluster: NEPTUNE_CLUSTER_ARN,
  protectedLoadBalancer: PROTECTED_ALB_ARN,
});

/** Elastic File System: one file system with two mount targets, one per subnet. */
export const EFS_FIXTURE: RecordedResponses = Object.freeze({
  'efs:DescribeFileSystems': {
    FileSystems: [
      {
        OwnerId: ACCOUNT,
        CreationToken: 'shared-state',
        FileSystemId: 'fs-0abc',
        FileSystemArn: EFS_ARN,
        CreationTime: '2026-01-01T00:00:00.000Z',
        LifeCycleState: 'available',
        Name: 'shared-state',
        NumberOfMountTargets: 2,
        SizeInBytes: { Value: 10 * GIGABYTE },
        PerformanceMode: 'generalPurpose',
        ThroughputMode: 'elastic',
        Encrypted: true,
        Tags: [{ Key: 'env', Value: 'prod' }],
      },
    ],
  },
  'efs:DescribeMountTargets': {
    MountTargets: [
      {
        OwnerId: ACCOUNT,
        MountTargetId: 'fsmt-1',
        FileSystemId: 'fs-0abc',
        SubnetId: 'subnet-a',
        VpcId: 'vpc-1',
        IpAddress: '10.0.1.10',
        LifeCycleState: 'available',
        AvailabilityZoneName: 'eu-west-1a',
      },
      {
        OwnerId: ACCOUNT,
        MountTargetId: 'fsmt-2',
        FileSystemId: 'fs-0abc',
        SubnetId: 'subnet-b',
        VpcId: 'vpc-1',
        IpAddress: '10.0.2.10',
        LifeCycleState: 'available',
        AvailabilityZoneName: 'eu-west-1b',
      },
    ],
  },
});

/** FSx for Windows File Server: one file system in one subnet. */
export const FSX_FIXTURE: RecordedResponses = Object.freeze({
  'fsx:DescribeFileSystems': {
    FileSystems: [
      {
        OwnerId: ACCOUNT,
        CreationTime: '2026-01-01T00:00:00.000Z',
        FileSystemId: 'fs-1234',
        FileSystemType: 'WINDOWS',
        Lifecycle: 'AVAILABLE',
        StorageCapacity: 300,
        StorageType: 'SSD',
        VpcId: 'vpc-1',
        SubnetIds: ['subnet-a'],
        DNSName: 'amznfsx1234.corp.example',
        ResourceARN: FSX_ARN,
        Tags: [{ Key: 'Name', Value: 'home-shares' }],
      },
    ],
  },
});

/** Redshift: one two-node cluster in a subnet group that spans two subnets. */
export const REDSHIFT_FIXTURE: RecordedResponses = Object.freeze({
  'redshift:DescribeClusters': {
    Clusters: [
      {
        ClusterIdentifier: 'analytics',
        NodeType: 'ra3.xlplus',
        ClusterStatus: 'available',
        DBName: 'warehouse',
        Endpoint: { Address: 'analytics.abc.eu-west-1.redshift.amazonaws.com', Port: 5439 },
        ClusterCreateTime: '2026-01-01T00:00:00.000Z',
        VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-db', Status: 'active' }],
        ClusterSubnetGroupName: 'analytics-subnets',
        VpcId: 'vpc-1',
        AvailabilityZone: 'eu-west-1a',
        NumberOfNodes: 2,
        PubliclyAccessible: false,
        Encrypted: true,
        Tags: [{ Key: 'env', Value: 'prod' }],
      },
    ],
  },
  'redshift:DescribeClusterSubnetGroups': {
    ClusterSubnetGroups: [
      {
        ClusterSubnetGroupName: 'analytics-subnets',
        VpcId: 'vpc-1',
        SubnetGroupStatus: 'Complete',
        Subnets: [{ SubnetIdentifier: 'subnet-a' }, { SubnetIdentifier: 'subnet-b' }],
      },
    ],
  },
});

/** OpenSearch Service: one VPC domain of three nodes. */
export const OPENSEARCH_FIXTURE: RecordedResponses = Object.freeze({
  'opensearch:ListDomainNames': { DomainNames: [{ DomainName: 'logs', EngineType: 'OpenSearch' }] },
  'opensearch:DescribeDomains': {
    DomainStatusList: [
      {
        DomainId: `${ACCOUNT}/logs`,
        DomainName: 'logs',
        ARN: OPENSEARCH_ARN,
        Created: true,
        Deleted: false,
        Processing: false,
        EngineVersion: 'OpenSearch_2.13',
        Endpoints: { vpc: 'vpc-logs-abc.eu-west-1.es.amazonaws.com' },
        ClusterConfig: { InstanceType: 'm6g.large.search', InstanceCount: 3 },
        EBSOptions: { EBSEnabled: true, VolumeSize: 100 },
        VPCOptions: {
          VPCId: 'vpc-1',
          SubnetIds: ['subnet-a'],
          SecurityGroupIds: ['sg-db'],
          AvailabilityZones: ['eu-west-1a'],
        },
      },
    ],
  },
});

/** Kinesis Data Streams: one on-demand stream. */
export const KINESIS_FIXTURE: RecordedResponses = Object.freeze({
  'kinesis:ListStreams': {
    StreamNames: ['events'],
    HasMoreStreams: false,
    StreamSummaries: [
      {
        StreamName: 'events',
        StreamARN: KINESIS_ARN,
        StreamStatus: 'ACTIVE',
        StreamModeDetails: { StreamMode: 'ON_DEMAND' },
        StreamCreationTimestamp: '2026-01-01T00:00:00.000Z',
      },
    ],
  },
  'kinesis:DescribeStreamSummary': {
    StreamDescriptionSummary: {
      StreamName: 'events',
      StreamARN: KINESIS_ARN,
      StreamStatus: 'ACTIVE',
      StreamModeDetails: { StreamMode: 'ON_DEMAND' },
      RetentionPeriodHours: 24,
      OpenShardCount: 4,
      StreamCreationTimestamp: '2026-01-01T00:00:00.000Z',
      EnhancedMonitoring: [],
    },
  },
});

/** EventBridge: one custom bus. */
export const EVENTBRIDGE_FIXTURE: RecordedResponses = Object.freeze({
  'eventbridge:ListEventBuses': {
    EventBuses: [
      {
        Name: 'orders',
        Arn: EVENT_BUS_ARN,
        Description: 'order domain events',
        CreationTime: '2026-01-01T00:00:00.000Z',
        LastModifiedTime: '2026-01-01T00:00:00.000Z',
      },
    ],
  },
});

/** WAFv2: one regional Web ACL, associated with the estate's application load balancer. */
export const WAFV2_FIXTURE: RecordedResponses = Object.freeze({
  'wafv2:ListWebACLs': {
    WebACLs: [{ Name: 'edge', Id: 'a1b2c3', ARN: WEB_ACL_ARN, Description: 'edge rules', LockToken: 'lt-1' }],
  },
  'wafv2:GetWebACL': {
    WebACL: {
      Name: 'edge',
      Id: 'a1b2c3',
      ARN: WEB_ACL_ARN,
      DefaultAction: { Allow: {} },
      Description: 'edge rules',
      Capacity: 50,
      Rules: [{ Name: 'rate-limit' }, { Name: 'geo-block' }],
    },
    LockToken: 'lt-1',
  },
  'wafv2:ListResourcesForWebACL': { ResourceArns: [PROTECTED_ALB_ARN] },
});

/** ACM: one issued certificate in use by the estate's application load balancer. */
export const ACM_FIXTURE: RecordedResponses = Object.freeze({
  'acm:ListCertificates': {
    CertificateSummaryList: [
      { CertificateArn: CERTIFICATE_ARN, DomainName: 'api.example.com', Status: 'ISSUED', InUse: true },
    ],
  },
  'acm:DescribeCertificate': {
    Certificate: {
      CertificateArn: CERTIFICATE_ARN,
      DomainName: 'api.example.com',
      SubjectAlternativeNames: ['api.example.com', 'www.example.com'],
      Status: 'ISSUED',
      Type: 'AMAZON_ISSUED',
      KeyAlgorithm: 'RSA_2048',
      CreatedAt: '2026-01-01T00:00:00.000Z',
      IssuedAt: '2026-01-01T00:00:00.000Z',
      NotBefore: '2026-01-01T00:00:00.000Z',
      NotAfter: '2027-01-01T00:00:00.000Z',
      InUseBy: [PROTECTED_ALB_ARN],
    },
  },
});

/** ECR: one immutable repository. */
export const ECR_FIXTURE: RecordedResponses = Object.freeze({
  'ecr:DescribeRepositories': {
    repositories: [
      {
        repositoryArn: REPOSITORY_ARN,
        registryId: ACCOUNT,
        repositoryName: 'web',
        repositoryUri: `${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/web`,
        createdAt: '2026-01-01T00:00:00.000Z',
        imageTagMutability: 'IMMUTABLE',
        imageScanningConfiguration: { scanOnPush: true },
      },
    ],
  },
});

/** Direct Connect: one 1 Gbps connection. */
export const DIRECTCONNECT_FIXTURE: RecordedResponses = Object.freeze({
  'directconnect:DescribeConnections': {
    connections: [
      {
        ownerAccount: ACCOUNT,
        connectionId: 'dxcon-0abc',
        connectionName: 'paris-dc',
        connectionState: 'available',
        region: REGION,
        location: 'EqPA3',
        bandwidth: '1Gbps',
        vlan: 101,
        awsDeviceV2: 'eqpa3-abc',
        jumboFrameCapable: true,
        tags: [{ Key: 'env', Value: 'prod' }],
      },
    ],
  },
});

/** The five EC2 listings FR-DIS-15 adds: NACLs, VPC endpoints, TGWs, VPN and customer gateways. */
export const EC2_LONGTAIL_FIXTURE: RecordedResponses = Object.freeze({
  'ec2:DescribeNetworkAcls': {
    NetworkAcls: [
      {
        NetworkAclId: 'acl-1',
        VpcId: 'vpc-1',
        IsDefault: true,
        OwnerId: ACCOUNT,
        Associations: [{ NetworkAclAssociationId: 'aclassoc-1', NetworkAclId: 'acl-1', SubnetId: 'subnet-a' }],
        Entries: [{ RuleNumber: 100, Protocol: '-1', RuleAction: 'allow', Egress: false, CidrBlock: '0.0.0.0/0' }],
        Tags: [{ Key: 'Name', Value: 'default-acl' }],
      },
    ],
  },
  'ec2:DescribeVpcEndpoints': {
    VpcEndpoints: [
      {
        VpcEndpointId: 'vpce-1',
        VpcEndpointType: 'Interface',
        VpcId: 'vpc-1',
        ServiceName: `com.amazonaws.${REGION}.secretsmanager`,
        State: 'available',
        SubnetIds: ['subnet-a'],
        Groups: [{ GroupId: 'sg-db', GroupName: 'db' }],
        PrivateDnsEnabled: true,
        DnsEntries: [{ DnsName: `vpce-1.secretsmanager.${REGION}.vpce.amazonaws.com` }],
        CreationTimestamp: '2026-01-01T00:00:00.000Z',
        Tags: [{ Key: 'Name', Value: 'secrets-endpoint' }],
      },
    ],
  },
  'ec2:DescribeTransitGateways': {
    TransitGateways: [
      {
        TransitGatewayId: 'tgw-1',
        TransitGatewayArn: TRANSIT_GATEWAY_ARN,
        State: 'available',
        OwnerId: ACCOUNT,
        Description: 'core transit',
        CreationTime: '2026-01-01T00:00:00.000Z',
        Tags: [{ Key: 'Name', Value: 'core-tgw' }],
      },
    ],
  },
  'ec2:DescribeVpnConnections': {
    VpnConnections: [
      {
        VpnConnectionId: 'vpn-1',
        State: 'available',
        Type: 'ipsec.1',
        CustomerGatewayId: 'cgw-1',
        VpnGatewayId: 'vgw-1',
        Category: 'VPN',
        Tags: [{ Key: 'Name', Value: 'paris-tunnel' }],
      },
    ],
  },
  'ec2:DescribeCustomerGateways': {
    CustomerGateways: [
      {
        CustomerGatewayId: 'cgw-1',
        State: 'available',
        Type: 'ipsec.1',
        IpAddress: '203.0.113.10',
        BgpAsn: '65000',
        Tags: [{ Key: 'Name', Value: 'paris-cgw' }],
      },
    ],
  },
});

/** DocumentDB and Neptune, both read through the existing `rds:DescribeDBClusters`. */
export const RDS_ENGINES_FIXTURE: RecordedResponses = Object.freeze({
  'rds:DescribeDBInstances': {
    DBInstances: [
      {
        DBInstanceIdentifier: 'docs-1',
        DBInstanceArn: DOCDB_INSTANCE_ARN,
        Engine: 'docdb',
        DBInstanceStatus: 'available',
        DBClusterIdentifier: 'docs',
        AvailabilityZone: 'eu-west-1a',
        PubliclyAccessible: false,
        DBSubnetGroup: { DBSubnetGroupName: 'docs-subnets', VpcId: 'vpc-1' },
        Endpoint: { Address: 'docs-1.eu-west-1.docdb.amazonaws.com', Port: 27_017 },
      },
    ],
  },
  'rds:DescribeDBClusters': {
    DBClusters: [
      {
        DBClusterIdentifier: 'docs',
        DBClusterArn: DOCDB_CLUSTER_ARN,
        Engine: 'docdb',
        Status: 'available',
        DBSubnetGroup: 'docs-subnets',
        Endpoint: 'docs.cluster-abc.eu-west-1.docdb.amazonaws.com',
        Port: 27_017,
        VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-db' }],
      },
      {
        DBClusterIdentifier: 'graph',
        DBClusterArn: NEPTUNE_CLUSTER_ARN,
        Engine: 'neptune',
        Status: 'available',
        DBSubnetGroup: 'docs-subnets',
        Endpoint: 'graph.cluster-abc.eu-west-1.neptune.amazonaws.com',
        Port: 8182,
        VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-db' }],
      },
    ],
  },
  'rds:DescribeDBSubnetGroups': {
    DBSubnetGroups: [
      { DBSubnetGroupName: 'docs-subnets', VpcId: 'vpc-1', Subnets: [{ SubnetIdentifier: 'subnet-a' }] },
    ],
  },
  'rds:ListTagsForResource': { TagList: [{ Key: 'env', Value: 'prod' }] },
});

/** Every long-tail service in one map, for a whole-scan replay. */
export const LONGTAIL_FIXTURE: RecordedResponses = Object.freeze({
  ...EFS_FIXTURE,
  ...FSX_FIXTURE,
  ...REDSHIFT_FIXTURE,
  ...OPENSEARCH_FIXTURE,
  ...KINESIS_FIXTURE,
  ...EVENTBRIDGE_FIXTURE,
  ...WAFV2_FIXTURE,
  ...ACM_FIXTURE,
  ...ECR_FIXTURE,
  ...DIRECTCONNECT_FIXTURE,
  ...EC2_LONGTAIL_FIXTURE,
});

/**
 * The estate plus the long tail, with every long-tail ARN in the tagging index.
 *
 * This is the fixture the two contract tests replay: `policy-coverage.test.ts`
 * asserts that a scan over it issues exactly the actions the shipped policy
 * grants, and `coverage.test.ts` that none of the ten services is reported
 * `unsupported` any more. The RDS listings are the DocumentDB/Neptune ones
 * rather than the estate's Aurora pair — one `DescribeDBClusters` response can
 * only be recorded once, and the engine branch is the part FR-DIS-15 adds.
 */
export const WHOLE_ESTATE_FIXTURE: RecordedResponses = Object.freeze({
  ...ESTATE_FIXTURE,
  ...LONGTAIL_FIXTURE,
  ...RDS_ENGINES_FIXTURE,
  'tag:GetResources': {
    ResourceTagMappingList: Object.values(LONGTAIL_ARNS).map((arn) => ({ ResourceARN: arn, Tags: [] })),
  },
});
