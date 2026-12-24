// SPDX-License-Identifier: MIT
import type { Relationship, Resource } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { nodeContext, buildNode } from '../normalize/node.js';
import { edge } from '../normalize/edge.js';
import { pruneDangling, resolvePending } from './resolve.js';

const ctx = nodeContext({ account: '1', observedAt: '2026-09-09T00:00:00.000Z' });

const node = (type: string, nativeId: string, akas: readonly string[]): Promise<Resource> =>
  buildNode(ctx, { type, nativeId, name: nativeId, akas, region: 'eu-west-1', raw: {} });

describe('resolvePending', () => {
  it('resolves an alias onto the resource that carries it', async () => {
    const bucket = await node('AWS::S3::Bucket', 'arn:aws:s3:::assets', ['assets.s3.eu-west-1.amazonaws.com']);
    const cdn = await node('AWS::CloudFront::Distribution', 'arn:aws:cloudfront::1:distribution/E1', []);
    const edges = resolvePending([bucket, cdn], [
      { type: 'routes_to', from: cdn.id, toAka: 'assets.s3.eu-west-1.amazonaws.com' },
    ]);
    expect(edges).toEqual([edge('routes_to', cdn.id, bucket.id)]);
  });

  it('strips a scheme, a path and a trailing dot before matching', async () => {
    const lb = await node('AWS::ElasticLoadBalancingV2::LoadBalancer', 'arn:aws:elasticloadbalancing:eu-west-1:1:loadbalancer/app/a/b', [
      'web.eu-west-1.elb.amazonaws.com',
    ]);
    const record = await node('AWS::Route53::RecordSet', 'arn:aws:route53:::hostedzone/Z1/recordset/a/A', []);
    expect(
      resolvePending([lb, record], [{ type: 'routes_to', from: record.id, toAka: 'https://web.eu-west-1.elb.amazonaws.com/health' }]),
    ).toHaveLength(1);
  });

  it('reverses an edge when the resolved end is the source', async () => {
    const asg = await node('AWS::AutoScaling::AutoScalingGroup', 'arn:aws:autoscaling:eu-west-1:1:autoScalingGroup:x:autoScalingGroupName/web', ['web']);
    const nodegroup = await node('AWS::EKS::Nodegroup', 'arn:aws:eks:eu-west-1:1:nodegroup/c/n/1', []);
    const [resolved] = resolvePending([asg, nodegroup], [
      { type: 'member_of', from: nodegroup.id, toAka: 'web', reverse: true },
    ]);
    expect([resolved?.from, resolved?.to]).toEqual([asg.id, nodegroup.id]);
  });

  it('drops an alias nothing in the scan carries, rather than dangling', async () => {
    const cdn = await node('AWS::CloudFront::Distribution', 'arn:aws:cloudfront::1:distribution/E1', []);
    expect(resolvePending([cdn], [{ type: 'routes_to', from: cdn.id, toAka: 'origin.example.com' }])).toEqual([]);
  });

  it('never resolves an edge onto its own source', async () => {
    const cdn = await node('AWS::CloudFront::Distribution', 'arn:aws:cloudfront::1:distribution/E1', ['d1.cloudfront.net']);
    expect(resolvePending([cdn], [{ type: 'routes_to', from: cdn.id, toAka: 'd1.cloudfront.net' }])).toEqual([]);
  });

  it('carries confidence and attributes through', async () => {
    const table = await node('AWS::DynamoDB::Table', 'arn:aws:dynamodb:eu-west-1:1:table/orders', []);
    const fn = await node('AWS::Lambda::Function', 'arn:aws:lambda:eu-west-1:1:function:api', []);
    const [resolved] = resolvePending([table, fn], [
      { type: 'depends_on', from: fn.id, toAka: table.nativeId, confidence: 'inferred', attrs: { port: 443 } },
    ]);
    expect(resolved?.confidence).toBe('inferred');
    expect(resolved?.attrs).toEqual({ port: 443 });
  });
});

describe('pruneDangling', () => {
  it('keeps only edges whose two ends are in the scan', async () => {
    const a = await node('AWS::EC2::VPC', 'arn:aws:ec2:eu-west-1:1:vpc/vpc-1', []);
    const kept = edge('peers_with', a.id, a.id);
    const dropped: Relationship = edge('peers_with', a.id, 'aaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(pruneDangling([a], [kept, dropped])).toEqual([kept]);
  });
});
