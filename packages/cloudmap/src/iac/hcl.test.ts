// SPDX-License-Identifier: MIT
/**
 * The HCL reader, fed the JSON an out-of-process `hcl2json` emits.
 *
 * What is asserted here is the HONEST REPRESENTATION of ADR-20: source code is not an
 * observation, so a `count` block becomes ONE node plus a recorded unknown, never a
 * guessed expansion.
 */
import { describe, expect, it } from 'vitest';

import { importHcl, readHclBlocks } from './hcl.js';
import type { HclFile } from './hcl.js';

const file = (path: string, document: unknown): HclFile => ({ path, document });

/** `main.tf`: one VPC, one subnet in it, a counted instance in the subnet. */
const MAIN = {
  resource: {
    aws_vpc: { main: [{ cidr_block: '10.0.0.0/16', tags: { Name: 'main' } }] },
    aws_subnet: { private: [{ vpc_id: '${aws_vpc.main.id}', cidr_block: '10.0.1.0/24' }] },
    aws_instance: {
      web: [{ count: '${var.web_count}', instance_type: 't3.micro', subnet_id: '${aws_subnet.private.id}' }],
    },
  },
  variable: { web_count: [{ default: 2 }] },
  module: { logging: [{ source: './modules/logging', bucket: 'logs' }] },
  data: { aws_ami: { ubuntu: [{ most_recent: true }] } },
};

describe('readHclBlocks', () => {
  it('reads one block per resource label pair, keyed by its Terraform address', () => {
    const blocks = readHclBlocks([file('main.tf', MAIN)]);
    expect(blocks.map((b) => b.address).sort()).toEqual(['aws_instance.web', 'aws_subnet.private', 'aws_vpc.main']);
    expect(blocks.find((b) => b.address === 'aws_vpc.main')?.file).toBe('main.tf');
  });

  it('refuses a document that is not an hcl2json object', () => {
    expect(() => readHclBlocks([file('main.tf', '[not json]')])).toThrow(/hcl2json/);
  });
});

describe('importHcl', () => {
  it('produces blueprint rows: one resource per block, addressed, never expanded', async () => {
    const read = await importHcl([file('main.tf', MAIN)]);
    expect(read.resources.map((r) => r.name).sort()).toEqual(['main', 'private', 'web']);
    expect(read.resources.map((r) => r.nativeId).sort()).toEqual([
      'tf:aws_instance.web',
      'tf:aws_subnet.private',
      'tf:aws_vpc.main',
    ]);
    // A counted block is ONE node: no web[0], no web[1].
    expect(read.resources.filter((r) => /\[/.test(r.name))).toEqual([]);
  });

  it('stamps the rows as asserted, not observed', async () => {
    const read = await importHcl([file('main.tf', MAIN)]);
    expect(new Set(read.resources.map((r) => r.provenance.source))).toEqual(new Set(['manual']));
  });

  it('records the unknown cardinality of a count block rather than guessing it', async () => {
    const read = await importHcl([file('main.tf', MAIN)]);
    const counted = read.unresolved.filter((u) => u.kind === 'count');
    expect(counted).toHaveLength(1);
    expect(counted[0]?.address).toBe('aws_instance.web');
    expect(counted[0]?.expression).toBe('${var.web_count}');
  });

  it('records a module call it did not expand, and a data block it did not treat as a resource', async () => {
    const read = await importHcl([file('main.tf', MAIN)]);
    expect(read.unresolved.filter((u) => u.kind === 'module').map((u) => u.address)).toEqual(['module.logging']);
    expect(read.unresolved.filter((u) => u.kind === 'data').map((u) => u.address)).toEqual(['data.aws_ami.ubuntu']);
    expect(read.resources.some((r) => r.name === 'logging' || r.name === 'ubuntu')).toBe(false);
  });

  it('draws the edges the interpolations declare', async () => {
    const read = await importHcl([file('main.tf', MAIN)]);
    const vpc = read.resources.find((r) => r.nativeId === 'tf:aws_vpc.main');
    const subnet = read.resources.find((r) => r.nativeId === 'tf:aws_subnet.private');
    const instance = read.resources.find((r) => r.nativeId === 'tf:aws_instance.web');
    expect(subnet?.parentId).toBe(vpc?.id);
    expect(instance?.parentId).toBe(subnet?.id);
  });

  it('keeps an unresolved expression verbatim in raw but never lets it become an identity', async () => {
    const read = await importHcl([file('main.tf', MAIN)]);
    const instance = read.resources.find((r) => r.nativeId === 'tf:aws_instance.web');
    // The file says `${aws_subnet.private.id}`, so the document says `${aws_subnet.private.id}`.
    expect(JSON.stringify(instance?.raw)).toMatch(/\$\{aws_subnet\.private\.id}/);
    expect(read.resources.flatMap((r) => r.akas).filter((aka) => aka.includes('${'))).toEqual([]);
    expect(read.resources.every((r) => !r.nativeId.includes('${'))).toBe(true);
  });

  it('loses no unknown to the scrub: `count` is not an allowlisted attribute, so it lives in unresolved', async () => {
    const read = await importHcl([file('main.tf', MAIN)]);
    const instance = read.resources.find((r) => r.nativeId === 'tf:aws_instance.web');
    expect(JSON.stringify(instance?.raw)).not.toMatch(/web_count/);
    expect(read.unresolved.map((u) => u.expression)).toContain('${var.web_count}');
  });

  it('resolves a literal provider region, and only a literal one', async () => {
    const literal = await importHcl([file('main.tf', { ...MAIN, provider: { aws: [{ region: 'eu-west-1' }] } })]);
    expect(new Set(literal.resources.map((r) => r.scope.region))).toEqual(new Set(['eu-west-1']));
    const interpolated = await importHcl([file('main.tf', { ...MAIN, provider: { aws: [{ region: '${var.region}' }] } })]);
    expect(interpolated.resources.every((r) => r.scope.region !== '${var.region}')).toBe(true);
  });

  it('merges several files into one graph, because a module directory is many files', async () => {
    const read = await importHcl([
      file('vpc.tf', { resource: { aws_vpc: { main: [{ cidr_block: '10.0.0.0/16' }] } } }),
      file('subnet.tf', { resource: { aws_subnet: { private: [{ vpc_id: '${aws_vpc.main.id}' }] } } }),
    ]);
    expect(read.resources).toHaveLength(2);
    expect(read.resources.find((r) => r.nativeId === 'tf:aws_subnet.private')?.parentId).toBe(
      read.resources.find((r) => r.nativeId === 'tf:aws_vpc.main')?.id,
    );
  });

  it('is deterministic: the same files twice give the same ids', async () => {
    const [a, b] = await Promise.all([importHcl([file('main.tf', MAIN)]), importHcl([file('main.tf', MAIN)])]);
    expect(a.resources.map((r) => r.id)).toEqual(b.resources.map((r) => r.id));
  });
});
