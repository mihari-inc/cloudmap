// SPDX-License-Identifier: MIT

/**
 * The scan, end to end, against recorded fixtures — never a live account.
 */
import { awsInventoryActions, awsPolicyStatement } from '@mihari/cloudmap/policy';
import { safeValidateSnapshot, verifySnapshotId } from '@mihari/cloudmap';
import type { Resource, Snapshot } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { ESTATE_ARNS, ESTATE_FIXTURE, SECRET_ENV_VALUE } from './__fixtures__/estate.js';
import { WHOLE_ESTATE_FIXTURE } from './__fixtures__/longtail.js';
import { operationAction, operationNames } from './api/operations.js';
import { scanAws } from './discover.js';
import { awsFailure, createRecordedApi } from './testing.js';
import type { RecordedResponses } from './testing.js';

const OPTIONS = {
  regions: ['eu-west-1'],
  observedAt: '2026-09-09T00:00:00.000Z',
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
} as const;

const scan = (responses: RecordedResponses = ESTATE_FIXTURE, extra: Record<string, unknown> = {}) =>
  scanAws(createRecordedApi(responses), { ...OPTIONS, ...extra });

const byNative = (snapshot: Snapshot, nativeId: string): Resource | undefined =>
  snapshot.resources.find((resource) => resource.nativeId === nativeId);

const kindsOf = (snapshot: Snapshot): ReadonlySet<string> => new Set(snapshot.resources.map((resource) => resource.kind));

