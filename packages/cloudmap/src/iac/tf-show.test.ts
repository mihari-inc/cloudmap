// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { detectTerraformDocument, importTerraform } from './detect.js';
import { importTofuShowState, importOpenTofu } from './opentofu.js';
import { GOLDEN_TAKEN_AT, byAddress, loadTfFixture } from './testing.js';
import { assertShowFormatVersion, importTfShowState, readShowState, stripIndex } from './tf-show-state.js';
import { importTfShowPlan, planActionKind, readChanges, readConfiguration } from './tf-show-plan.js';
import { importTfstateV4 } from './tfstate-v4.js';
import { E_TF_SHOW_INVALID, E_TF_SHOW_VERSION_UNSUPPORTED } from './types.js';

const options = { takenAt: GOLDEN_TAKEN_AT };
const showState = () => loadTfFixture('aws-estate.show-state.json');
const showPlan = () => loadTfFixture('aws-estate.show-plan.json') as Record<string, unknown>;

const codeOf = async (fn: () => unknown): Promise<string> => {
  try {
    await fn();
  } catch (error) {
    return isCloudmapError(error) ? error.code : `not-a-cloudmap-error:${String(error)}`;
  }
  return 'no-error';
};

describe('assertShowFormatVersion', () => {
  it('rejects a format_version outside 1.x', async () => {
    expect(await codeOf(() => assertShowFormatVersion({ format_version: '2.0', values: {} }))).toBe(E_TF_SHOW_VERSION_UNSUPPORTED);
    expect(await codeOf(() => assertShowFormatVersion({ format_version: 0.1 }))).toBe(E_TF_SHOW_VERSION_UNSUPPORTED);
  });

  it('accepts every 1.x minor and a document that omits the field', () => {
    expect(() => assertShowFormatVersion({ format_version: '1.2' })).not.toThrow();
    expect(() => assertShowFormatVersion({ values: {} })).not.toThrow();
  });

  it('rejects a document without values.root_module', async () => {
    expect(await codeOf(() => readShowState({ format_version: '1.0' }))).toBe(E_TF_SHOW_INVALID);
    expect(await codeOf(() => assertShowFormatVersion('nope'))).toBe(E_TF_SHOW_INVALID);
  });
});

describe('importTfShowState', () => {
  it('walks child_modules recursively', async () => {
    const { snapshot } = await importTfShowState(showState(), options);
    const at = byAddress(snapshot);
    expect(at.has('module.data.aws_db_instance.main')).toBe(true);
    expect(at.get('module.data.aws_db_instance.main')?.kind).toBe('database');
  });

  it('describes the same estate as the raw v4 state, down to the content hash', async () => {
    const fromShow = await importTfShowState(showState(), options);
    const fromRaw = await importTfstateV4(loadTfFixture('aws-estate.tfstate.json'), options);
    expect(fromShow.snapshot.id).toBe(fromRaw.snapshot.id);
    expect(fromShow.snapshot.stats).toEqual(fromRaw.snapshot.stats);
  });

  it('strips the paths marked in sensitive_values', async () => {
    const { snapshot, redactions } = await importTfShowState(showState(), options);
    const db = byAddress(snapshot).get('module.data.aws_db_instance.main');
    expect(JSON.stringify(db?.raw)).not.toContain('hunter2');
    expect(redactions.some((r) => r.reason === 'sensitive_path')).toBe(true);
  });

  it('is reachable through the OpenTofu aliases', async () => {
    const viaTofu = await importTofuShowState(showState(), options);
    const viaTerraform = await importTfShowState(showState(), options);
    expect(viaTofu.snapshot.id).toBe(viaTerraform.snapshot.id);
    expect((await importOpenTofu(showState(), options)).snapshot.id).toBe(viaTerraform.snapshot.id);
  });
});

describe('stripIndex', () => {
  it('removes count and for_each keys only', () => {
    expect(stripIndex('aws_subnet.private[0]')).toBe('aws_subnet.private');
    expect(stripIndex('aws_subnet.private["a"]')).toBe('aws_subnet.private');
    expect(stripIndex('module.data.aws_db_instance.main')).toBe('module.data.aws_db_instance.main');
  });
});

describe('planActionKind', () => {
  it('collapses a delete+create pair into a replace', () => {
    expect(planActionKind(['delete', 'create'])).toBe('replace');
    expect(planActionKind(['create', 'delete'])).toBe('replace');
    expect(planActionKind(['update'])).toBe('update');
    expect(planActionKind([])).toBe('no-op');
  });
});

