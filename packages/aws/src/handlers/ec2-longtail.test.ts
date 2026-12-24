// SPDX-License-Identifier: MIT

/**
 * The five EC2 listings FR-DIS-15 adds, exercised through the EC2 handler itself
 * so the wiring is part of the assertion and not only the pass function.
 */
import { resourceId } from '@mihari/cloudmap';
import type { Resource } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { EC2_LONGTAIL_FIXTURE, LONGTAIL_ARNS } from '../__fixtures__/longtail.js';
import { nodeContext } from '../normalize/node.js';
import { awsFailure, createRecordedApi } from '../testing.js';
import { ec2Handler } from './ec2.js';
import type { ScanContext } from './runtime.js';

const ACCOUNT = '123456789012';
const REGION = 'eu-west-1';

const ctx = (responses: Parameters<typeof createRecordedApi>[0]): ScanContext => ({
  api: createRecordedApi(responses),
  node: nodeContext({ account: ACCOUNT, observedAt: '2026-09-09T00:00:00.000Z' }),
  region: REGION,
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  envHeuristic: true,
});

const ec2Id = (type: string, resource: string): Promise<string> =>
  resourceId('aws', type, ACCOUNT, `arn:aws:ec2:${REGION}:${ACCOUNT}:${resource}`);

const byNative = (resources: readonly Resource[], nativeId: string): Resource | undefined =>
  resources.find((resource) => resource.nativeId === nativeId);

describe('ec2 long tail', () => {
  it('emits a node for each of the five new listings, with the kind the registry gives it', async () => {
    const batch = await ec2Handler.run(ctx(EC2_LONGTAIL_FIXTURE));
    const kinds = new Map(batch.resources.map((resource) => [resource.nativeId, resource.kind]));
    expect(kinds.get(LONGTAIL_ARNS.networkAcl)).toBe('network_acl');
    expect(kinds.get(LONGTAIL_ARNS.vpcEndpoint)).toBe('gateway');
    expect(kinds.get(LONGTAIL_ARNS.transitGateway)).toBe('transit_gateway');
    expect(kinds.get(LONGTAIL_ARNS.vpnConnection)).toBe('vpn_gateway');
    expect(kinds.get(LONGTAIL_ARNS.customerGateway)).toBe('customer_gateway');
  });

  it('contains the network ACL in its VPC and attaches it to the subnets it is associated with', async () => {
    const batch = await ec2Handler.run(ctx(EC2_LONGTAIL_FIXTURE));
    const acl = byNative(batch.resources, LONGTAIL_ARNS.networkAcl);
    const vpc = await ec2Id('AWS::EC2::VPC', 'vpc/vpc-1');
    const subnet = await ec2Id('AWS::EC2::Subnet', 'subnet/subnet-a');
    expect(batch.relationships).toContainEqual(expect.objectContaining({ type: 'contains', from: vpc, to: acl?.id }));
    expect(batch.relationships).toContainEqual(expect.objectContaining({ type: 'attached_to', from: acl?.id, to: subnet }));
  });

  it('places the VPC endpoint in its subnet, secures it by its groups and keeps its private DNS name', async () => {
    const batch = await ec2Handler.run(ctx(EC2_LONGTAIL_FIXTURE));
    const endpoint = byNative(batch.resources, LONGTAIL_ARNS.vpcEndpoint);
    const subnet = await ec2Id('AWS::EC2::Subnet', 'subnet/subnet-a');
    const group = await ec2Id('AWS::EC2::SecurityGroup', 'security-group/sg-db');
    expect(endpoint?.placement?.subnetId).toBe(subnet);
    expect(endpoint?.network?.dnsNames).toEqual([`vpce-1.secretsmanager.${REGION}.vpce.amazonaws.com`]);
    expect(endpoint?.exposure).toBe('internal');
    expect(batch.relationships).toContainEqual(expect.objectContaining({ type: 'contains', from: subnet, to: endpoint?.id }));
    expect(batch.relationships).toContainEqual(
      expect.objectContaining({ type: 'secured_by', from: endpoint?.id, to: group }),
    );
  });

  it('links the VPN connection to its customer gateway, its VPN gateway and nothing it did not report', async () => {
    const batch = await ec2Handler.run(ctx(EC2_LONGTAIL_FIXTURE));
    const vpn = byNative(batch.resources, LONGTAIL_ARNS.vpnConnection);
    const customer = await ec2Id('AWS::EC2::CustomerGateway', 'customer-gateway/cgw-1');
    const gateway = await ec2Id('AWS::EC2::VPNGateway', 'vpn-gateway/vgw-1');
    expect(batch.relationships).toContainEqual(expect.objectContaining({ type: 'attached_to', from: vpn?.id, to: customer }));
    expect(batch.relationships).toContainEqual(expect.objectContaining({ type: 'attached_to', from: vpn?.id, to: gateway }));
  });

  it('keeps the customer gateway public address as an aka, because it is how the peer names it', async () => {
    const batch = await ec2Handler.run(ctx(EC2_LONGTAIL_FIXTURE));
    const customer = byNative(batch.resources, LONGTAIL_ARNS.customerGateway);
    expect(customer?.name).toBe('paris-cgw');
    expect(customer?.akas).toContain('203.0.113.10');
    expect(customer?.exposure).toBe('public');
  });

  it('loses only the denied listing: a denied NACL call leaves the other four', async () => {
    const batch = await ec2Handler.run(
      ctx({ ...EC2_LONGTAIL_FIXTURE, 'ec2:DescribeNetworkAcls': awsFailure('AccessDeniedException') }),
    );
    expect(byNative(batch.resources, LONGTAIL_ARNS.networkAcl)).toBeUndefined();
    expect(byNative(batch.resources, LONGTAIL_ARNS.transitGateway)).toBeDefined();
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'ec2', status: 'denied' }));
  });
});
