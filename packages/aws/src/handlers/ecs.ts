// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * ECS: clusters, services and running tasks, nested `Cluster > Service > Task`
 * as 03-ARCHITECTURE.md §6.1 requires.
 *
 * `ecs:DescribeTaskDefinition` is one of the two env-revealing calls of §7.1;
 * it runs only when the env heuristic is on, and everything it returns goes
 * through `env-heuristic.ts`, which keeps names and discards values.
 */
import type { Relationship, Resource } from '@mihari/cloudmap';

import { ENV_NAMES_FIELD } from '../normalize/allowlist.js';
import { edge } from '../normalize/edge.js';
import { buildNode } from '../normalize/node.js';
import { readNumber, readObjects, readString, readStrings } from '../read.js';
import type { Json } from '../read.js';
import { envEdges, envMapOf } from './env-heuristic.js';
import { eniArn, securityGroupArn, subnetArn } from './refs.js';
import { getOne, listItems, listStrings, nodeId, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const CLUSTER = 'AWS::ECS::Cluster';
const SERVICE = 'AWS::ECS::Service';
const TASK = 'AWS::ECS::Task';
const ENI = 'AWS::EC2::NetworkInterface';
const SECURITY_GROUP = 'AWS::EC2::SecurityGroup';
const SUBNET = 'AWS::EC2::Subnet';
const TARGET_GROUP = 'AWS::ElasticLoadBalancingV2::TargetGroup';
const DESCRIBE_BATCH = 10;

const chunk = <T>(items: readonly T[], size: number): readonly (readonly T[])[] =>
  items.length === 0 ? [] : [items.slice(0, size), ...chunk(items.slice(size), size)];

/** `arn:…:cluster/prod` → `prod`. */
const lastSegment = (arn: string): string => arn.split('/').at(-1) ?? arn;

/** Environment variable names and edges of one task definition. */
const taskDefinitionEnv = async (ctx: ScanContext, from: string, taskDefinitionArn: string) => {
  if (!ctx.envHeuristic) return { names: [] as readonly string[], pending: [] as readonly PendingEdge[], coverage: [] };
  const response = await getOne(ctx, 'ecs', 'ecs:DescribeTaskDefinition', { taskDefinition: taskDefinitionArn });
  const containers = readObjects(response.value, 'taskDefinition.containerDefinitions');
  const extracted = containers.map((container) =>
    envEdges(
      from,
      envMapOf(
        readObjects(container, 'environment').map((entry) => ({
          name: readString(entry, 'name'),
          value: readString(entry, 'value'),
        })),
      ),
    ),
  );
  return {
    names: Array.from(new Set(extracted.flatMap((item) => item.names))).sort(),
    pending: extracted.flatMap((item) => item.pending),
    coverage: response.coverage,
  };
};

const clusterPiece = async (ctx: ScanContext, item: Json): Promise<{ resource: Resource } | undefined> => {
  const arn = readString(item, 'clusterArn');
  if (arn === undefined) return undefined;
  const name = readString(item, 'clusterName') ?? lastSegment(arn);
  const tags = tagsOf(item);
  return {
    resource: await buildNode(ctx.node, {
      type: CLUSTER,
      nativeId: arn,
      name: displayName(tags, name),
      akas: [name],
      region: ctx.region,
      stateRaw: readString(item, 'status'),
      tags,
      raw: item,
    }),
  };
};

const servicePiece = async (ctx: ScanContext, item: Json) => {
  const arn = readString(item, 'serviceArn');
  const clusterArn = readString(item, 'clusterArn');
  if (arn === undefined) return undefined;
  const name = readString(item, 'serviceName') ?? lastSegment(arn);
  const tags = tagsOf(item);
  const taskDefinition = readString(item, 'taskDefinition');
  const provisional = await nodeId(ctx, SERVICE, arn);
  const env = taskDefinition === undefined
    ? { names: [] as readonly string[], pending: [] as readonly PendingEdge[], coverage: [] }
    : await taskDefinitionEnv(ctx, provisional, taskDefinition);
  const resource = await buildNode(ctx.node, {
    type: SERVICE,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name],
    region: ctx.region,
    stateRaw: readString(item, 'status'),
    tags,
    size: { cpu: readNumber(item, 'desiredCount') },
    createdAt: readString(item, 'createdAt'),
    raw: { ...item, [ENV_NAMES_FIELD]: env.names },
  });
  const relationships = await serviceEdges(ctx, item, resource.id, clusterArn);
  return { resource, relationships, pending: env.pending, coverage: env.coverage };
};

/** The cluster, network and load-balancer edges of one ECS service. */
const serviceEdges = async (
  ctx: ScanContext,
  item: Json,
  serviceId: string,
  clusterArn: string | undefined,
): Promise<readonly Relationship[]> => {
  const awsvpc = 'networkConfiguration.awsvpcConfiguration';
  return [
    ...(clusterArn === undefined ? [] : [edge('contains', await nodeId(ctx, CLUSTER, clusterArn), serviceId)]),
    ...(await Promise.all(
      readStrings(item, `${awsvpc}.securityGroups`).map(async (groupId) =>
        edge('secured_by', serviceId, await nodeId(ctx, SECURITY_GROUP, securityGroupArn(ctx, groupId))),
      ),
    )),
    ...(await Promise.all(
      readStrings(item, `${awsvpc}.subnets`).map(async (id) =>
        edge('member_of', serviceId, await nodeId(ctx, SUBNET, subnetArn(ctx, id))),
      ),
    )),
    ...(await Promise.all(
      readObjects(item, 'loadBalancers').flatMap((balancer) => {
        const targetGroup = readString(balancer, 'targetGroupArn');
        const port = readNumber(balancer, 'containerPort');
        return targetGroup === undefined
          ? []
          : [
              nodeId(ctx, TARGET_GROUP, targetGroup).then((tg) =>
                edge('routes_to', tg, serviceId, { ...(port === undefined ? {} : { attrs: { port } }) }),
              ),
            ];
      }),
    )),
  ];
};

