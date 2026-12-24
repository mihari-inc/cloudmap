// SPDX-License-Identifier: MIT
/**
 * Writes the layout fixtures:
 *   fixtures/perf/synthetic-2k.json, fixtures/perf/synthetic-5k.json,
 *   fixtures/perf/10k.json — synthetic AWS estates (account > region > VPC >
 *   subnet > leaves, 2 availability zones) used by the layout measurement spike
 *   and the perf tests. The 10k estate is written MINIFIED: pretty-printed it is
 *   13 MB against 7 MB on one line, and nobody reads a 10 060-resource fixture by
 *   eye. Minified `JSON.stringify` is exactly as deterministic as the indented one;
 *   fixtures/layout/vpc-2az-cross-az-cycle.json — the partitioning gate fixture
 *   (one VPC, two AZ partitions, an ALB in AZ-a routing to instances in both AZs,
 *   `secured_by` / `peers_with` edges pointing back so a partition-crossing cycle exists).
 *
 * Deterministic: seeded PRNG, fixed timestamps, ids computed with the model's
 * identity recipe. Run with `pnpm --filter @mihari/cloudmap run gen:synthetic`.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildUrn, contentHash, rawHash, resourceId } from '../src/model/ids.js';
import type { Relationship } from '../src/model/relationship.js';
import { relationshipKey } from '../src/model/relationship.js';
import type { Resource } from '../src/model/resource.js';
import type { Snapshot } from '../src/model/snapshot.js';
import { SNAPSHOT_SCHEMA, computeStats, validateSnapshot } from '../src/model/snapshot.js';
import { resolveType } from '../src/registry/index.js';

const ACCOUNT = '123456789012';
const TAKEN_AT = '2026-09-01T08:00:00.000Z';
const ZONES = ['a', 'b'] as const;

/** Shape of one synthetic estate. */
interface Shape {
  readonly name: string;
  readonly regions: number;
  readonly vpcsPerRegion: number;
  readonly subnetsPerVpc: number;
  /** Leaves per subnet by kind — every count stays ≤ 40 so nothing summarises at the default threshold. */
  readonly leaves: Readonly<Record<'instance' | 'function' | 'database' | 'cache', number>>;
  readonly routesPerAlb: number;
  /** Indented output. Off for the 10k estate, which nobody reads by eye — see the module docblock. */
  readonly pretty?: boolean;
}

const SHAPES: readonly Shape[] = [
  { name: 'synthetic-2k', regions: 2, vpcsPerRegion: 4, subnetsPerVpc: 4, leaves: { instance: 30, function: 12, database: 10, cache: 8 }, routesPerAlb: 12 },
  { name: 'synthetic-5k', regions: 3, vpcsPerRegion: 5, subnetsPerVpc: 4, leaves: { instance: 40, function: 16, database: 12, cache: 12 }, routesPerAlb: 16 },
  // 10 060 resources: 1 account + 3 regions + 24 VPCs + 120 subnets + 48 security groups + 24 ALBs + 9 840 leaves.
  // Named `10k` rather than `synthetic-10k` because that is the path the perf budget script and docs/perf.md name.
  { name: '10k', regions: 3, vpcsPerRegion: 8, subnetsPerVpc: 5, leaves: { instance: 40, function: 18, database: 12, cache: 12 }, routesPerAlb: 20, pretty: false },
];

const TYPES = {
  account: 'AWS::Organizations::Account',
  region: 'cm::Region',
  vpc: 'AWS::EC2::VPC',
  subnet: 'AWS::EC2::Subnet',
  sg: 'AWS::EC2::SecurityGroup',
  alb: 'AWS::ElasticLoadBalancingV2::LoadBalancer',
  instance: 'AWS::EC2::Instance',
  function: 'AWS::Lambda::Function',
  database: 'AWS::RDS::DBInstance',
  cache: 'AWS::ElastiCache::CacheCluster',
} as const;

/** mulberry32 — a tiny seeded PRNG, deterministic across platforms. */
const prng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

interface Spec {
  readonly type: string;
  readonly nativeId: string;
  readonly local: string;
  readonly name: string;
  readonly region?: string;
  readonly zone?: string;
  readonly parent: Spec | null;
  readonly vpc?: Spec;
  readonly subnet?: Spec;
  readonly raw: Record<string, unknown>;
}

