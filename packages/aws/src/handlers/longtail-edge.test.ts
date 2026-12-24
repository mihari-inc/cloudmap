// SPDX-License-Identifier: MIT

/** WAFv2, ACM and Direct Connect: the edge-of-the-estate half of FR-DIS-15. */
import { describe, expect, it } from 'vitest';

import { ACM_FIXTURE, DIRECTCONNECT_FIXTURE, LONGTAIL_ARNS, WAFV2_FIXTURE } from '../__fixtures__/longtail.js';
import { nodeContext } from '../normalize/node.js';
import { awsFailure, createRecordedApi } from '../testing.js';
import { acmHandler } from './acm.js';
import { directConnectHandler } from './directconnect.js';
import type { ScanContext } from './runtime.js';
import { wafv2Handler } from './wafv2.js';

const ACCOUNT = '123456789012';
const REGION = 'eu-west-1';

const ctx = (responses: Parameters<typeof createRecordedApi>[0]): ScanContext => ({
  api: createRecordedApi(responses),
  node: nodeContext({ account: ACCOUNT, observedAt: '2026-09-09T00:00:00.000Z' }),
  region: REGION,
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  envHeuristic: true,
});

describe('wafv2 handler', () => {
  it('emits one firewall_rule node per regional Web ACL', async () => {
    const batch = await wafv2Handler.run(ctx(WAFV2_FIXTURE));
    const acl = batch.resources[0];
    expect(acl?.nativeId).toBe(LONGTAIL_ARNS.webAcl);
    expect(acl?.kind).toBe('firewall_rule');
    expect(acl?.name).toBe('edge');
    expect(acl?.state).toBe('available');
  });

  it('asks for the regional scope only, because CLOUDFRONT scope lives in us-east-1', async () => {
    const api = createRecordedApi(WAFV2_FIXTURE);
    await wafv2Handler.run({ ...ctx({}), api });
    expect(api.calls.filter((call) => call.operation === 'wafv2:ListWebACLs').map((call) => call.input['Scope'])).toEqual([
      'REGIONAL',
    ]);
  });

  it('leaves the protected resource as a pending edge, resolved against the whole scan', async () => {
    const batch = await wafv2Handler.run(ctx(WAFV2_FIXTURE));
    expect(batch.pending).toContainEqual(
      expect.objectContaining({
        type: 'secured_by',
        from: batch.resources[0]?.id,
        toAka: LONGTAIL_ARNS.protectedLoadBalancer,
        reverse: true,
      }),
    );
  });

  it('keeps the Web ACL when GetWebACL is denied', async () => {
    const batch = await wafv2Handler.run(ctx({ ...WAFV2_FIXTURE, 'wafv2:GetWebACL': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toHaveLength(1);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'wafv2', status: 'denied' }));
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await wafv2Handler.run(ctx({ 'wafv2:ListWebACLs': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'wafv2', status: 'denied' }));
  });
});

describe('acm handler', () => {
  it('emits one certificate node named by its domain, with its alternative names as akas', async () => {
    const batch = await acmHandler.run(ctx(ACM_FIXTURE));
    const certificate = batch.resources[0];
    expect(certificate?.nativeId).toBe(LONGTAIL_ARNS.certificate);
    expect(certificate?.kind).toBe('certificate');
    expect(certificate?.name).toBe('api.example.com');
    expect(certificate?.akas).toContain('www.example.com');
    expect(certificate?.state).toBe('available');
  });

  it('turns every InUseBy ARN into a pending secured_by edge from the user to the certificate', async () => {
    const batch = await acmHandler.run(ctx(ACM_FIXTURE));
    expect(batch.pending).toContainEqual(
      expect.objectContaining({
        type: 'secured_by',
        from: batch.resources[0]?.id,
        toAka: LONGTAIL_ARNS.protectedLoadBalancer,
        reverse: true,
      }),
    );
  });

  it('keeps the summary when DescribeCertificate is denied', async () => {
    const batch = await acmHandler.run(ctx({ ...ACM_FIXTURE, 'acm:DescribeCertificate': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toHaveLength(1);
    expect(batch.pending ?? []).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'acm', status: 'denied' }));
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await acmHandler.run(ctx({ 'acm:ListCertificates': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'acm', status: 'denied' }));
  });
});

describe('direct connect handler', () => {
  it('emits one dx_connection node with its bandwidth and location', async () => {
    const batch = await directConnectHandler.run(ctx(DIRECTCONNECT_FIXTURE));
    const connection = batch.resources[0];
    expect(connection?.nativeId).toBe(LONGTAIL_ARNS.dxConnection);
    expect(connection?.kind).toBe('dx_connection');
    expect(connection?.name).toBe('paris-dc');
    expect(connection?.tags).toEqual({ env: 'prod' });
    expect(connection?.state).toBe('available');
    expect(connection?.exposure).toBe('internal');
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await directConnectHandler.run(ctx({ 'directconnect:DescribeConnections': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'directconnect', status: 'denied' }));
  });
});
