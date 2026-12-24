// SPDX-License-Identifier: MIT
import { ResourceSchema, resourceId } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { buildNode, nodeContext } from './node.js';

const ctx = nodeContext({ account: '123456789012', partition: 'aws', observedAt: '2026-09-09T00:00:00.000Z' });

describe('buildNode', () => {
  it('uses the ARN as nativeId and derives the engine id from it', async () => {
    const arn = 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc';
    const node = await buildNode(ctx, {
      type: 'AWS::EC2::Instance',
      nativeId: arn,
      name: 'web-1',
      region: 'eu-west-1',
      raw: { InstanceId: 'i-0abc' },
    });
    expect(node.nativeId).toBe(arn);
    expect(node.id).toBe(await resourceId('aws', 'AWS::EC2::Instance', '123456789012', arn));
    expect(node.urn).toBe('cm:aws:123456789012:eu-west-1:AWS::EC2::Instance:arn%3Aaws%3Aec2%3Aeu-west-1%3A123456789012%3Ainstance/i-0abc');
  });

  it('carries the instance id and the private and public addresses in akas', async () => {
    const node = await buildNode(ctx, {
      type: 'AWS::EC2::Instance',
      nativeId: 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc',
      name: 'web-1',
      region: 'eu-west-1',
      akas: ['i-0abc', 'eni-1'],
      network: { privateIps: ['10.0.1.5'], publicIps: ['52.1.2.3'], dnsNames: ['ip-10-0-1-5.eu-west-1.compute.internal'] },
      raw: {},
    });
    expect(node.akas).toContain('i-0abc');
    expect(node.akas).toContain('10.0.1.5');
    expect(node.akas).toContain('52.1.2.3');
    expect(node.akas).toContain('ip-10-0-1-5.eu-west-1.compute.internal');
    expect(node.network).toEqual({
      privateIps: ['10.0.1.5'],
      publicIps: ['52.1.2.3'],
      dnsNames: ['ip-10-0-1-5.eu-west-1.compute.internal'],
    });
  });

  it('never repeats the nativeId inside akas and de-duplicates them', async () => {
    const arn = 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc';
    const node = await buildNode(ctx, {
      type: 'AWS::EC2::Instance',
      nativeId: arn,
      name: 'web-1',
      region: 'eu-west-1',
      akas: [arn, 'i-0abc', 'i-0abc'],
      raw: {},
    });
    expect(node.akas).toEqual(['i-0abc']);
  });

  it('resolves kind, category and service from the registry', async () => {
    const node = await buildNode(ctx, {
      type: 'AWS::RDS::DBInstance',
      nativeId: 'arn:aws:rds:eu-west-1:123456789012:db:orders',
      name: 'orders',
      region: 'eu-west-1',
      raw: {},
    });
    expect([node.kind, node.category, node.service]).toEqual(['database', 'database', 'rds']);
  });

  it('places a global type in the global pseudo-region whatever the caller passes', async () => {
    const node = await buildNode(ctx, {
      type: 'AWS::S3::Bucket',
      nativeId: 'arn:aws:s3:::assets',
      name: 'assets',
      region: 'eu-west-1',
      raw: {},
    });
    expect(node.scope).toEqual({ provider: 'aws', account: '123456789012' });
    expect(node.urn).toContain(':global:');
  });

  it('keeps only the allowlisted raw fields and drops user data', async () => {
    const node = await buildNode(ctx, {
      type: 'AWS::EC2::Instance',
      nativeId: 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc',
      name: 'web-1',
      region: 'eu-west-1',
      raw: { InstanceId: 'i-0abc', InstanceType: 't3.micro', UserData: '#!/bin/sh\nexport TOKEN=abc' },
    });
    expect(node.raw).toEqual({ InstanceId: 'i-0abc', InstanceType: 't3.micro' });
  });

  it('scrubs a secret-shaped tag value and a secret-shaped aka', async () => {
    const node = await buildNode(ctx, {
      type: 'AWS::EC2::Instance',
      nativeId: 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc',
      name: 'web-1',
      region: 'eu-west-1',
      akas: ['AKIAIOSFODNN7EXAMPLE', 'i-0abc'],
      tags: { key: 'AKIAIOSFODNN7EXAMPLE', Name: 'web-1' },
      raw: {},
    });
    expect(node.akas).toEqual(['i-0abc']);
    expect(node.tags['key']).not.toContain('AKIA');
    expect(node.tags['Name']).toBe('web-1');
  });

  it('maps the lifecycle string and keeps it verbatim in stateRaw', async () => {
    const node = await buildNode(ctx, {
      type: 'AWS::EC2::Instance',
      nativeId: 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc',
      name: 'web-1',
      region: 'eu-west-1',
      stateRaw: 'shutting-down',
      raw: {},
    });
    expect([node.state, node.stateRaw]).toEqual(['deleting', 'shutting-down']);
  });

  it('produces a resource the engine schema accepts', async () => {
    const node = await buildNode(ctx, {
      type: 'AWS::Lambda::Function',
      nativeId: 'arn:aws:lambda:eu-west-1:123456789012:function:api',
      name: 'api',
      region: 'eu-west-1',
      zone: 'eu-west-1a',
      exposure: 'internal',
      size: { memoryMb: 512 },
      createdAt: '2026-01-01T00:00:00.000Z',
      raw: { FunctionName: 'api', Runtime: 'nodejs22.x' },
    });
    expect(ResourceSchema.safeParse(node).success).toBe(true);
    expect(node.parentId).toBeNull();
    expect(node.provenance).toEqual({ source: 'aws-sdk', observedAt: '2026-09-09T00:00:00.000Z' });
  });

  it('records the placement so containment can use it', async () => {
    const node = await buildNode(ctx, {
      type: 'AWS::EC2::Instance',
      nativeId: 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc',
      name: 'web-1',
      region: 'eu-west-1',
      placement: { networkId: await resourceId('aws', 'AWS::EC2::VPC', '123456789012', 'arn:aws:ec2:eu-west-1:123456789012:vpc/vpc-1') },
      raw: {},
    });
    expect(node.placement?.networkId).toHaveLength(26);
  });
});
