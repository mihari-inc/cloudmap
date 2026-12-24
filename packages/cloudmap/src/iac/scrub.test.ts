// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { REDACTED_MARKER } from '../scrub/index.js';
import { importTerraform } from './detect.js';
import { byAddress, loadTfFixture } from './testing.js';
import type { TerraformImport } from './types.js';

/**
 * Markers planted in the fixtures. None of them may appear anywhere in the
 * serialised import — not in `raw`, not in `tags`, not in an aka, not in a
 * relationship attribute.
 */
const PLANTED = Object.freeze([
  'AKIAIOSFODNN7EXAMPLE',
  'BEGIN RSA PRIVATE KEY',
  'cm-planted',
  'hunter2',
  'IyEvYmluL2Jhc2g',
]);

const FIXTURES = Object.freeze([
  'planted-secrets.tfstate.json',
  'planted-secrets.show-state.json',
  'aws-estate.tfstate.json',
  'aws-estate.show-state.json',
  'aws-estate.show-plan.json',
]);

const importFixture = async (name: string): Promise<TerraformImport> =>
  importTerraform(loadTfFixture(name), { takenAt: '2026-09-08T00:00:00.000Z' });

describe('scrub at parse', () => {
  it.each(FIXTURES)('leaves no planted secret anywhere in the output of %s', async (name) => {
    const imported = await importFixture(name);
    const serialised = JSON.stringify(imported);
    for (const marker of PLANTED) expect(serialised).not.toContain(marker);
  });

  it('drops the sensitive attributes but keeps the structural ones', async () => {
    const { snapshot } = await importFixture('planted-secrets.tfstate.json');
    const box = byAddress(snapshot).get('aws_instance.secret_box');
    const raw = box?.raw as Record<string, unknown>;
    expect(raw['user_data']).toBeUndefined();
    expect(raw['private_key']).toBeUndefined();
    expect(raw['connection_string']).toBeUndefined();
    expect(raw['subnet_id']).toBe('subnet-0aa11bb22cc33dd44');
    expect(raw['instance_type']).toBe('t3.small');
  });

  it('redacts a secret-shaped tag value instead of dropping the tag', async () => {
    const { snapshot } = await importFixture('planted-secrets.tfstate.json');
    const box = byAddress(snapshot).get('aws_instance.secret_box');
    expect(box?.tags['access_key']).toBe(REDACTED_MARKER);
    expect(box?.tags['Name']).toBe('secret-box');
  });

  it('reports every removal it made', async () => {
    const { redactions } = await importFixture('planted-secrets.tfstate.json');
    const reasons = new Set(redactions.map((r) => r.reason));
    expect(reasons.has('sensitive_path')).toBe(true);
    expect(reasons.has('not_allowlisted')).toBe(true);
    expect(redactions.every((r) => typeof r.path === 'string')).toBe(true);
  });

  it('never lets a secret-shaped string become an aka', async () => {
    const { snapshot } = await importFixture('planted-secrets.tfstate.json');
    for (const resource of snapshot.resources) {
      for (const aka of [resource.nativeId, ...resource.akas]) {
        for (const marker of PLANTED) expect(aka).not.toContain(marker);
      }
    }
  });

  it('redacts a secret-shaped endpoint, address and status Terraform never marked sensitive', async () => {
    const { snapshot, redactions } = await importFixture('planted-secrets.tfstate.json');
    const db = byAddress(snapshot).get('aws_db_instance.leaky_endpoint');
    expect(db).toBeDefined();
    expect(db?.network?.dnsNames).toEqual([REDACTED_MARKER]);
    expect(db?.stateRaw).toBe(REDACTED_MARKER);
    const mine = redactions.filter((r) => r.resourceId === db?.id);
    expect(mine.some((r) => r.field === 'network' && r.reason === 'secret_pattern')).toBe(true);
    expect(mine.some((r) => r.field === 'state' && r.reason === 'secret_pattern')).toBe(true);
  });
});
