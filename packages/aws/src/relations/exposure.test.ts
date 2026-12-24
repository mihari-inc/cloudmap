// SPDX-License-Identifier: MIT
import type { Resource } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { edge } from '../normalize/edge.js';
import { buildNode, nodeContext } from '../normalize/node.js';
import { applyExposure, publicSubnetIds } from './exposure.js';

const ctx = nodeContext({ account: '1', observedAt: '2026-09-09T00:00:00.000Z' });

const node = (type: string, nativeId: string, extra: Record<string, unknown> = {}): Promise<Resource> =>
  buildNode(ctx, { type, nativeId, name: nativeId, region: 'eu-west-1', raw: {}, ...extra });

const estate = async () => {
  const igw = await node('AWS::EC2::InternetGateway', 'arn:aws:ec2:eu-west-1:1:internet-gateway/igw-1', { exposure: 'public' });
  const routeTable = await node('AWS::EC2::RouteTable', 'arn:aws:ec2:eu-west-1:1:route-table/rtb-1');
  const publicSubnet = await node('AWS::EC2::Subnet', 'arn:aws:ec2:eu-west-1:1:subnet/subnet-pub');
  const privateSubnet = await node('AWS::EC2::Subnet', 'arn:aws:ec2:eu-west-1:1:subnet/subnet-priv');
  const host = await node('AWS::EC2::Instance', 'arn:aws:ec2:eu-west-1:1:instance/i-1', {
    exposure: 'internal',
    placement: { subnetId: publicSubnet.id },
  });
  const hidden = await node('AWS::EC2::Instance', 'arn:aws:ec2:eu-west-1:1:instance/i-2', {
    exposure: 'internal',
    placement: { subnetId: privateSubnet.id },
  });
  const volume = await node('AWS::EC2::Volume', 'arn:aws:ec2:eu-west-1:1:volume/vol-1', {
    exposure: 'none',
    placement: { subnetId: publicSubnet.id },
  });
  const resources = [igw, routeTable, publicSubnet, privateSubnet, host, hidden, volume];
  const relationships = [
    edge('routes_to', routeTable.id, igw.id),
    edge('attached_to', routeTable.id, publicSubnet.id),
  ];
  return { resources, relationships, igw, publicSubnet, privateSubnet, host, hidden, volume };
};

describe('publicSubnetIds', () => {
  it('finds the subnets whose route table reaches an internet gateway', async () => {
    const { resources, relationships, publicSubnet } = await estate();
    expect([...publicSubnetIds(resources, relationships)]).toEqual([publicSubnet.id]);
  });

  it('finds none when no route table reaches one', async () => {
    const { resources } = await estate();
    expect(publicSubnetIds(resources, []).size).toBe(0);
  });
});

describe('applyExposure', () => {
  it('raises the public subnet and everything placed in it', async () => {
    const { resources, relationships, publicSubnet, host } = await estate();
    const updated = applyExposure(resources, relationships);
    const byId = new Map(updated.map((resource) => [resource.id, resource]));
    expect(byId.get(publicSubnet.id)?.exposure).toBe('public');
    expect(byId.get(host.id)?.exposure).toBe('public');
  });

  it('leaves the private side and settled exposures alone', async () => {
    const { resources, relationships, privateSubnet, hidden, volume } = await estate();
    const byId = new Map(applyExposure(resources, relationships).map((resource) => [resource.id, resource]));
    expect(byId.get(privateSubnet.id)?.exposure).toBe('unknown');
    expect(byId.get(hidden.id)?.exposure).toBe('internal');
    expect(byId.get(volume.id)?.exposure).toBe('none');
  });

  it('returns the same array when there is nothing to raise', async () => {
    const { resources } = await estate();
    expect(applyExposure(resources, [])).toBe(resources);
  });

  it('never modifies the resources it is given', async () => {
    const { resources, relationships, host } = await estate();
    applyExposure(resources, relationships);
    expect(resources.find((resource) => resource.id === host.id)?.exposure).toBe('internal');
  });
});
