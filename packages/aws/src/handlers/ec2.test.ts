// SPDX-License-Identifier: MIT
import { resourceId } from '@mihari/cloudmap';
import type { Relationship, Resource } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { EC2_FIXTURE } from '../__fixtures__/ec2.js';
import { nodeContext } from '../normalize/node.js';
import { awsFailure, createRecordedApi } from '../testing.js';
import { ec2Handler } from './ec2.js';
import type { ScanContext } from './runtime.js';

const ACCOUNT = '123456789012';
const REGION = 'eu-west-1';

const contextFor = (responses: Parameters<typeof createRecordedApi>[0]): ScanContext => ({
  api: createRecordedApi(responses),
  node: nodeContext({ account: ACCOUNT, observedAt: '2026-09-09T00:00:00.000Z' }),
  region: REGION,
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  envHeuristic: true,
});

const idOf = (type: string, arn: string): Promise<string> => resourceId('aws', type, ACCOUNT, arn);
const ec2Arn = (resource: string): string => `arn:aws:ec2:${REGION}:${ACCOUNT}:${resource}`;
const byNative = (resources: readonly Resource[], nativeId: string): Resource | undefined =>
  resources.find((resource) => resource.nativeId === nativeId);
const hasEdge = (edges: readonly Relationship[], type: string, from: string, to: string): boolean =>
  edges.some((edge) => edge.type === type && edge.from === from && edge.to === to);

