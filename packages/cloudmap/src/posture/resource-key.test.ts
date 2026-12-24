// SPDX-License-Identifier: MIT
/**
 * `resourceKey` is what makes a posture finding land ON A BOX rather than in a list beside
 * the map, so it is asserted against a real snapshot fixture: the ARNs Prowler reports must
 * resolve to the very ids `fixtures/snapshots/aws-small.json` already carries.
 */
import { describe, expect, it } from 'vitest';

import { loadFixtureJson } from '../iac/testing.js';
import type { Snapshot } from '../model/snapshot.js';
import { mapOcsfToFindings } from './ocsf-to-findings.js';
import { readOcsfEvents } from './ocsf.js';
import { resolveResourceKey, resourceKeyIndex } from './resource-key.js';

const aws = () => loadFixtureJson('snapshots/aws-small.json') as Snapshot;
const k8s = () => loadFixtureJson('snapshots/k8s-cluster.json') as Snapshot;
const idOf = (snapshot: Snapshot, nativeId: string): string => snapshot.resources.find((r) => r.nativeId === nativeId)?.id ?? '';

describe('resourceKeyIndex', () => {
  it('resolves an ARN Prowler reports to the id the map draws', () => {
    const snapshot = aws();
    const index = resourceKeyIndex(snapshot);
    expect(resolveResourceKey(index, ['arn:aws:rds:eu-west-1:123456789012:db:orders'])).toBe(
      idOf(snapshot, 'arn:aws:rds:eu-west-1:123456789012:db:orders'),
    );
  });

  it('resolves through an aka, because a scanner names a resource the way its own API does', () => {
    const snapshot = aws();
    const index = resourceKeyIndex(snapshot);
    // The security group is `sg-…` to Prowler and an ARN in the snapshot; both are the same box.
    expect(resolveResourceKey(index, ['sg-0123456789abcdef0'])).toBe(
      idOf(snapshot, 'arn:aws:ec2:eu-west-1:123456789012:security-group/sg-0123456789abcdef0'),
    );
  });

  it('resolves a Kubernetes workload by type and namespace/name, which is all Kubescape reports', () => {
    const snapshot = k8s();
    const index = resourceKeyIndex(snapshot);
    expect(resolveResourceKey(index, ['apps/Deployment|shop/web'])).toBe(idOf(snapshot, '1b2c3d4e-5f60-4718-9a2b-3c4d5e6f7a8b'));
  });

  it('resolves an id that is already an engine id to itself, so a re-map is idempotent', () => {
    const snapshot = aws();
    const id = idOf(snapshot, 'arn:aws:rds:eu-west-1:123456789012:db:orders');
    expect(resolveResourceKey(resourceKeyIndex(snapshot), [id])).toBe(id);
  });

  it('resolves nothing for a resource the estate does not hold', () => {
    expect(resolveResourceKey(resourceKeyIndex(aws()), ['arn:aws:s3:::shop-backups'])).toBeUndefined();
  });

  it('refuses an ambiguous alias rather than picking one of the two boxes', () => {
    const snapshot = aws();
    const [first, second] = snapshot.resources;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const collided = {
      ...snapshot,
      resources: [
        { ...first, akas: [...(first?.akas ?? []), 'shared-alias'] },
        { ...second, akas: [...(second?.akas ?? []), 'shared-alias'] },
        ...snapshot.resources.slice(2),
      ],
    } as Snapshot;
    expect(resolveResourceKey(resourceKeyIndex(collided), ['shared-alias'])).toBeUndefined();
  });
});

describe('a mapped finding', () => {
  it('lands on the engine id when the estate holds the resource, and says so', async () => {
    const snapshot = aws();
    const report = await mapOcsfToFindings(readOcsfEvents(loadFixtureJson('posture/prowler-aws.ocsf.json')), {
      provider: 'aws',
      source: 'prowler',
      index: resourceKeyIndex(snapshot),
    });
    const rds = report.findings.find((finding) => finding.eventCode === 'rds_instance_no_public_access');
    expect(rds?.resourceKey).toBe(idOf(snapshot, 'arn:aws:rds:eu-west-1:123456789012:db:orders'));
    expect(rds?.resolved).toBe(true);
  });

  it('falls back to the provider-native id, marked unresolved, when no box matches', async () => {
    const report = await mapOcsfToFindings(readOcsfEvents(loadFixtureJson('posture/prowler-aws.ocsf.json')), {
      provider: 'aws',
      source: 'prowler',
      index: resourceKeyIndex(aws()),
    });
    const bucket = report.findings.find((finding) => finding.eventCode === 's3_bucket_public_access');
    expect(bucket).toMatchObject({ resourceKey: 'arn:aws:s3:::shop-backups', resolved: false });
    expect(report.unresolved).toBe(1);
  });
});
