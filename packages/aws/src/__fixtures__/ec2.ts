// SPDX-License-Identifier: MIT

/**
 * Recorded EC2 responses for `eu-west-1`, account `123456789012`.
 *
 * Shapes are derived from the published EC2 API reference (verified 2026-09-09)
 * rather than captured from a live account: this repository has no AWS
 * credentials and never acquires any. Identifiers are synthetic.
 */
import type { RecordedResponses } from '../testing.js';

const tag = (key: string, value: string): { Key: string; Value: string } => ({ Key: key, Value: value });

/** One VPC, two subnets, one instance, one ENI, one volume, one EIP and the gateways around them. */
export const EC2_FIXTURE: RecordedResponses = Object.freeze({
  'ec2:DescribeVpcs': {
    Vpcs: [
      {
        VpcId: 'vpc-0a1b2c3d',
        CidrBlock: '10.0.0.0/16',
        State: 'available',
        IsDefault: false,
        OwnerId: '123456789012',
        Tags: [tag('Name', 'prod')],
      },
    ],
  },
  'ec2:DescribeSubnets': {
    Subnets: [
      {
        SubnetId: 'subnet-public',
        SubnetArn: 'arn:aws:ec2:eu-west-1:123456789012:subnet/subnet-public',
        VpcId: 'vpc-0a1b2c3d',
        CidrBlock: '10.0.1.0/24',
        AvailabilityZone: 'eu-west-1a',
        AvailabilityZoneId: 'euw1-az1',
        MapPublicIpOnLaunch: true,
        State: 'available',
        Tags: [tag('Name', 'public-a')],
      },
      {
        SubnetId: 'subnet-private',
        VpcId: 'vpc-0a1b2c3d',
        CidrBlock: '10.0.2.0/24',
        AvailabilityZone: 'eu-west-1b',
        MapPublicIpOnLaunch: false,
        State: 'available',
        Tags: [tag('Name', 'private-b')],
      },
    ],
  },
  'ec2:DescribeSecurityGroups': {
    SecurityGroups: [
      {
        GroupId: 'sg-web',
        GroupName: 'web',
        Description: 'web tier',
        VpcId: 'vpc-0a1b2c3d',
        OwnerId: '123456789012',
        IpPermissions: [
          { IpProtocol: 'tcp', FromPort: 443, ToPort: 443, UserIdGroupPairs: [], IpRanges: [{ CidrIp: '0.0.0.0/0' }] },
        ],
      },
      {
        GroupId: 'sg-db',
        GroupName: 'db',
        Description: 'db tier',
        VpcId: 'vpc-0a1b2c3d',
        OwnerId: '123456789012',
        IpPermissions: [
          { IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, UserIdGroupPairs: [{ GroupId: 'sg-web', UserId: '123456789012' }] },
        ],
      },
    ],
  },
  'ec2:DescribeRouteTables': {
    RouteTables: [
      {
        RouteTableId: 'rtb-public',
        VpcId: 'vpc-0a1b2c3d',
        Associations: [{ RouteTableAssociationId: 'rtbassoc-1', SubnetId: 'subnet-public', Main: false }],
        Routes: [
          { DestinationCidrBlock: '10.0.0.0/16', GatewayId: 'local', State: 'active' },
          { DestinationCidrBlock: '0.0.0.0/0', GatewayId: 'igw-0a1b', State: 'active' },
        ],
        Tags: [tag('Name', 'public')],
      },
      {
        RouteTableId: 'rtb-private',
        VpcId: 'vpc-0a1b2c3d',
        Associations: [{ RouteTableAssociationId: 'rtbassoc-2', SubnetId: 'subnet-private', Main: false }],
        Routes: [{ DestinationCidrBlock: '0.0.0.0/0', NatGatewayId: 'nat-0a1b', State: 'active' }],
        Tags: [tag('Name', 'private')],
      },
    ],
  },
  'ec2:DescribeInternetGateways': {
    InternetGateways: [
      { InternetGatewayId: 'igw-0a1b', Attachments: [{ VpcId: 'vpc-0a1b2c3d', State: 'available' }], Tags: [] },
    ],
  },
  'ec2:DescribeNatGateways': {
    NatGateways: [
      {
        NatGatewayId: 'nat-0a1b',
        SubnetId: 'subnet-public',
        VpcId: 'vpc-0a1b2c3d',
        State: 'available',
        ConnectivityType: 'public',
        NatGatewayAddresses: [{ PublicIp: '52.10.0.9', PrivateIp: '10.0.1.9', NetworkInterfaceId: 'eni-nat' }],
        Tags: [],
      },
    ],
  },
  'ec2:DescribeVpnGateways': {
    VpnGateways: [
      { VpnGatewayId: 'vgw-0a1b', State: 'available', Type: 'ipsec.1', VpcAttachments: [{ VpcId: 'vpc-0a1b2c3d', State: 'attached' }], Tags: [] },
    ],
  },
  'ec2:DescribeVpcPeeringConnections': {
    VpcPeeringConnections: [
      {
        VpcPeeringConnectionId: 'pcx-0a1b',
        Status: { Code: 'active', Message: 'Active' },
        RequesterVpcInfo: { VpcId: 'vpc-0a1b2c3d', OwnerId: '123456789012', CidrBlock: '10.0.0.0/16' },
        AccepterVpcInfo: { VpcId: 'vpc-peer', OwnerId: '123456789012', CidrBlock: '10.1.0.0/16' },
        Tags: [],
      },
    ],
  },
  'ec2:DescribeTransitGatewayAttachments': {
    TransitGatewayAttachments: [
      {
        TransitGatewayAttachmentId: 'tgw-attach-0a1b',
        TransitGatewayId: 'tgw-0a1b',
        ResourceType: 'vpc',
        ResourceId: 'vpc-0a1b2c3d',
        State: 'available',
        Tags: [],
      },
    ],
  },
  'ec2:DescribeInstances': {
    Reservations: [
      {
        ReservationId: 'r-1',
        OwnerId: '123456789012',
        Instances: [
          {
            InstanceId: 'i-0abc123',
            InstanceType: 't3.micro',
            ImageId: 'ami-01234',
            State: { Code: 16, Name: 'running' },
            SubnetId: 'subnet-public',
            VpcId: 'vpc-0a1b2c3d',
            PrivateIpAddress: '10.0.1.5',
            PublicIpAddress: '52.10.0.5',
            PrivateDnsName: 'ip-10-0-1-5.eu-west-1.compute.internal',
            PublicDnsName: 'ec2-52-10-0-5.eu-west-1.compute.amazonaws.com',
            Placement: { AvailabilityZone: 'eu-west-1a', Tenancy: 'default' },
            CpuOptions: { CoreCount: 1, ThreadsPerCore: 2 },
            SecurityGroups: [{ GroupId: 'sg-web', GroupName: 'web' }],
            NetworkInterfaces: [{ NetworkInterfaceId: 'eni-web', SubnetId: 'subnet-public', PrivateIpAddress: '10.0.1.5' }],
            UserData: '#!/bin/bash\nexport DB_PASSWORD=hunter2',
            Tags: [tag('Name', 'web-1')],
          },
        ],
      },
    ],
  },
  'ec2:DescribeNetworkInterfaces': {
    NetworkInterfaces: [
      {
        NetworkInterfaceId: 'eni-web',
        SubnetId: 'subnet-public',
        VpcId: 'vpc-0a1b2c3d',
        AvailabilityZone: 'eu-west-1a',
        Status: 'in-use',
        InterfaceType: 'interface',
        PrivateIpAddress: '10.0.1.5',
        PrivateDnsName: 'ip-10-0-1-5.eu-west-1.compute.internal',
        Association: { PublicIp: '52.10.0.5' },
        Attachment: { InstanceId: 'i-0abc123', Status: 'attached' },
        Groups: [{ GroupId: 'sg-web', GroupName: 'web' }],
        TagSet: [],
      },
    ],
  },
  'ec2:DescribeVolumes': {
    Volumes: [
      {
        VolumeId: 'vol-0abc',
        Size: 20,
        VolumeType: 'gp3',
        State: 'in-use',
        AvailabilityZone: 'eu-west-1a',
        Encrypted: true,
        Attachments: [{ InstanceId: 'i-0abc123', Device: '/dev/xvda', State: 'attached' }],
        Tags: [],
      },
    ],
  },
  'ec2:DescribeAddresses': {
    Addresses: [
      {
        PublicIp: '52.10.0.5',
        AllocationId: 'eipalloc-0abc',
        AssociationId: 'eipassoc-0abc',
        Domain: 'vpc',
        InstanceId: 'i-0abc123',
        NetworkInterfaceId: 'eni-web',
        PrivateIpAddress: '10.0.1.5',
        Tags: [],
      },
    ],
  },
  'ec2:DescribeAvailabilityZones': {
    AvailabilityZones: [
      { ZoneName: 'eu-west-1a', ZoneId: 'euw1-az1', State: 'available', RegionName: 'eu-west-1' },
      { ZoneName: 'eu-west-1b', ZoneId: 'euw1-az2', State: 'available', RegionName: 'eu-west-1' },
    ],
  },
  'ec2:DescribeRegions': {
    Regions: [
      { RegionName: 'eu-west-1', OptInStatus: 'opt-in-not-required', Endpoint: 'ec2.eu-west-1.amazonaws.com' },
      { RegionName: 'us-east-1', OptInStatus: 'opt-in-not-required', Endpoint: 'ec2.us-east-1.amazonaws.com' },
    ],
  },
});