const specId = (spec: Spec): Promise<string> => resourceId('aws', spec.type, ACCOUNT, spec.nativeId);

/** Builds one Resource from a spec; ids of the parent / placement targets are awaited from the same recipe. */
const toResource = async (spec: Spec): Promise<Resource> => {
  const resolved = resolveType('aws', spec.type);
  const [id, parentId, networkId, subnetId, hash] = await Promise.all([
    specId(spec),
    spec.parent ? specId(spec.parent) : Promise.resolve(null),
    spec.vpc ? specId(spec.vpc) : Promise.resolve(undefined),
    spec.subnet ? specId(spec.subnet) : Promise.resolve(undefined),
    rawHash(spec.raw),
  ]);
  const placement = { ...(networkId ? { networkId } : {}), ...(subnetId ? { subnetId } : {}), ...(spec.zone ? { zone: spec.zone } : {}) };
  return {
    id,
    urn: buildUrn({ provider: 'aws', account: ACCOUNT, type: spec.type, local: spec.local, ...(spec.region ? { region: spec.region } : {}) }),
    nativeId: spec.nativeId,
    akas: spec.local === spec.nativeId ? [] : [spec.local],
    provider: 'aws',
    type: spec.type,
    kind: resolved.kind,
    category: resolved.category,
    service: resolved.service,
    name: spec.name,
    scope: { provider: 'aws', account: ACCOUNT, ...(spec.region ? { region: spec.region } : {}), ...(spec.zone ? { zone: spec.zone } : {}) },
    parentId,
    ...(Object.keys(placement).length > 0 ? { placement } : {}),
    state: 'running',
    tags: { Name: spec.name, env: 'perf' },
    exposure: spec.type === TYPES.alb ? 'public' : 'internal',
    raw: spec.raw,
    rawHash: hash,
    provenance: { source: 'aws-sdk', observedAt: TAKEN_AT },
  };
};

const arn = (service: string, region: string, tail: string): string => `arn:aws:${service}:${region}:${ACCOUNT}:${tail}`;

const accountSpec = (): Spec => ({
  type: TYPES.account,
  nativeId: `arn:aws:organizations::${ACCOUNT}:account/o-synthetic/${ACCOUNT}`,
  local: ACCOUNT,
  name: 'perf',
  parent: null,
  raw: { Id: ACCOUNT, Status: 'ACTIVE' },
});

const regionSpec = (account: Spec, region: string): Spec => ({
  type: TYPES.region, nativeId: region, local: region, name: region, region, parent: account, raw: { RegionName: region },
});

const vpcSpec = (regionNode: Spec, region: string, index: number): Spec => {
  const local = `vpc-${region.replace(/-/g, '')}${String(index).padStart(4, '0')}`;
  return { type: TYPES.vpc, nativeId: arn('ec2', region, `vpc/${local}`), local, name: `vpc-${index}`, region, parent: regionNode, raw: { CidrBlock: `10.${index}.0.0/16` } };
};

const subnetSpec = (vpc: Spec, region: string, index: number): Spec => {
  const zone = `${region}${ZONES[index % ZONES.length] ?? 'a'}`;
  const local = `subnet-${vpc.local.slice(4)}${String(index).padStart(2, '0')}`;
  return { type: TYPES.subnet, nativeId: arn('ec2', region, `subnet/${local}`), local, name: `${vpc.name}-subnet-${index}`, region, zone, parent: vpc, vpc, raw: { CidrBlock: `10.0.${index}.0/24` } };
};

const sgSpec = (vpc: Spec, region: string, index: number): Spec => {
  const local = `sg-${vpc.local.slice(4)}${index}`;
  return { type: TYPES.sg, nativeId: arn('ec2', region, `security-group/${local}`), local, name: `${vpc.name}-sg-${index}`, region, parent: vpc, vpc, raw: { GroupName: `${vpc.name}-sg-${index}` } };
};