describe('scanAws', () => {
  it('returns a snapshot the engine schema accepts, with a content-derived id', async () => {
    const { snapshot, status } = await scan();
    expect(safeValidateSnapshot(snapshot).ok).toBe(true);
    expect(await verifySnapshotId(snapshot)).toBe(true);
    expect(snapshot.schema).toBe('cloudmap.snapshot/v1');
    expect(snapshot.kind).toBe('live');
    expect(snapshot.scopes).toEqual([{ provider: 'aws', externalId: '123456789012', platform: 'aws' }]);
    expect(status).toBe('partial');
  });

  it('is deterministic: two scans of the same estate hash identically', async () => {
    const [first, second] = await Promise.all([scan(), scan()]);
    expect(first.snapshot.id).toBe(second.snapshot.id);
    expect(first.snapshot.resources.map((r) => r.id)).toEqual(second.snapshot.resources.map((r) => r.id));
  });

  it('normalises every one of the seventeen services into the right kind', async () => {
    const { snapshot } = await scan();
    expect(kindsOf(snapshot)).toEqual(
      new Set([
        'account',
        'region',
        'network',
        'subnet',
        'security_group',
        'route_table',
        'internet_gateway',
        'nat_gateway',
        'vpn_gateway',
        'peering',
        'instance',
        'network_interface',
        'volume',
        'ip_address',
        'load_balancer',
        'target_group',
        'instance_group',
        'container_cluster',
        'k8s_workload',
        'k8s_pod',
        'node_pool',
        'database',
        'function',
        'cache',
        'queue',
        'topic',
        'bucket',
        'cdn',
        'dns_zone',
        'dns_record',
        'api',
        'unknown',
      ]),
    );
  });

  it('uses the ARN as nativeId everywhere', async () => {
    const { snapshot } = await scan();
    const nonArn = snapshot.resources
      .filter((resource) => !resource.nativeId.startsWith('arn:'))
      .map((resource) => resource.type);
    expect(nonArn).toEqual(['cm::Region', 'cm::Region']);
  });

  it('derives the cross-service relationships of §7.1', async () => {
    const { snapshot } = await scan();
    const id = (nativeId: string): string | undefined => byNative(snapshot, nativeId)?.id;
    const has = (type: string, from?: string, to?: string): boolean =>
      snapshot.relationships.some((edge) => edge.type === type && edge.from === from && edge.to === to);
    const alb = id(ESTATE_ARNS.loadBalancer);
    const tg = id(ESTATE_ARNS.targetGroup);
    const instance = id('arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc123');
    const lambda = id(ESTATE_ARNS.lambda);
    expect(has('routes_to', alb, tg)).toBe(true);
    expect(has('routes_to', tg, instance)).toBe(true);
    expect(has('routes_to', id('arn:aws:apigateway:eu-west-1::/apis/http1'), lambda)).toBe(true);
    expect(has('routes_to', id('arn:aws:apigateway:eu-west-1::/restapis/abc123'), lambda)).toBe(true);
    expect(has('routes_to', id(ESTATE_ARNS.distribution), id(ESTATE_ARNS.bucket))).toBe(true);
    expect(has('routes_to', id(ESTATE_ARNS.distribution), alb)).toBe(true);
    expect(has('member_of', instance, id('arn:aws:autoscaling:eu-west-1:123456789012:autoScalingGroup:1a2b:autoScalingGroupName/web-asg'))).toBe(true);
    expect(
      snapshot.relationships.some(
        (edge) => edge.type === 'member_of' && edge.to === id('arn:aws:eks:eu-west-1:123456789012:nodegroup/prod-eks/workers/1a2b'),
      ),
    ).toBe(true);
    expect(has('depends_on', lambda, id(ESTATE_ARNS.table))).toBe(true);
    expect(has('depends_on', lambda, id(ESTATE_ARNS.queue))).toBe(true);
  });

  it('resolves a Route 53 alias onto the CloudFront distribution it names', async () => {
    const { snapshot } = await scan();
    const record = snapshot.resources.find((resource) => resource.kind === 'dns_record' && resource.name === 'cdn.example.com');
    const distribution = byNative(snapshot, ESTATE_ARNS.distribution);
    expect(
      snapshot.relationships.some((edge) => edge.type === 'routes_to' && edge.from === record?.id && edge.to === distribution?.id),
    ).toBe(true);
  });

  it('nests the estate under account > region > vpc > subnet', async () => {
    const { snapshot } = await scan();
    const byId = new Map(snapshot.resources.map((resource) => [resource.id, resource]));
    const chainOf = (resource: Resource | undefined): readonly string[] => {
      const parent = resource?.parentId === undefined || resource.parentId === null ? undefined : byId.get(resource.parentId);
      return resource === undefined ? [] : [resource.kind, ...chainOf(parent)];
    };
    expect(chainOf(byNative(snapshot, 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc123'))).toEqual([
      'instance',
      'subnet',
      'network',
      'region',
      'account',
    ]);
    expect(snapshot.resources.filter((resource) => resource.parentId === null).map((r) => r.kind)).toEqual(['account']);
  });

  it('nests an ECS task under its service and its cluster', async () => {
    const { snapshot } = await scan();
    const byId = new Map(snapshot.resources.map((resource) => [resource.id, resource]));
    const task = snapshot.resources.find((resource) => resource.kind === 'k8s_pod');
    const service = task?.parentId === undefined || task.parentId === null ? undefined : byId.get(task.parentId);
    expect(service?.kind).toBe('k8s_workload');
    expect(service?.parentId === undefined || service.parentId === null ? undefined : byId.get(service.parentId)?.kind).toBe(
      'container_cluster',
    );
  });

  it('never stores an environment variable value, only its name', async () => {
    const { snapshot } = await scan();
    expect(JSON.stringify(snapshot)).not.toContain(SECRET_ENV_VALUE);
    const lambda = byNative(snapshot, ESTATE_ARNS.lambda);
    expect((lambda?.raw as { envNames?: string[] }).envNames).toEqual(['DB_PASSWORD', 'QUEUE_URL', 'TABLE_ARN']);
  });

  it('skips both env-revealing calls when the heuristic is off', async () => {
    const api = createRecordedApi(ESTATE_FIXTURE);
    await scanAws(api, { ...OPTIONS, envHeuristic: false });
    expect(api.operations()).not.toContain('lambda:GetFunctionConfiguration');
    expect(api.operations()).not.toContain('ecs:DescribeTaskDefinition');
  });

  it('emits an unknown node for a tagged ARN no handler covers', async () => {
    const { snapshot } = await scan();
    const efs = byNative(snapshot, ESTATE_ARNS.fileSystem);
    expect(efs).toMatchObject({ kind: 'unknown', name: 'shared-state', tags: { env: 'prod' } });
    expect(snapshot.coverage).toContainEqual(
      expect.objectContaining({ provider: 'aws', service: 'elasticfilesystem', status: 'unsupported', rows: 1 }),
    );
  });

  it('reports an AccessDenied on one service as a coverage warning and keeps the rest', async () => {
    const { snapshot, status } = await scan({ ...ESTATE_FIXTURE, 'rds:DescribeDBInstances': awsFailure('AccessDenied') });
    expect(byNative(snapshot, ESTATE_ARNS.database)).toBeUndefined();
    expect(byNative(snapshot, ESTATE_ARNS.lambda)).toBeDefined();
    expect(byNative(snapshot, ESTATE_ARNS.bucket)).toBeDefined();
    expect(snapshot.coverage).toContainEqual(
      expect.objectContaining({ provider: 'aws', region: 'eu-west-1', service: 'rds', status: 'denied' }),
    );
    expect(status).toBe('partial');
  });

  it('carries the akas that let a Kubernetes node and a telemetry host resolve to the instance', async () => {
    const { snapshot } = await scan();
    const instance = byNative(snapshot, 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc123');
    expect(instance?.akas).toEqual(
      expect.arrayContaining(['i-0abc123', 'aws:///eu-west-1a/i-0abc123', '10.0.1.5', '52.10.0.5']),
    );
  });

  it('marks a resource in a subnet whose route table reaches the internet gateway as public', async () => {
    const { snapshot } = await scan();
    expect(byNative(snapshot, 'arn:aws:ec2:eu-west-1:123456789012:subnet/subnet-public')?.exposure).toBe('public');
    expect(byNative(snapshot, 'arn:aws:ec2:eu-west-1:123456789012:subnet/subnet-private')?.exposure).toBe('unknown');
    expect(byNative(snapshot, ESTATE_ARNS.database)?.exposure).toBe('internal');
  });

  it('stops before the listings when the tagging index exceeds maxResources', async () => {
    const api = createRecordedApi(ESTATE_FIXTURE);
    const { snapshot, status } = await scanAws(api, { ...OPTIONS, maxResources: 1 });
    expect(status).toBe('partial');
    expect(snapshot.coverage).toContainEqual(
      expect.objectContaining({ service: 'tag', status: 'truncated', rows: 2 }),
    );
    expect(api.operations()).not.toContain('ec2:DescribeInstances');
    expect(snapshot.resources.every((resource) => resource.kind === 'account' || resource.kind === 'region')).toBe(true);
  });

  it('bounds the region loop and reports where to resume', async () => {
    const { resumeAfter } = await scanAws(createRecordedApi(ESTATE_FIXTURE), {
      observedAt: OPTIONS.observedAt,
      paginate: OPTIONS.paginate,
      maxRegions: 1,
    });
    expect(resumeAfter).toBe('eu-west-1');
  });

  it('resumes after a region a previous run finished', async () => {
    const api = createRecordedApi(ESTATE_FIXTURE);
    await scanAws(api, { observedAt: OPTIONS.observedAt, paginate: OPTIONS.paginate, resumeAfter: 'eu-west-1' });
    expect(api.calls.filter((call) => call.region === 'eu-west-1')).toEqual([]);
    expect(api.calls.some((call) => call.region === 'us-east-1')).toBe(true);
  });

  it('reports a requested region the account cannot see instead of scanning it', async () => {
    const { snapshot } = await scanAws(createRecordedApi(ESTATE_FIXTURE), {
      ...OPTIONS,
      regions: ['eu-west-1', 'me-south-1'],
    });
    expect(snapshot.coverage).toContainEqual(
      expect.objectContaining({ region: 'me-south-1', status: 'unsupported' }),
    );
  });

  it('never stores a contains edge twice: containment is parentId only', async () => {
    const { snapshot } = await scan();
    expect(snapshot.relationships.some((edge) => edge.type === 'contains')).toBe(false);
    expect(snapshot.relationships.every((edge) => edge.key === `${edge.type}|${edge.from}|${edge.to}`)).toBe(true);
  });

  it('leaves no dangling edge', async () => {
    const { snapshot } = await scan();
    const ids = new Set(snapshot.resources.map((resource) => resource.id));
    expect(snapshot.relationships.filter((edge) => !ids.has(edge.from) || !ids.has(edge.to))).toEqual([]);
  });
});

describe('the scan and the shipped policy', () => {
  it('issues only operations the catalogue enumerates', async () => {
    const api = createRecordedApi(ESTATE_FIXTURE);
    await scanAws(api, OPTIONS);
    const catalogue = new Set(operationNames());
    expect(api.operations().filter((name) => !catalogue.has(name))).toEqual([]);
  });

  it('issues only actions the shipped policy grants', async () => {
    const api = createRecordedApi(ESTATE_FIXTURE);
    await scanAws(api, OPTIONS);
    const granted = new Set([
      ...awsInventoryActions(),
      ...[awsPolicyStatement('CloudmapApiGatewayRead')?.Action ?? []].flat(),
      ...[awsPolicyStatement('CloudmapOptInRegionsOptional')?.Action ?? []].flat(),
    ]);
    const used = api.operations().map((name) => operationAction(name));
    expect(used.filter((action) => action === undefined || !granted.has(action))).toEqual([]);
  });

  // The estate alone no longer reaches the per-resource follow-ups of the
  // FR-DIS-15 services (a mount target, a domain, a Web ACL), so the whole-estate
  // fixture is what this assertion needs; `__fixtures__/longtail.ts` explains why
  // the two fixtures are separate.
  it('exercises every operation of the catalogue, so the table is not aspirational', async () => {
    const api = createRecordedApi(WHOLE_ESTATE_FIXTURE);
    await scanAws(api, OPTIONS);
    const issued = new Set(api.operations());
    expect(operationNames().filter((name) => !issued.has(name))).toEqual([]);
  });
});
