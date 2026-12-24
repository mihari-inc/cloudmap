// SPDX-License-Identifier: MIT
/**
 * Kubescape is the OPTIONAL second source. Its own report is not OCSF, so it is adapted
 * into the same detection findings and meets the one mapper — the alternative, a second
 * mapper, is how two sources drift into two different ideas of what a finding is.
 */
import { describe, expect, it } from 'vitest';

import { loadFixtureJson } from '../iac/testing.js';
import type { Snapshot } from '../model/snapshot.js';
import { kubescapeToOcsf } from './kubescape.js';
import { mapOcsfToFindings } from './ocsf-to-findings.js';
import { resourceKeyIndex } from './resource-key.js';

const report = () => loadFixtureJson('posture/kubescape-k8s.report.json');
const cluster = () => loadFixtureJson('snapshots/k8s-cluster.json') as Snapshot;

describe('kubescapeToOcsf', () => {
  it('turns failed controls into detection findings and leaves passed ones as evidence the control ran', () => {
    const events = kubescapeToOcsf(report());
    expect(events).toHaveLength(3);
    expect(events.filter((event) => event.status_code === 'FAIL')).toHaveLength(2);
    expect(events.map((event) => event.metadata?.event_code)).toEqual(['C-0016', 'C-0034', 'C-0017']);
  });

  it('names the resource the way the map does, so the finding lands on the workload', async () => {
    const snapshot = cluster();
    const mapped = await mapOcsfToFindings(kubescapeToOcsf(report()), {
      provider: 'kubernetes',
      source: 'kubescape',
      index: resourceKeyIndex(snapshot),
    });
    const deployment = snapshot.resources.find((r) => r.nativeId === '1b2c3d4e-5f60-4718-9a2b-3c4d5e6f7a8b');
    expect(mapped.findings).toHaveLength(2);
    expect(mapped.findings[0]).toMatchObject({ checkId: 'chk-cloud-kubernetes', resourceKey: deployment?.id, resolved: true });
    expect(mapped.ranCheckIds).toEqual(['chk-cloud-kubernetes']);
  });

  it('reads a report whose shape it does not recognise as empty rather than throwing', () => {
    expect(kubescapeToOcsf({ results: 'not an array' })).toEqual([]);
    expect(kubescapeToOcsf(null)).toEqual([]);
  });
});
