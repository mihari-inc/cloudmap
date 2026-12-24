// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { validateSnapshot } from '../model/snapshot.js';
import { importTerraform } from './detect.js';
import { GOLDEN_TAKEN_AT, loadTfFixture } from './testing.js';

/** The Google Cloud estate fixture, imported through the tfstate v4 reader. */
const imported = async () => await importTerraform(loadTfFixture('gcp-estate.tfstate.json'), { takenAt: GOLDEN_TAKEN_AT });

describe('a google tfstate', () => {
  it('imports into a snapshot the engine validates', async () => {
    const { snapshot } = await imported();
    expect(() => validateSnapshot(snapshot)).not.toThrow();
    expect(snapshot.kind).toBe('declared');
  });

  it('resolves every google_* row onto the Google Cloud registry', async () => {
    const { snapshot } = await imported();
    const unresolved = snapshot.resources.filter((row) => row.provider !== 'gcp');
    expect(unresolved.map((row) => row.type)).toEqual([]);
    expect(snapshot.resources.filter((row) => row.kind === 'unknown').map((row) => row.type)).toEqual([]);
  });

  it('gives the CAI asset types the registry is keyed by', async () => {
    const { snapshot } = await imported();
    const byType = new Map(snapshot.resources.map((row) => [row.type, row]));
    expect(byType.get('compute.googleapis.com/Instance')?.kind).toBe('instance');
    expect(byType.get('compute.googleapis.com/Network')?.kind).toBe('network');
    expect(byType.get('compute.googleapis.com/Subnetwork')?.kind).toBe('subnet');
    expect(byType.get('container.googleapis.com/Cluster')?.kind).toBe('container_cluster');
    expect(byType.get('sqladmin.googleapis.com/Instance')?.kind).toBe('database');
    expect(byType.get('storage.googleapis.com/Bucket')?.kind).toBe('bucket');
    expect(byType.get('pubsub.googleapis.com/Topic')?.kind).toBe('topic');
    expect(byType.get('dns.googleapis.com/ManagedZone')?.kind).toBe('dns_zone');
    expect(byType.get('iam.googleapis.com/ServiceAccount')?.kind).toBe('iam_user');
    expect(byType.get('secretmanager.googleapis.com/Secret')?.kind).toBe('secret');
    expect(byType.get('run.googleapis.com/Service')?.kind).toBe('container');
    expect(byType.get('cloudresourcemanager.googleapis.com/Project')?.kind).toBe('account');
  });

  it('is stable across two runs of the same input', async () => {
    const [a, b] = await Promise.all([imported(), imported()]);
    expect(JSON.stringify(a.snapshot)).toBe(JSON.stringify(b.snapshot));
  });
});
