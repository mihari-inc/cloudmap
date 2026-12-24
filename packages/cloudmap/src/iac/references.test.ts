// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { referenceContainmentRule, referenceEdgeRule } from './references.js';
import { GOLDEN_TAKEN_AT, byAddress, loadTfFixture } from './testing.js';
import { importTfShowPlan } from './tf-show-plan.js';
import { importTfShowState } from './tf-show-state.js';

const ARN = (service: string, type: string, name: string): string => `arn:aws:${service}:eu-west-1:000000000000:${type}/${name}`;

interface PlannedResource {
  readonly address: string;
  readonly type: string;
  readonly name: string;
  readonly values: Record<string, unknown>;
  /** `planned_values[].depends_on`, the explicit dependencies of the block. */
  readonly dependsOn?: readonly string[];
}

const planned = ({ address, type, name, values, dependsOn }: PlannedResource): Record<string, unknown> => ({
  address,
  mode: 'managed',
  type,
  name,
  provider_name: 'registry.terraform.io/hashicorp/aws',
  values,
  sensitive_values: {},
  ...(dependsOn === undefined ? {} : { depends_on: [...dependsOn] }),
});

/**
 * A plan whose `aws_instance.app` is being created: every attribute naming
 * another resource is still unknown, so `planned_values` carries none of them
 * and `configuration` is the only place the topology exists.
 */
const planDocument = (expressions: Record<string, unknown>, dependsOn?: readonly string[]): Record<string, unknown> => ({
  format_version: '1.2',
  terraform_version: '1.9.5',
  planned_values: {
    root_module: {
      resources: [
        planned({ address: 'aws_vpc.main', type: 'aws_vpc', name: 'main', values: { id: 'vpc-1', arn: ARN('ec2', 'vpc', 'vpc-1') } }),
        planned({
          address: 'aws_subnet.private',
          type: 'aws_subnet',
          name: 'private',
          values: { id: 'subnet-1', arn: ARN('ec2', 'subnet', 'subnet-1'), vpc_id: 'vpc-1', availability_zone: 'eu-west-1a' },
        }),
        planned({
          address: 'aws_security_group.app',
          type: 'aws_security_group',
          name: 'app',
          values: { id: 'sg-1', arn: ARN('ec2', 'security-group', 'sg-1'), vpc_id: 'vpc-1' },
        }),
        planned({ address: 'aws_s3_bucket.assets', type: 'aws_s3_bucket', name: 'assets', values: { id: 'assets', arn: 'arn:aws:s3:::assets' } }),
        planned({
          address: 'aws_instance.app',
          type: 'aws_instance',
          name: 'app',
          values: { tags: { Name: 'app' } },
          ...(dependsOn === undefined ? {} : { dependsOn }),
        }),
      ],
    },
  },
  resource_changes: [
    { address: 'aws_instance.app', mode: 'managed', type: 'aws_instance', name: 'app', change: { actions: ['create'], before: null, after: {} } },
  ],
  configuration: {
    root_module: {
      resources: [{ address: 'aws_instance.app', mode: 'managed', type: 'aws_instance', name: 'app', expressions }],
    },
  },
});

const refs = (...addresses: readonly string[]): Record<string, unknown> => ({ references: [...addresses] });

const importPlan = async (expressions: Record<string, unknown>, dependsOn?: readonly string[]) =>
  importTfShowPlan(planDocument(expressions, dependsOn), { takenAt: GOLDEN_TAKEN_AT });

/** Every unordered pair the relationships of a snapshot connect, and the types drawn on it. */
const typesByPair = (relationships: readonly { readonly type: string; readonly from: string; readonly to: string }[]): ReadonlyMap<string, readonly string[]> => {
  const pairs = new Map<string, readonly string[]>();
  for (const rel of relationships) {
    const key = rel.from < rel.to ? `${rel.from}|${rel.to}` : `${rel.to}|${rel.from}`;
    pairs.set(key, [...(pairs.get(key) ?? []), rel.type]);
  }
  return pairs;
};

