// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { addressId } from './resource.js';
import { GOLDEN_TAKEN_AT, byAddress, loadTfFixture } from './testing.js';
import { assertTfstateV4, importTfstateV4, readTfstateV4 } from './tfstate-v4.js';
import { E_TFSTATE_INVALID, E_TFSTATE_VERSION_UNSUPPORTED } from './types.js';

const options = { takenAt: GOLDEN_TAKEN_AT };
const state = () => loadTfFixture('aws-estate.tfstate.json');

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return isCloudmapError(error) ? error.code : `not-a-cloudmap-error:${String(error)}`;
  }
  return 'no-error';
};

describe('assertTfstateV4', () => {
  it('rejects a v3 state with E_TFSTATE_VERSION_UNSUPPORTED and names the version', () => {
    const v3 = loadTfFixture('unsupported-v3.tfstate.json');
    expect(codeOf(() => assertTfstateV4(v3))).toBe(E_TFSTATE_VERSION_UNSUPPORTED);
    expect(() => assertTfstateV4(v3)).toThrow(/version 3/);
    expect(() => assertTfstateV4(v3)).toThrow(/terraform state pull/);
  });

  it('rejects a v5 state with the same code', () => {
    expect(codeOf(() => assertTfstateV4(loadTfFixture('unsupported-v5.tfstate.json')))).toBe(E_TFSTATE_VERSION_UNSUPPORTED);
  });

  it('rejects documents that are not state files at all', () => {
    expect(codeOf(() => assertTfstateV4(null))).toBe(E_TFSTATE_INVALID);
    expect(codeOf(() => assertTfstateV4([]))).toBe(E_TFSTATE_INVALID);
    expect(codeOf(() => assertTfstateV4({ format_version: '1.0' }))).toBe(E_TFSTATE_INVALID);
    expect(codeOf(() => assertTfstateV4({ version: 4, resources: {} }))).toBe(E_TFSTATE_INVALID);
  });

  it('rejects before reading a single attribute', async () => {
    await expect(importTfstateV4({ version: 3, resources: [{ boom: true }] })).rejects.toThrow(/version 3/);
  });
});

describe('readTfstateV4', () => {
  it('expands count instances into indexed addresses and keeps the module prefix', () => {
    const instances = readTfstateV4(assertTfstateV4(state()));
    const addresses = instances.map((i) => i.address);
    expect(addresses).toContain('aws_subnet.private[0]');
    expect(addresses).toContain('aws_subnet.private[1]');
    expect(addresses).toContain('module.data.aws_db_instance.main');
    const subnet = instances.find((i) => i.address === 'aws_subnet.private[1]');
    expect(subnet?.configAddress).toBe('aws_subnet.private');
    expect(subnet?.indexKey).toBe(1);
  });

  it('reads the sensitive_attributes paths of each instance', () => {
    const instances = readTfstateV4(assertTfstateV4(loadTfFixture('planted-secrets.tfstate.json')));
    const db = instances.find((i) => i.type === 'aws_db_instance');
    expect(db?.sensitivePaths).toContainEqual(['password']);
    expect(db?.sensitivePaths).toContainEqual(['master_user_secret', 0, 'secret_string']);
  });
});