describe('importTfShowPlan', () => {
  it('keeps resource_changes[].change.actions as an overlay, never on the resource', async () => {
    const { snapshot, plan } = await importTfShowPlan(showPlan(), options);
    const at = byAddress(snapshot);
    const replaced = at.get('aws_instance.app[0]');
    expect(plan?.changes.length).toBe(readChanges(showPlan()).length);
    const change = plan?.byResourceId[replaced?.id ?? ''];
    expect(change?.actions).toEqual(['delete', 'create']);
    expect(change?.action).toBe('replace');
    expect(plan?.changes.find((c) => c.address === 'aws_security_group.alb')?.action).toBe('update');
    expect(plan?.changes.find((c) => c.address === 'aws_subnet.private[2]')?.action).toBe('create');
    expect(JSON.stringify(replaced)).not.toContain('actions');
  });

  it('marks every row terraform-plan and keeps the snapshot a plain declared snapshot', async () => {
    const { snapshot } = await importTfShowPlan(showPlan(), options);
    expect(snapshot.kind).toBe('declared');
    expect(snapshot.resources.every((r) => r.provenance.source === 'terraform-plan')).toBe(true);
    expect(snapshot.relationships.every((r) => r.source === 'terraform-plan' && r.confidence === 'declared')).toBe(true);
  });

  it('carries a planned resource whose id is still unknown under tf:<address>', async () => {
    const { snapshot } = await importTfShowPlan(showPlan(), options);
    const created = byAddress(snapshot).get('aws_subnet.private[2]');
    expect(created?.nativeId).toBe('tf:aws_subnet.private[2]');
    expect(created?.kind).toBe('subnet');
    expect(created?.scope.account).toBe('000000000000');
  });

  it('recovers a row that only exists in change.before', async () => {
    const { snapshot, plan } = await importTfShowPlan(showPlan(), options);
    const deleted = byAddress(snapshot).get('aws_instance.legacy');
    expect(deleted).toBeDefined();
    expect(plan?.byResourceId[deleted?.id ?? '']?.action).toBe('delete');
  });

  it('turns configuration expression references into declared depends_on edges', async () => {
    const { snapshot } = await importTfShowPlan(showPlan(), options);
    const at = byAddress(snapshot);
    const eks = at.get('aws_eks_cluster.main');
    const subnetA = at.get('aws_subnet.private[0]');
    const subnetB = at.get('aws_subnet.private[1]');
    expect(snapshot.relationships).toContainEqual(
      expect.objectContaining({ type: 'depends_on', from: eks?.id, to: subnetA?.id, confidence: 'declared' }),
    );
    expect(snapshot.relationships).toContainEqual(expect.objectContaining({ type: 'depends_on', from: eks?.id, to: subnetB?.id }));
  });

  it('pairs count instances by index when the reference is a bare resource address', async () => {
    const { snapshot } = await importTfShowPlan(showPlan(), options);
    const at = byAddress(snapshot);
    const instanceA = at.get('aws_instance.app[0]');
    const subnetB = at.get('aws_subnet.private[1]');
    expect(snapshot.relationships.some((r) => r.from === instanceA?.id && r.to === subnetB?.id)).toBe(false);
  });

  it('ignores references that name no resource (var, local, count)', () => {
    const references = readConfiguration((showPlan()['configuration'] as Record<string, unknown>)['root_module']);
    expect(references.some((r) => r.to === 'var.ami_id')).toBe(true);
    expect(references.some((r) => r.to === 'count.index')).toBe(true);
  });
});

describe('detectTerraformDocument', () => {
  it('tells the three documents apart', () => {
    expect(detectTerraformDocument(loadTfFixture('aws-estate.tfstate.json'))).toBe('tfstate');
    expect(detectTerraformDocument(showState())).toBe('show-state');
    expect(detectTerraformDocument(showPlan())).toBe('show-plan');
    expect(detectTerraformDocument(loadTfFixture('unsupported-v3.tfstate.json'))).toBe('tfstate');
    expect(detectTerraformDocument({ hello: 'world' })).toBeUndefined();
  });

  it('routes each document to its reader and reports an unknown shape', async () => {
    expect((await importTerraform(showPlan(), options)).plan).toBeDefined();
    expect((await importTerraform(showState(), options)).plan).toBeUndefined();
    expect(await codeOf(() => importTerraform({ hello: 'world' }))).toBe('E_IAC_FORMAT_UNKNOWN');
  });
});