const albSpec = (subnet: Spec, region: string): Spec => {
  const local = `${subnet.vpc?.name ?? 'vpc'}-alb`;
  return { type: TYPES.alb, nativeId: arn('elasticloadbalancing', region, `loadbalancer/app/${local}/0123456789abcdef`), local, name: local, region, ...(subnet.zone ? { zone: subnet.zone } : {}), parent: subnet, ...(subnet.vpc ? { vpc: subnet.vpc } : {}), subnet, raw: { Scheme: 'internet-facing', Type: 'application' } };
};

const LEAF_ARN: Readonly<Record<keyof Shape['leaves'], (local: string) => [string, string]>> = {
  instance: (local) => ['ec2', `instance/${local}`],
  function: (local) => ['lambda', `function:${local}`],
  database: (local) => ['rds', `db:${local}`],
  cache: (local) => ['elasticache', `cluster:${local}`],
};

const leafSpec = (subnet: Spec, region: string, kind: keyof Shape['leaves'], index: number): Spec => {
  const local = `${kind}-${subnet.local.slice(7)}-${String(index).padStart(3, '0')}`;
  const [service, tail] = LEAF_ARN[kind](local);
  return { type: TYPES[kind], nativeId: arn(service, region, tail), local, name: local, region, ...(subnet.zone ? { zone: subnet.zone } : {}), parent: subnet, ...(subnet.vpc ? { vpc: subnet.vpc } : {}), subnet, raw: { Kind: kind, Index: index } };
};

interface Estate {
  readonly specs: readonly Spec[];
  readonly pairs: ReadonlyArray<readonly [string, Spec, Spec]>;
}

const pick = <T,>(rand: () => number, items: readonly T[]): T => {
  const item = items[Math.floor(rand() * items.length)];
  if (item === undefined) throw new Error('pick() on an empty list');
  return item;
};

/** One VPC: subnets over two zones, leaves, an ALB in zone a, two SGs, and the edges among them. */
const buildVpc = (shape: Shape, rand: () => number, regionNode: Spec, region: string, index: number): Estate => {
  const vpc = vpcSpec(regionNode, region, index);
  const subnets = Array.from({ length: shape.subnetsPerVpc }, (_, i) => subnetSpec(vpc, region, i));
  const sgs = [sgSpec(vpc, region, 0), sgSpec(vpc, region, 1)];
  const leaves = subnets.flatMap((subnet) =>
    (Object.keys(shape.leaves) as Array<keyof Shape['leaves']>).flatMap((kind) =>
      Array.from({ length: shape.leaves[kind] }, (_, i) => leafSpec(subnet, region, kind, i)),
    ),
  );
  const firstSubnet = subnets[0];
  if (firstSubnet === undefined) throw new Error('a VPC needs at least one subnet');
  const alb = albSpec(firstSubnet, region);
  const instances = leaves.filter((l) => l.type === TYPES.instance);
  const functions = leaves.filter((l) => l.type === TYPES.function);
  const databases = leaves.filter((l) => l.type === TYPES.database);
  const routes = Array.from({ length: shape.routesPerAlb }, () => ['routes_to', alb, pick(rand, instances)] as const);
  const secured = instances.filter((_, i) => i % 3 === 0).map((inst) => ['secured_by', inst, pick(rand, sgs)] as const);
  const depends = functions.filter((_, i) => i % 2 === 0).map((fn) => ['depends_on', fn, pick(rand, databases)] as const);
  const [crossA, crossB] = [instances.find((i) => i.zone?.endsWith('a')), instances.find((i) => i.zone?.endsWith('b'))];
  const cycle = crossA && crossB ? [['peers_with', crossA, crossB] as const, ['peers_with', crossB, crossA] as const] : [];
  return { specs: [vpc, ...subnets, ...sgs, alb, ...leaves], pairs: [...routes, ['secured_by', alb, sgs[0] ?? alb], ...secured, ...depends, ...cycle] };
};