describe('importTfstateV4', () => {
  it('produces a declared snapshot whose rows all come from terraform-state', async () => {
    const { snapshot } = await importTfstateV4(state(), options);
    expect(snapshot.kind).toBe('declared');
    expect(snapshot.ref).toBe('00000000-1111-2222-3333-444444444444@42');
    expect(snapshot.resources.every((r) => r.provenance.source === 'terraform-state')).toBe(true);
    expect(snapshot.relationships.every((r) => r.confidence === 'declared')).toBe(true);
    expect(snapshot.scopes).toEqual([{ provider: 'aws', externalId: '000000000000' }]);
  });

  it('takes nativeId from the ARN and keeps tf:<address> and the terraform id as akas', async () => {
    const { snapshot } = await importTfstateV4(state(), options);
    const instance = snapshot.resources.find((r) => r.name === 'app[0]');
    expect(instance?.nativeId).toBe('arn:aws:ec2:eu-west-1:000000000000:instance/i-0aa11bb22cc33dd44');
    expect(instance?.akas).toContain(addressId('aws_instance.app[0]'));
    expect(instance?.akas).toContain('i-0aa11bb22cc33dd44');
    expect(instance?.type).toBe('AWS::EC2::Instance');
    expect(instance?.kind).toBe('instance');
    expect(instance?.scope).toEqual({ provider: 'aws', account: '000000000000', region: 'eu-west-1', zone: 'eu-west-1a' });
  });

  it('falls back to tf:<address> when the type has no live counterpart', async () => {
    const unknown = {
      version: 4,
      lineage: 'lin',
      resources: [{ mode: 'managed', type: 'acme_widget', name: 'w', provider: 'p', instances: [{ attributes: { id: 'w-1' } }] }],
    };
    const { snapshot } = await importTfstateV4(unknown, options);
    const resource = snapshot.resources[0];
    expect(resource?.nativeId).toBe('tf:acme_widget.w');
    expect(resource?.provider).toBe('terraform');
    expect(resource?.type).toBe('terraform:acme_widget');
    expect(resource?.kind).toBe('unknown');
    expect(resource?.scope.account).toBe('tf:lin');
    expect(resource?.akas).toContain('w-1');
  });

  it('derives containment from subnet_id, vpc_id and vpc_config[].vpc_id', async () => {
    const { snapshot } = await importTfstateV4(state(), options);
    const at = byAddress(snapshot);
    const vpc = at.get('aws_vpc.main');
    const subnetA = at.get('aws_subnet.private[0]');
    expect(vpc?.parentId).toBeNull();
    expect(subnetA?.parentId).toBe(vpc?.id);
    expect(at.get('aws_instance.app[0]')?.parentId).toBe(subnetA?.id);
    expect(at.get('aws_lb.public')?.parentId).toBe(vpc?.id);
    expect(at.get('aws_eks_cluster.main')?.parentId).toBe(vpc?.id);
    expect(at.get('module.data.aws_db_instance.main')?.parentId).toBeNull();
    expect(at.get('aws_instance.app[0]')?.placement).toEqual({ subnetId: subnetA?.id, zone: 'eu-west-1a' });
    expect(at.get('aws_lb.public')?.placement).toEqual({ networkId: vpc?.id });
  });

  it('turns edge-only types into relationships and never into nodes', async () => {
    const { snapshot } = await importTfstateV4(state(), options);
    const at = byAddress(snapshot);
    expect(at.has('aws_security_group_rule.app_from_alb')).toBe(false);
    expect(at.has('aws_lb_target_group_attachment.app[0]')).toBe(false);
    expect(snapshot.relationships).toContainEqual(
      expect.objectContaining({
        type: 'secured_by',
        from: at.get('aws_security_group.app')?.id,
        to: at.get('aws_security_group.alb')?.id,
        attrs: { port: 8080, protocol: 'tcp', rule: 'ingress' },
      }),
    );
    expect(snapshot.relationships).toContainEqual(
      expect.objectContaining({ type: 'routes_to', from: at.get('aws_lb_target_group.app')?.id, to: at.get('aws_instance.app[0]')?.id }),
    );
    expect(snapshot.relationships).toContainEqual(
      expect.objectContaining({ type: 'routes_to', from: at.get('aws_lb_target_group.app')?.id, to: at.get('aws_instance.app[1]')?.id }),
    );
  });

  it('routes the load balancer chain LB -> listener -> target group', async () => {
    const { snapshot } = await importTfstateV4(state(), options);
    const at = byAddress(snapshot);
    const lb = at.get('aws_lb.public');
    const listener = at.get('aws_lb_listener.https');
    const tg = at.get('aws_lb_target_group.app');
    expect(snapshot.relationships).toContainEqual(expect.objectContaining({ type: 'routes_to', from: lb?.id, to: listener?.id }));
    expect(snapshot.relationships).toContainEqual(expect.objectContaining({ type: 'routes_to', from: listener?.id, to: tg?.id }));
  });

  it('is deterministic: the same input hashes to the same snapshot id', async () => {
    const a = await importTfstateV4(state(), options);
    const b = await importTfstateV4(state(), { ...options, takenAt: '2030-01-01T00:00:00.000Z' });
    expect(a.snapshot.id).toBe(b.snapshot.id);
  });
});
