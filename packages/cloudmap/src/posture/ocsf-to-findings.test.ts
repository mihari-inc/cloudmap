// SPDX-License-Identifier: MIT
/**
 * The mapper, against a RECORDED OCSF document. Prowler is never run here — the suite
 * reads `fixtures/posture/prowler-aws.ocsf.json`, which is what the scanner writes in the
 * customer's estate.
 *
 * The two properties that matter are not the field-by-field golden (that only pins the
 * shape): they are STABILITY — the same problem seen twice is one finding with a history,
 * never two rows — and SEPARATION — a different problem on the same resource is a
 * different finding.
 */
import { describe, expect, it } from 'vitest';

import { loadFixtureJson, readGolden } from '../iac/testing.js';
import type { Snapshot } from '../model/snapshot.js';
import { mapOcsfToFindings, postureCheckId, postureFingerprint } from './ocsf-to-findings.js';
import { readOcsfEvents } from './ocsf.js';
import { resourceKeyIndex } from './resource-key.js';

const events = () => readOcsfEvents(loadFixtureJson('posture/prowler-aws.ocsf.json'));
const estate = () => loadFixtureJson('snapshots/aws-small.json') as Snapshot;

describe('mapOcsfToFindings', () => {
  it('maps the recorded Prowler document onto the rows /v1/security/agent already takes', async () => {
    const report = await mapOcsfToFindings(events(), { provider: 'aws', source: 'prowler', index: resourceKeyIndex(estate()) });
    expect(readGolden('posture/prowler-aws.findings.golden.json', report)).toEqual(JSON.parse(JSON.stringify(report)));
  });

  it('keeps only what FAILED, and reports the check as run whatever the outcome', async () => {
    const report = await mapOcsfToFindings(events(), { provider: 'aws', source: 'prowler' });
    // 4 FAIL out of 6 events: a PASS and a MANUAL are evidence the check ran, not findings.
    expect(report.findings).toHaveLength(4);
    expect(report.ranCheckIds).toEqual(['chk-cloud-aws']);
    expect(report.findings.every((finding) => finding.assetKind === 'cloud')).toBe(true);
    expect(report.findings.every((finding) => finding.checkId === postureCheckId('aws'))).toBe(true);
  });

  it('carries the severity, the title and the remediation the scanner wrote, and invents no fix estimate', async () => {
    const report = await mapOcsfToFindings(events(), { provider: 'aws', source: 'prowler' });
    const rds = report.findings.find((finding) => finding.eventCode === 'rds_instance_no_public_access');
    expect(rds).toMatchObject({
      severity: 'critical',
      title: 'Ensure there are no Public Accessible RDS instances.',
      fixAvailable: true,
      // Prowler estimates no effort, so this build reports none rather than inventing one.
      fixTime: '—',
      fixVersion: null,
    });
    expect(rds?.remediation.summary).toMatch(/PubliclyAccessible/);
    expect(rds?.remediation.sentinel).toBe(false);
  });
});

describe('the fingerprint', () => {
  it('is the same for two scans of the same problem, whatever the run-specific fields say', async () => {
    const first = await mapOcsfToFindings(events(), { provider: 'aws', source: 'prowler' });
    // A second pass a day later: Prowler stamps a new time and a new finding uid, and words
    // the detail differently. None of that is the problem, so none of it may move the row.
    const later = readOcsfEvents(
      JSON.parse(
        JSON.stringify(loadFixtureJson('posture/prowler-aws.ocsf.json'))
          .replaceAll('1757894400', '1757980800')
          .replaceAll('is set as publicly accessible', 'is still set as publicly accessible'),
      ) as unknown,
    );
    const second = await mapOcsfToFindings(later, { provider: 'aws', source: 'prowler' });
    expect(second.findings.map((finding) => finding.fingerprintKey)).toEqual(first.findings.map((finding) => finding.fingerprintKey));
  });

  it('differs for a genuinely different problem on the same resource', async () => {
    const resourceKey = 'arn:aws:rds:eu-west-1:123456789012:db:orders';
    const publicAccess = await postureFingerprint('rds_instance_no_public_access', resourceKey);
    const noEncryption = await postureFingerprint('rds_instance_storage_encrypted', resourceKey);
    expect(publicAccess).not.toBe(noEncryption);
    expect(publicAccess).toMatch(/^[0-9a-f]{40}$/);
  });

  it('is sha1(event_code|resourceKey) and nothing else, so two sources agree on one row', async () => {
    const report = await mapOcsfToFindings(events(), { provider: 'aws', source: 'prowler' });
    const [first] = report.findings;
    expect(first).toBeDefined();
    expect(first?.fingerprintKey).toBe(await postureFingerprint(first?.eventCode ?? '', first?.resourceKey ?? ''));
  });

  it('separates two findings that share an event code but sit on different resources', async () => {
    const a = await postureFingerprint('s3_bucket_public_access', 'arn:aws:s3:::shop-backups');
    const b = await postureFingerprint('s3_bucket_public_access', 'arn:aws:s3:::shop-logs');
    expect(a).not.toBe(b);
  });
});