const buildEstate = (shape: Shape): Estate => {
  const rand = prng(shape.name.length * 7919);
  const account = accountSpec();
  const regions = Array.from({ length: shape.regions }, (_, i) => `eu-west-${i + 1}`);
  const perRegion = regions.map((region) => {
    const regionNode = regionSpec(account, region);
    const vpcs = Array.from({ length: shape.vpcsPerRegion }, (_, i) => buildVpc(shape, rand, regionNode, region, i));
    const vpcNodes = vpcs.map((v) => v.specs[0]).filter((s): s is Spec => s !== undefined);
    const peering = vpcNodes.slice(1).map((v, i) => ['peers_with', vpcNodes[i] ?? v, v] as const);
    return { specs: [regionNode, ...vpcs.flatMap((v) => v.specs)], pairs: [...vpcs.flatMap((v) => v.pairs), ...peering] };
  });
  return { specs: [account, ...perRegion.flatMap((r) => r.specs)], pairs: perRegion.flatMap((r) => r.pairs) };
};

/** The partitioning gate: one VPC, two zones, ALB in zone a, a partition-crossing cycle, an SG without partition. */
const buildCrossAzCycle = (): Estate => {
  const account = accountSpec();
  const region = 'eu-west-1';
  const regionNode = regionSpec(account, region);
  const vpc = vpcSpec(regionNode, region, 0);
  const [subnetA, subnetB] = [subnetSpec(vpc, region, 0), subnetSpec(vpc, region, 1)];
  const sg = sgSpec(vpc, region, 0);
  const alb = albSpec(subnetA, region);
  const [a1, a2] = [leafSpec(subnetA, region, 'instance', 1), leafSpec(subnetA, region, 'instance', 2)];
  const [b1, b2] = [leafSpec(subnetB, region, 'instance', 1), leafSpec(subnetB, region, 'instance', 2)];
  const pairs = [
    ['routes_to', alb, a1], ['routes_to', alb, a2], ['routes_to', alb, b1], ['routes_to', alb, b2],
    ['peers_with', a1, b1], ['peers_with', b1, a1],
    ['secured_by', alb, sg], ['secured_by', a1, sg], ['secured_by', a2, sg], ['secured_by', b1, sg], ['secured_by', b2, sg],
  ] as const;
  return { specs: [account, regionNode, vpc, subnetA, subnetB, sg, alb, a1, a2, b1, b2], pairs };
};

const toRelationship = async ([type, from, to]: readonly [string, Spec, Spec]): Promise<Relationship> => {
  const [fromId, toId] = await Promise.all([specId(from), specId(to)]);
  const confidence = type === 'peers_with' && from.type === TYPES.instance ? 'inferred' : 'authoritative';
  return { key: relationshipKey(type, fromId, toId), type, from: fromId, to: toId, confidence, source: 'aws-sdk' };
};

const dedupe = (relationships: readonly Relationship[]): Relationship[] =>
  [...new Map(relationships.map((r) => [r.key, r])).values()];

const toSnapshot = async (estate: Estate, regions: readonly string[]): Promise<Snapshot> => {
  const resources = await Promise.all(estate.specs.map(toResource));
  const relationships = dedupe(await Promise.all(estate.pairs.map(toRelationship)));
  const body = { resources, relationships };
  return validateSnapshot({
    schema: SNAPSHOT_SCHEMA,
    id: await contentHash(body),
    takenAt: TAKEN_AT,
    kind: 'live',
    scopes: [{ provider: 'aws', externalId: ACCOUNT, name: 'perf', platform: 'aws' }],
    coverage: regions.map((region) => ({ provider: 'aws', region, service: 'ec2', status: 'ok', rows: resources.filter((r) => r.scope.region === region).length })),
    ...body,
    stats: computeStats(resources, relationships),
  });
};

const write = (relative: string, snapshot: Snapshot, pretty = true): void => {
  const output = new URL(`../../../fixtures/${relative}`, import.meta.url);
  writeFileSync(output, `${pretty ? JSON.stringify(snapshot, null, 2) : JSON.stringify(snapshot)}\n`);
  console.log(`wrote ${fileURLToPath(output)} (${snapshot.stats.resources} resources, ${snapshot.stats.relationships} relationships)`);
};

for (const shape of SHAPES) {
  const regions = Array.from({ length: shape.regions }, (_, i) => `eu-west-${i + 1}`);
  write(`perf/${shape.name}.json`, await toSnapshot(buildEstate(shape), regions), shape.pretty ?? true);
}
write('layout/vpc-2az-cross-az-cycle.json', await toSnapshot(buildCrossAzCycle(), ['eu-west-1']));