describe('ec2 handler', () => {
  it('normalises every networking and compute type into the right kind', async () => {
    const batch = await ec2Handler.run(contextFor(EC2_FIXTURE));
    const kinds = new Map(batch.resources.map((resource) => [resource.nativeId, resource.kind]));
    expect(kinds.get(ec2Arn('vpc/vpc-0a1b2c3d'))).toBe('network');
    expect(kinds.get(ec2Arn('subnet/subnet-public'))).toBe('subnet');
    expect(kinds.get(ec2Arn('security-group/sg-web'))).toBe('security_group');
    expect(kinds.get(ec2Arn('route-table/rtb-public'))).toBe('route_table');
    expect(kinds.get(ec2Arn('internet-gateway/igw-0a1b'))).toBe('internet_gateway');
    expect(kinds.get(ec2Arn('natgateway/nat-0a1b'))).toBe('nat_gateway');
    expect(kinds.get(ec2Arn('vpn-gateway/vgw-0a1b'))).toBe('vpn_gateway');
    expect(kinds.get(ec2Arn('vpc-peering-connection/pcx-0a1b'))).toBe('peering');
    expect(kinds.get(ec2Arn('transit-gateway-attachment/tgw-attach-0a1b'))).toBe('peering');
    expect(kinds.get(ec2Arn('instance/i-0abc123'))).toBe('instance');
    expect(kinds.get(ec2Arn('network-interface/eni-web'))).toBe('network_interface');
    expect(kinds.get(ec2Arn('volume/vol-0abc'))).toBe('volume');
    expect(kinds.get(ec2Arn('elastic-ip/eipalloc-0abc'))).toBe('ip_address');
  });

  it('uses the ARN as nativeId and puts the instance id and addresses in akas', async () => {
    const batch = await ec2Handler.run(contextFor(EC2_FIXTURE));
    const instance = byNative(batch.resources, ec2Arn('instance/i-0abc123'));
    expect(instance?.nativeId).toBe(ec2Arn('instance/i-0abc123'));
    expect(instance?.akas).toEqual(
      expect.arrayContaining([
        'i-0abc123',
        'aws:///eu-west-1a/i-0abc123',
        'eni-web',
        '10.0.1.5',
        '52.10.0.5',
        'ip-10-0-1-5.eu-west-1.compute.internal',
      ]),
    );
    expect(instance?.network).toEqual({
      privateIps: ['10.0.1.5'],
      publicIps: ['52.10.0.5'],
      dnsNames: ['ip-10-0-1-5.eu-west-1.compute.internal', 'ec2-52-10-0-5.eu-west-1.compute.amazonaws.com'],
    });
    expect(instance?.state).toBe('running');
    expect(instance?.exposure).toBe('public');
    expect(instance?.name).toBe('web-1');
  });

  it('never lets user data reach raw', async () => {
    const batch = await ec2Handler.run(contextFor(EC2_FIXTURE));
    expect(JSON.stringify(batch.resources)).not.toContain('hunter2');
    expect(JSON.stringify(batch.resources)).not.toContain('UserData');
  });

  it('derives the Workload Discovery relationships', async () => {
    const batch = await ec2Handler.run(contextFor(EC2_FIXTURE));
    const [vpc, subnetPublic, subnetPrivate, instance, eni, volume, sgWeb, sgDb, routeTable, igw, nat, eip, pcx, tgw] =
      await Promise.all([
        idOf('AWS::EC2::VPC', ec2Arn('vpc/vpc-0a1b2c3d')),
        idOf('AWS::EC2::Subnet', ec2Arn('subnet/subnet-public')),
        idOf('AWS::EC2::Subnet', ec2Arn('subnet/subnet-private')),
        idOf('AWS::EC2::Instance', ec2Arn('instance/i-0abc123')),
        idOf('AWS::EC2::NetworkInterface', ec2Arn('network-interface/eni-web')),
        idOf('AWS::EC2::Volume', ec2Arn('volume/vol-0abc')),
        idOf('AWS::EC2::SecurityGroup', ec2Arn('security-group/sg-web')),
        idOf('AWS::EC2::SecurityGroup', ec2Arn('security-group/sg-db')),
        idOf('AWS::EC2::RouteTable', ec2Arn('route-table/rtb-public')),
        idOf('AWS::EC2::InternetGateway', ec2Arn('internet-gateway/igw-0a1b')),
        idOf('AWS::EC2::NatGateway', ec2Arn('natgateway/nat-0a1b')),
        idOf('AWS::EC2::EIP', ec2Arn('elastic-ip/eipalloc-0abc')),
        idOf('AWS::EC2::VPCPeeringConnection', ec2Arn('vpc-peering-connection/pcx-0a1b')),
        idOf('AWS::EC2::TransitGatewayAttachment', ec2Arn('transit-gateway-attachment/tgw-attach-0a1b')),
      ]);
    const edges = batch.relationships;
    expect(hasEdge(edges, 'contains', vpc, subnetPublic)).toBe(true);
    expect(hasEdge(edges, 'contains', subnetPublic, instance)).toBe(true);
    expect(hasEdge(edges, 'contains', subnetPublic, eni)).toBe(true);
    expect(hasEdge(edges, 'contains', vpc, igw)).toBe(true);
    expect(hasEdge(edges, 'contains', subnetPublic, nat)).toBe(true);
    expect(hasEdge(edges, 'secured_by', instance, sgWeb)).toBe(true);
    expect(hasEdge(edges, 'secured_by', eni, sgWeb)).toBe(true);
    expect(hasEdge(edges, 'attached_to', eni, instance)).toBe(true);
    expect(hasEdge(edges, 'attached_to', volume, instance)).toBe(true);
    expect(hasEdge(edges, 'attached_to', eip, instance)).toBe(true);
    expect(hasEdge(edges, 'attached_to', routeTable, subnetPublic)).toBe(true);
    expect(hasEdge(edges, 'routes_to', routeTable, igw)).toBe(true);
    expect(hasEdge(edges, 'peers_with', sgDb, sgWeb)).toBe(true);
    expect(hasEdge(edges, 'attached_to', tgw, vpc)).toBe(true);
    expect(edges.some((edge) => edge.type === 'peers_with' && edge.from === vpc)).toBe(true);
    expect(subnetPrivate).toHaveLength(26);
    expect(pcx).toHaveLength(26);
  });

  it('carries the security-group rule port on the peers_with edge', async () => {
    const batch = await ec2Handler.run(contextFor(EC2_FIXTURE));
    const peer = batch.relationships.find((edge) => edge.type === 'peers_with' && edge.attrs?.port === 5432);
    expect(peer?.attrs).toEqual({ port: 5432, protocol: 'tcp' });
  });

  it('reports an AccessDenied on one listing as a coverage warning and keeps the rest', async () => {
    const batch = await ec2Handler.run(
      contextFor({ ...EC2_FIXTURE, 'ec2:DescribeInstances': awsFailure('AccessDenied', 'not authorized') }),
    );
    expect(byNative(batch.resources, ec2Arn('instance/i-0abc123'))).toBeUndefined();
    expect(byNative(batch.resources, ec2Arn('vpc/vpc-0a1b2c3d'))).toBeDefined();
    const denied = batch.coverage.find((row) => row.status === 'denied');
    expect(denied).toMatchObject({ provider: 'aws', region: REGION, service: 'ec2', status: 'denied' });
    expect(denied?.error).toContain('AccessDenied');
  });

  it('assembles every page of a paginated listing', async () => {
    const batch = await ec2Handler.run(
      contextFor({
        ...EC2_FIXTURE,
        'ec2:DescribeVpcs': [
          { Vpcs: [{ VpcId: 'vpc-page-1', State: 'available', Tags: [] }], NextToken: 'p2' },
          { Vpcs: [{ VpcId: 'vpc-page-2', State: 'available', Tags: [] }] },
        ],
      }),
    );
    expect(batch.resources.filter((resource) => resource.kind === 'network').map((resource) => resource.name).sort()).toEqual([
      'vpc-page-1',
      'vpc-page-2',
    ]);
  });

  it('retries a throttled listing and then succeeds', async () => {
    const state = { attempts: 0 };
    const batch = await ec2Handler.run(
      contextFor({
        ...EC2_FIXTURE,
        'ec2:DescribeVolumes': () => {
          state.attempts += 1;
          if (state.attempts < 3) return awsFailure('ThrottlingException', 'Rate exceeded');
          return { Volumes: [{ VolumeId: 'vol-late', Size: 8, State: 'available', Tags: [] }] };
        },
      }),
    );
    expect(state.attempts).toBe(3);
    expect(byNative(batch.resources, ec2Arn('volume/vol-late'))).toBeDefined();
    expect(batch.coverage.some((row) => row.status === 'throttled')).toBe(false);
  });

  it('issues only catalogue operations of the ec2 service', async () => {
    const api = createRecordedApi(EC2_FIXTURE);
    await ec2Handler.run({ ...contextFor({}), api });
    expect(api.operations().every((name) => name.startsWith('ec2:'))).toBe(true);
    expect(api.operations()).toContain('ec2:DescribeAvailabilityZones');
  });
});
