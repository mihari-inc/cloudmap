// SPDX-License-Identifier: MIT

/**
 * OTel resource attributes → telemetry entities.
 *
 * One attribute map (the `resource` of a log, the attributes of a span, a
 * scraped metric's labels) usually describes several entities at once: the
 * service that emitted it, the pod it ran in, the node under the pod, the
 * cluster, the cloud account. Each builder below reads the semantic-convention
 * attributes of one entity type and emits an `Entity` whose `identifying`
 * attributes are the most specific identifier available (uid before name) and
 * whose `descriptive` attributes carry what `linkEntity()` can still use as a
 * fallback or a filter, and nothing that would make a more specific rule fire
 * for the wrong resource (a service entity never carries a pod uid).
 *
 * Attribute names come from `@opentelemetry/semantic-conventions`; the ones
 * that only exist in the `incubating` subpath are pinned by {@link ENTITY_ATTRS}
 * and asserted by a unit test so an upstream rename fails the build.
 */
import {
  ATTR_CONTAINER_ID,
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_K8S_CLUSTER_NAME,
  ATTR_K8S_CLUSTER_UID,
  ATTR_K8S_CONTAINER_NAME,
  ATTR_K8S_CRONJOB_NAME,
  ATTR_K8S_CRONJOB_UID,
  ATTR_K8S_DAEMONSET_NAME,
  ATTR_K8S_DAEMONSET_UID,
  ATTR_K8S_DEPLOYMENT_NAME,
  ATTR_K8S_DEPLOYMENT_UID,
  ATTR_K8S_JOB_NAME,
  ATTR_K8S_JOB_UID,
  ATTR_K8S_NAMESPACE_NAME,
  ATTR_K8S_NODE_NAME,
  ATTR_K8S_NODE_UID,
  ATTR_K8S_POD_NAME,
  ATTR_K8S_POD_UID,
  ATTR_K8S_REPLICASET_NAME,
  ATTR_K8S_REPLICASET_UID,
  ATTR_K8S_STATEFULSET_NAME,
  ATTR_K8S_STATEFULSET_UID,
  ATTR_SERVICE_INSTANCE_ID,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_NAMESPACE,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import {
  ATTR_CLOUD_ACCOUNT_ID,
  ATTR_CLOUD_AVAILABILITY_ZONE,
  ATTR_CLOUD_PLATFORM,
  ATTR_CLOUD_PROVIDER,
  ATTR_CLOUD_REGION,
  ATTR_CLOUD_RESOURCE_ID,
  ATTR_CONTAINER_NAME,
  ATTR_FAAS_NAME,
  ATTR_HOST_ID,
  ATTR_HOST_NAME,
  ATTR_PEER_SERVICE,
} from '@opentelemetry/semantic-conventions/incubating';

import type { Entity, EntityType } from '../model/entity.js';
import type { AttrMap, LogRecordLike, SpanLike } from './types.js';
import { mergeAttrs } from './types.js';

/** The attribute names the builders read (incubating ones pinned here on purpose). */
export const ENTITY_ATTRS = Object.freeze({
  SERVICE_NAME: ATTR_SERVICE_NAME,
  SERVICE_NAMESPACE: ATTR_SERVICE_NAMESPACE,
  SERVICE_INSTANCE_ID: ATTR_SERVICE_INSTANCE_ID,
  SERVICE_VERSION: ATTR_SERVICE_VERSION,
  DEPLOYMENT_ENVIRONMENT_NAME: ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  HOST_ID: ATTR_HOST_ID,
  HOST_NAME: ATTR_HOST_NAME,
  CONTAINER_ID: ATTR_CONTAINER_ID,
  CONTAINER_NAME: ATTR_CONTAINER_NAME,
  K8S_CLUSTER_UID: ATTR_K8S_CLUSTER_UID,
  K8S_CLUSTER_NAME: ATTR_K8S_CLUSTER_NAME,
  K8S_NAMESPACE_NAME: ATTR_K8S_NAMESPACE_NAME,
  K8S_NODE_UID: ATTR_K8S_NODE_UID,
  K8S_NODE_NAME: ATTR_K8S_NODE_NAME,
  K8S_POD_UID: ATTR_K8S_POD_UID,
  K8S_POD_NAME: ATTR_K8S_POD_NAME,
  CLOUD_PROVIDER: ATTR_CLOUD_PROVIDER,
  CLOUD_ACCOUNT_ID: ATTR_CLOUD_ACCOUNT_ID,
  CLOUD_REGION: ATTR_CLOUD_REGION,
  CLOUD_AVAILABILITY_ZONE: ATTR_CLOUD_AVAILABILITY_ZONE,
  CLOUD_PLATFORM: ATTR_CLOUD_PLATFORM,
  CLOUD_RESOURCE_ID: ATTR_CLOUD_RESOURCE_ID,
  FAAS_NAME: ATTR_FAAS_NAME,
  PEER_SERVICE: ATTR_PEER_SERVICE,
});

const CLOUD_PLACEMENT: readonly string[] = Object.freeze([ATTR_CLOUD_PLATFORM, ATTR_CLOUD_ACCOUNT_ID, ATTR_CLOUD_REGION]);
const K8S_WORKLOAD_ATTRS: readonly string[] = Object.freeze([
  ATTR_K8S_DEPLOYMENT_NAME,
  ATTR_K8S_STATEFULSET_NAME,
  ATTR_K8S_DAEMONSET_NAME,
  ATTR_K8S_REPLICASET_NAME,
  ATTR_K8S_JOB_NAME,
  ATTR_K8S_CRONJOB_NAME,
  ATTR_K8S_DEPLOYMENT_UID,
  ATTR_K8S_STATEFULSET_UID,
  ATTR_K8S_DAEMONSET_UID,
  ATTR_K8S_REPLICASET_UID,
  ATTR_K8S_JOB_UID,
  ATTR_K8S_CRONJOB_UID,
]);
const SERVICE_DESCRIPTIVE: readonly string[] = Object.freeze([ATTR_SERVICE_VERSION, ATTR_DEPLOYMENT_ENVIRONMENT_NAME]);
/** A function's placement travels on the service entity so the `faas.name` rule links it to its function. */
const FAAS_DESCRIPTIVE: readonly string[] = Object.freeze([ATTR_FAAS_NAME, ...CLOUD_PLACEMENT]);

/** One entity builder: identifying alternatives (first complete one wins) and descriptive keys. */
interface EntitySpec {
  readonly type: EntityType;
  readonly identifying: readonly (readonly string[])[];
  readonly descriptive: readonly string[];
}

const spec = (type: EntityType, identifying: readonly (readonly string[])[], descriptive: readonly string[]): EntitySpec =>
  Object.freeze({ type, identifying, descriptive });

/** Builders in emission order: containers before their contents, the service last. */
const SPECS: readonly EntitySpec[] = Object.freeze([
  spec('cloud.account', [[ATTR_CLOUD_ACCOUNT_ID, ATTR_CLOUD_PROVIDER], [ATTR_CLOUD_ACCOUNT_ID]], [ATTR_CLOUD_PLATFORM, ATTR_CLOUD_REGION]),
  spec('k8s.cluster', [[ATTR_K8S_CLUSTER_UID], [ATTR_K8S_CLUSTER_NAME]], [ATTR_K8S_CLUSTER_NAME, ...CLOUD_PLACEMENT]),
  spec('k8s.namespace', [[ATTR_K8S_NAMESPACE_NAME]], [ATTR_K8S_CLUSTER_UID]),
  spec('k8s.node', [[ATTR_K8S_NODE_UID], [ATTR_K8S_NODE_NAME]], [ATTR_K8S_NODE_NAME, ATTR_K8S_CLUSTER_UID]),
  spec('host', [[ATTR_HOST_ID], [ATTR_HOST_NAME]], [ATTR_HOST_NAME, ATTR_CLOUD_RESOURCE_ID, ...CLOUD_PLACEMENT, ATTR_CLOUD_AVAILABILITY_ZONE]),
  spec('k8s.pod', [[ATTR_K8S_POD_UID], [ATTR_K8S_POD_NAME, ATTR_K8S_NAMESPACE_NAME]], [ATTR_K8S_POD_NAME, ATTR_K8S_NAMESPACE_NAME, ATTR_K8S_CLUSTER_UID, ...K8S_WORKLOAD_ATTRS]),
  spec('container', [[ATTR_CONTAINER_ID]], [ATTR_CONTAINER_NAME, ATTR_K8S_CONTAINER_NAME, ATTR_K8S_POD_UID]),
  spec('service', [[ATTR_SERVICE_NAME, ATTR_SERVICE_NAMESPACE], [ATTR_SERVICE_NAME]], [...SERVICE_DESCRIPTIVE, ...FAAS_DESCRIPTIVE]),
  spec('service.instance', [[ATTR_SERVICE_NAME, ATTR_SERVICE_INSTANCE_ID]], SERVICE_DESCRIPTIVE),
]);

const present = (attrs: AttrMap, key: string): boolean => attrs[key] !== undefined && attrs[key] !== '';

const pick = (attrs: AttrMap, keys: readonly string[], exclude: ReadonlySet<string>): Record<string, string> =>
  Object.fromEntries(keys.filter((key) => present(attrs, key) && !exclude.has(key)).map((key) => [key, attrs[key] ?? '']));

const identifyingOf = (attrs: AttrMap, alternatives: readonly (readonly string[])[]): Record<string, string> | undefined => {
  const keys = alternatives.find((alternative) => alternative.every((key) => present(attrs, key)));
  return keys === undefined ? undefined : pick(attrs, keys, new Set());
};

/** The function placement only matters when there is a function name to look up. */
const descriptiveKeys = (row: EntitySpec, attrs: AttrMap): readonly string[] =>
  row.type === 'service' && !present(attrs, ATTR_FAAS_NAME) ? SERVICE_DESCRIPTIVE : row.descriptive;

const buildEntity = (row: EntitySpec, attrs: AttrMap): Entity | undefined => {
  const identifying = identifyingOf(attrs, row.identifying);
  if (identifying === undefined) return undefined;
  const descriptive = pick(attrs, descriptiveKeys(row, attrs), new Set(Object.keys(identifying)));
  return Object.keys(descriptive).length === 0 ? { type: row.type, identifying } : { type: row.type, identifying, descriptive };
};

/**
 * Builds every entity an OTel attribute map describes, in a fixed order
 * (`cloud.account`, `k8s.cluster`, `k8s.namespace`, `k8s.node`, `host`,
 * `k8s.pod`, `container`, `service`, `service.instance`). Empty strings are
 * treated as absent; a map with no known identifier yields an empty array.
 */
export const entitiesFromAttrs = (attrs: AttrMap): Entity[] =>
  SPECS.flatMap((row) => {
    const entity = buildEntity(row, attrs);
    return entity === undefined ? [] : [entity];
  });

/**
 * Entities of a log record: the `resource` map wins over `attributes`, and the
 * out-of-band `service` / `host` names only fill `service.name` / `host.name`
 * when the maps carry neither.
 */
export const entitiesFromLogRecord = (record: LogRecordLike): Entity[] =>
  entitiesFromAttrs(
    mergeAttrs({ [ATTR_SERVICE_NAME]: record.service ?? '', [ATTR_HOST_NAME]: record.host ?? '' }, record.attributes, record.resource),
  );

/** Entities of a span (attributes only; the out-of-band `service` name fills `service.name`). */
export const entitiesFromSpan = (span: SpanLike): Entity[] =>
  entitiesFromAttrs(mergeAttrs({ [ATTR_SERVICE_NAME]: span.service ?? '' }, span.attributes));

export { mergeAttrs };