describe('reference rule lookup', () => {
  it('routes a top-level attribute-edge path onto its relationship type', () => {
    expect(referenceEdgeRule('vpc_security_group_ids')).toEqual({ relType: 'secured_by', reverse: false });
    expect(referenceEdgeRule('security_groups')).toEqual({ relType: 'secured_by', reverse: false });
    expect(referenceEdgeRule('target_group_arn')).toEqual({ relType: 'routes_to', reverse: false });
    expect(referenceEdgeRule('role_arn')).toEqual({ relType: 'attached_to', reverse: false });
  });

  it('keeps the reversed direction of a rule that names its own source', () => {
    expect(referenceEdgeRule('load_balancer_arn')).toEqual({ relType: 'routes_to', reverse: true });
  });

  it('matches no rule that reaches inside a nested block, because an expression key is top level', () => {
    expect(referenceEdgeRule('vpc_config')).toBeUndefined();
    expect(referenceEdgeRule('default_action')).toBeUndefined();
    expect(referenceEdgeRule('launch_template')).toBeUndefined();
  });

  it('leaves an attribute no table names unmatched', () => {
    expect(referenceEdgeRule('subnets')).toBeUndefined();
    expect(referenceEdgeRule('ingress')).toBeUndefined();
    expect(referenceContainmentRule('subnets')).toBeUndefined();
  });

  it('routes the containment paths, ranked as the state path ranks them', () => {
    const subnet = referenceContainmentRule('subnet_id');
    const vpc = referenceContainmentRule('vpc_id');
    expect(subnet).toMatchObject({ subnet: true, network: false });
    expect(vpc).toMatchObject({ network: true, subnet: false });
    expect(subnet?.rank).toBeLessThan(vpc?.rank ?? Number.POSITIVE_INFINITY);
    expect(referenceContainmentRule('cluster_arn')?.rank).toBeLessThan(subnet?.rank ?? Number.POSITIVE_INFINITY);
    expect(referenceContainmentRule('subnetwork')).toMatchObject({ subnet: true });
  });
});

describe('configuration references of a plan', () => {
  it('draws a security-group reference as secured_by, never as a generic dependency', async () => {
    const { snapshot } = await importPlan({ vpc_security_group_ids: refs('aws_security_group.app.id', 'aws_security_group.app') });
    const at = byAddress(snapshot);
    const instance = at.get('aws_instance.app');
    const group = at.get('aws_security_group.app');
    expect(snapshot.relationships).toContainEqual(
      expect.objectContaining({ type: 'secured_by', from: instance?.id, to: group?.id, confidence: 'declared', source: 'terraform-plan' }),
    );
    expect(snapshot.relationships.some((r) => r.type === 'depends_on' && r.from === instance?.id && r.to === group?.id)).toBe(false);
  });

  it('draws a subnet reference as containment, not as an edge', async () => {
    const { snapshot } = await importPlan({ subnet_id: refs('aws_subnet.private.id', 'aws_subnet.private') });
    const at = byAddress(snapshot);
    const instance = at.get('aws_instance.app');
    const subnet = at.get('aws_subnet.private');
    expect(instance?.parentId).toBe(subnet?.id);
    expect(instance?.placement?.subnetId).toBe(subnet?.id);
    expect(snapshot.relationships.some((r) => r.from === instance?.id && r.to === subnet?.id)).toBe(false);
  });

  it('places a resource in the network its vpc_id reference names', async () => {
    const { snapshot } = await importPlan({ vpc_id: refs('aws_vpc.main.id', 'aws_vpc.main') });
    const at = byAddress(snapshot);
    const instance = at.get('aws_instance.app');
    expect(instance?.parentId).toBe(at.get('aws_vpc.main')?.id);
    expect(instance?.placement?.networkId).toBe(at.get('aws_vpc.main')?.id);
  });

  it('leaves a reference that matches no rule a depends_on', async () => {
    const { snapshot } = await importPlan({ user_data: refs('aws_s3_bucket.assets.id', 'aws_s3_bucket.assets') });
    const at = byAddress(snapshot);
    expect(snapshot.relationships).toContainEqual(
      expect.objectContaining({ type: 'depends_on', from: at.get('aws_instance.app')?.id, to: at.get('aws_s3_bucket.assets')?.id }),
    );
  });

  it('keeps the attribute of one expression out of the others', async () => {
    const { snapshot } = await importPlan({
      subnet_id: refs('aws_subnet.private'),
      vpc_security_group_ids: refs('aws_security_group.app'),
      user_data: refs('aws_s3_bucket.assets'),
    });
    const at = byAddress(snapshot);
    const from = at.get('aws_instance.app')?.id;
    const typed = snapshot.relationships.filter((r) => r.from === from).map((r) => `${r.type}|${r.to}`);
    expect(typed.sort()).toEqual([`depends_on|${at.get('aws_s3_bucket.assets')?.id}`, `secured_by|${at.get('aws_security_group.app')?.id}`]);
    expect(at.get('aws_instance.app')?.parentId).toBe(at.get('aws_subnet.private')?.id);
  });
});