/** `service:web` → `web`; a standalone task has no service group. */
const serviceOfGroup = (group: string | undefined): string | undefined =>
  group?.startsWith('service:') === true ? group.slice('service:'.length) : undefined;

const taskPiece = async (ctx: ScanContext, item: Json, serviceIds: ReadonlyMap<string, string>) => {
  const arn = readString(item, 'taskArn');
  if (arn === undefined) return undefined;
  const zone = readString(item, 'availabilityZone');
  const resource = await buildNode(ctx.node, {
    type: TASK,
    nativeId: arn,
    name: lastSegment(arn),
    akas: [lastSegment(arn)],
    region: ctx.region,
    ...(zone === undefined ? {} : { zone }),
    stateRaw: readString(item, 'lastStatus'),
    tags: tagsOf(item),
    raw: item,
  });
  const serviceId = serviceIds.get(serviceOfGroup(readString(item, 'group')) ?? '');
  const enis = readObjects(item, 'attachments').flatMap((attachment) =>
    readObjects(attachment, 'details').flatMap((detail) =>
      readString(detail, 'name') === 'networkInterfaceId' ? [readString(detail, 'value') ?? ''] : [],
    ),
  );
  const attached = await Promise.all(
    enis
      .filter((id) => id !== '')
      .map(async (id) => edge('attached_to', resource.id, await nodeId(ctx, ENI, eniArn(ctx, id)))),
  );
  return {
    resource,
    relationships: [...(serviceId === undefined ? [] : [edge('contains', serviceId, resource.id)]), ...attached],
  };
};

const describeInBatches = async (
  ctx: ScanContext,
  operation: string,
  cluster: string,
  member: string,
  arns: readonly string[],
  itemsPath: string,
) => {
  const batches = await Promise.all(
    chunk(arns, DESCRIBE_BATCH).map((group) =>
      listItems(ctx, 'ecs', operation, { cluster, [member]: [...group], include: ['TAGS'] }, itemsPath),
    ),
  );
  return { items: batches.flatMap((batch) => batch.value), coverage: batches.flatMap((batch) => batch.coverage) };
};

const scanCluster = async (ctx: ScanContext, clusterArn: string) => {
  const [serviceArns, taskArns] = await Promise.all([
    listStrings(ctx, 'ecs', 'ecs:ListServices', { cluster: clusterArn }, 'serviceArns'),
    listStrings(ctx, 'ecs', 'ecs:ListTasks', { cluster: clusterArn }, 'taskArns'),
  ]);
  const services = await describeInBatches(ctx, 'ecs:DescribeServices', clusterArn, 'services', serviceArns.value, 'services');
  const tasks = await describeInBatches(ctx, 'ecs:DescribeTasks', clusterArn, 'tasks', taskArns.value, 'tasks');
  const servicePieces = (await Promise.all(services.items.map((item) => servicePiece(ctx, item)))).filter(
    (piece): piece is NonNullable<typeof piece> => piece !== undefined,
  );
  const serviceIds = new Map(servicePieces.map((piece) => [piece.resource.name, piece.resource.id] as const));
  const taskPieces = (await Promise.all(tasks.items.map((item) => taskPiece(ctx, item, serviceIds)))).filter(
    (piece): piece is NonNullable<typeof piece> => piece !== undefined,
  );
  return {
    resources: [...servicePieces.map((piece) => piece.resource), ...taskPieces.map((piece) => piece.resource)],
    relationships: [...servicePieces.flatMap((piece) => piece.relationships), ...taskPieces.flatMap((piece) => piece.relationships)],
    pending: servicePieces.flatMap((piece) => piece.pending),
    coverage: [
      ...serviceArns.coverage,
      ...taskArns.coverage,
      ...services.coverage,
      ...tasks.coverage,
      ...servicePieces.flatMap((piece) => piece.coverage),
    ],
  };
};

/** ECS clusters, their services and their running tasks, once per region. */
export const ecsHandler: ServiceHandler = Object.freeze({
  service: 'ecs' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listStrings(ctx, 'ecs', 'ecs:ListClusters', {}, 'clusterArns');
    const described = await Promise.all(
      chunk(listed.value, DESCRIBE_BATCH).map((group) =>
        listItems(ctx, 'ecs', 'ecs:DescribeClusters', { clusters: [...group], include: ['TAGS'] }, 'clusters'),
      ),
    );
    const clusterItems = described.flatMap((batch) => batch.value);
    const clusters = (await Promise.all(clusterItems.map((item) => clusterPiece(ctx, item)))).filter(
      (piece): piece is NonNullable<typeof piece> => piece !== undefined,
    );
    const inner = await Promise.all(clusters.map((piece) => scanCluster(ctx, piece.resource.nativeId)));
    const resources = [...clusters.map((piece) => piece.resource), ...inner.flatMap((batch) => batch.resources)];
    return {
      resources,
      relationships: inner.flatMap((batch) => batch.relationships),
      pending: inner.flatMap((batch) => batch.pending),
      coverage: [
        ...listed.coverage,
        ...described.flatMap((batch) => batch.coverage),
        ...inner.flatMap((batch) => batch.coverage),
        okRow(ctx, 'ecs', resources.length),
      ],
    };
  },
});