/**
 * `terraform plan` against an EMPTY state: nothing is computed yet, so every
 * `planned_values` body is blank and the topology exists only in
 * `configuration` — the shape 08 §7.1 recommends as the import input.
 */
const emptyStatePlan = (document: unknown): Record<string, unknown> => {
  const clone = JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
  const blank = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) blank(item);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const record = node as Record<string, unknown>;
    if (typeof record['address'] === 'string' && typeof record['values'] === 'object' && record['values'] !== null) record['values'] = {};
    for (const value of Object.values(record)) blank(value);
  };
  blank(clone['planned_values']);
  return clone;
};

describe('an explicit depends_on beside a reference the same pair typed', () => {
  it('swallows the depends_on the typed reference already carries, on a plan whose attributes are unknown', async () => {
    const { snapshot } = await importPlan({ vpc_security_group_ids: refs('aws_security_group.app.id', 'aws_security_group.app') }, [
      'aws_security_group.app',
    ]);
    const at = byAddress(snapshot);
    const from = at.get('aws_instance.app')?.id;
    const to = at.get('aws_security_group.app')?.id;
    expect(snapshot.relationships).toContainEqual(expect.objectContaining({ type: 'secured_by', from, to }));
    expect(snapshot.relationships.filter((r) => r.from === from && r.to === to).map((r) => r.type)).toEqual(['secured_by']);
  });

  it('swallows it for a reversed rule too, where the typed edge runs the other way', async () => {
    const { snapshot } = await importPlan({ user_data: refs('aws_s3_bucket.assets') }, ['aws_s3_bucket.assets']);
    const at = byAddress(snapshot);
    const from = at.get('aws_instance.app')?.id;
    const to = at.get('aws_s3_bucket.assets')?.id;
    expect(snapshot.relationships.filter((r) => r.from === from && r.to === to).map((r) => r.type)).toEqual(['depends_on']);
  });

  it('draws at most one edge per pair on the estate fixture planned against an empty state', async () => {
    const { snapshot } = await importTfShowPlan(emptyStatePlan(loadTfFixture('aws-estate.show-plan.json')), { takenAt: GOLDEN_TAKEN_AT });
    const doubled = Array.from(typesByPair(snapshot.relationships)).filter(([, types]) => types.length > 1);
    expect(doubled).toEqual([]);
  });

  it('still draws at most one edge per pair on the estate fixture as shipped', async () => {
    const { snapshot } = await importTfShowPlan(loadTfFixture('aws-estate.show-plan.json'), { takenAt: GOLDEN_TAKEN_AT });
    const doubled = Array.from(typesByPair(snapshot.relationships)).filter(([, types]) => types.length > 1);
    expect(doubled).toEqual([]);
  });
});

describe('the state path', () => {
  it('is untouched: the show-state fixture still reproduces its golden edges and parents', async () => {
    const golden = loadTfFixture('aws-estate.show-state.golden.json') as { snapshot: { resources: readonly { id: string; parentId?: string }[]; relationships: readonly { key: string }[] } };
    const { snapshot } = await importTfShowState(loadTfFixture('aws-estate.show-state.json'), { takenAt: GOLDEN_TAKEN_AT });
    expect(snapshot.relationships.map((r) => r.key)).toEqual(golden.snapshot.relationships.map((r) => r.key));
    expect(snapshot.resources.map((r) => `${r.id}<${r.parentId ?? ''}`)).toEqual(golden.snapshot.resources.map((r) => `${r.id}<${r.parentId ?? ''}`));
  });
});
