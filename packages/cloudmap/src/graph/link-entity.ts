// SPDX-License-Identifier: MIT

/**
 * Telemetry entity → resource linking. Rules run in confidence order and the
 * first rule producing matches wins: host-supplied explicit links (`declared`),
 * then the authoritative identity rules (from the most to the least specific
 * identifier), then the inferred `host.name` and `service.name` rules.
 *
 * Attribute names come from `@opentelemetry/semantic-conventions`; the ones
 * that only exist in the `incubating` subpath are pinned by {@link SEMCONV_ATTRS}
 * and asserted by a unit test so an upstream rename fails the build.
 */
import {
  ATTR_CONTAINER_ID,
  ATTR_K8S_CLUSTER_UID,
  ATTR_K8S_CRONJOB_UID,
  ATTR_K8S_DAEMONSET_UID,
  ATTR_K8S_DEPLOYMENT_UID,
  ATTR_K8S_JOB_UID,
  ATTR_K8S_NAMESPACE_NAME,
  ATTR_K8S_NODE_NAME,
  ATTR_K8S_NODE_UID,
  ATTR_K8S_POD_UID,
  ATTR_K8S_REPLICASET_UID,
  ATTR_K8S_STATEFULSET_UID,
  ATTR_SERVICE_NAME,
} from '@opentelemetry/semantic-conventions';
import {
  ATTR_CLOUD_ACCOUNT_ID,
  ATTR_CLOUD_PLATFORM,
  ATTR_CLOUD_REGION,
  ATTR_CLOUD_RESOURCE_ID,
  ATTR_FAAS_NAME,
  ATTR_HOST_ID,
  ATTR_HOST_NAME,
  CLOUD_PLATFORM_VALUE_AWS_LAMBDA,
  CLOUD_PLATFORM_VALUE_AZURE_FUNCTIONS,
  CLOUD_PLATFORM_VALUE_GCP_CLOUD_FUNCTIONS,
  CLOUD_PLATFORM_VALUE_GCP_CLOUD_RUN,
} from '@opentelemetry/semantic-conventions/incubating';

import type { Entity, EntityLink, ExplicitLink } from '../model/entity.js';
import type { Confidence } from '../model/relationship.js';
import type { ProviderId, Resource } from '../model/resource.js';
import type { ResourceIndex } from './resource-index.js';
import { resourcesFor, tagKey } from './resource-index.js';

/** The attribute names the rules read (incubating ones pinned here on purpose). */
export const SEMCONV_ATTRS = Object.freeze({
  CLOUD_RESOURCE_ID: ATTR_CLOUD_RESOURCE_ID,
  CLOUD_PLATFORM: ATTR_CLOUD_PLATFORM,
  CLOUD_ACCOUNT_ID: ATTR_CLOUD_ACCOUNT_ID,
  CLOUD_REGION: ATTR_CLOUD_REGION,
  HOST_ID: ATTR_HOST_ID,
  HOST_NAME: ATTR_HOST_NAME,
  FAAS_NAME: ATTR_FAAS_NAME,
  CONTAINER_ID: ATTR_CONTAINER_ID,
  K8S_POD_UID: ATTR_K8S_POD_UID,
  K8S_NODE_UID: ATTR_K8S_NODE_UID,
  K8S_CLUSTER_UID: ATTR_K8S_CLUSTER_UID,
  K8S_NAMESPACE_NAME: ATTR_K8S_NAMESPACE_NAME,
  SERVICE_NAME: ATTR_SERVICE_NAME,
});

const K8S_WORKLOAD_UIDS: readonly string[] = Object.freeze([
  ATTR_K8S_DEPLOYMENT_UID,
  ATTR_K8S_STATEFULSET_UID,
  ATTR_K8S_DAEMONSET_UID,
  ATTR_K8S_REPLICASET_UID,
  ATTR_K8S_JOB_UID,
  ATTR_K8S_CRONJOB_UID,
]);

const FAAS_PLATFORM_PROVIDER: Readonly<Record<string, ProviderId>> = Object.freeze({
  [CLOUD_PLATFORM_VALUE_AWS_LAMBDA]: 'aws',
  [CLOUD_PLATFORM_VALUE_GCP_CLOUD_FUNCTIONS]: 'gcp',
  [CLOUD_PLATFORM_VALUE_GCP_CLOUD_RUN]: 'gcp',
  [CLOUD_PLATFORM_VALUE_AZURE_FUNCTIONS]: 'azure',
});

const K8S_NAME_LABEL = 'app.kubernetes.io/name';
const ECS_SERVICE_TYPE = 'AWS::ECS::Service';
const SERVICE_TAGS: readonly string[] = Object.freeze(['service', 'app']);

type Attrs = Readonly<Record<string, string>>;
type Rule = (attrs: Attrs, index: ResourceIndex) => readonly Resource[];
interface RuleRow {
  readonly id: string;
  readonly confidence: Confidence | ((attrs: Attrs) => Confidence);
  readonly match: Rule;
}

const byKind = (kind: string) => (r: Resource): boolean => r.kind === kind;
const inCluster = (attrs: Attrs) => (r: Resource): boolean =>
  r.provider !== 'kubernetes' || attrs[ATTR_K8S_CLUSTER_UID] === undefined || r.scope.account === attrs[ATTR_K8S_CLUSTER_UID];

const lookup = (index: ResourceIndex, map: ReadonlyMap<string, readonly string[]>, key: string | undefined): readonly Resource[] =>
  key === undefined ? [] : resourcesFor(index, map.get(key));

const cloudResourceId: Rule = (attrs, index) => lookup(index, index.byNativeId, attrs[ATTR_CLOUD_RESOURCE_ID]);

const hostId: Rule = (attrs, index) => [
  ...lookup(index, index.byNativeId, attrs[ATTR_HOST_ID]),
  ...lookup(index, index.byAka, attrs[ATTR_HOST_ID]),
];

/** A host is one machine: a name that two resources of one kind answer to names neither of them. */
const onePerKind = (matches: readonly Resource[]): readonly Resource[] =>
  matches.filter((r) => matches.filter((other) => other.kind === r.kind).length === 1);

const hostsNamed = (index: ResourceIndex, name: string | undefined): readonly Resource[] =>
  lookup(index, index.byHostName, name?.toLowerCase());

/** A host names itself, so its name counts only where its provider or Kubernetes knows a host under it. */
const hostName: Rule = (attrs, index) => onePerKind(hostsNamed(index, attrs[ATTR_HOST_NAME]));

const k8sNodeName: Rule = (attrs, index) =>
  onePerKind(lookup(index, index.byName, attrs[ATTR_K8S_NODE_NAME]).filter(byKind('k8s_node')).filter(inCluster(attrs)));

const containerId: Rule = (attrs, index) =>
  lookup(index, index.byAka, attrs[ATTR_CONTAINER_ID]).filter((r) => r.kind === 'container' || r.kind === 'k8s_pod');

const k8sUid = (attribute: string, kind: string): Rule => (attrs, index) =>
  lookup(index, index.byNativeId, attrs[attribute]).filter((r) => r.provider === 'kubernetes' && r.kind === kind);

const k8sWorkloadUid: Rule = (attrs, index) =>
  K8S_WORKLOAD_UIDS.flatMap((attribute) => k8sUid(attribute, 'k8s_workload')(attrs, index));

const k8sNamespaceName: Rule = (attrs, index) =>
  lookup(index, index.byName, attrs[ATTR_K8S_NAMESPACE_NAME]).filter(byKind('k8s_namespace')).filter(inCluster(attrs));

const faasName: Rule = (attrs, index) => {
  const platform = attrs[ATTR_CLOUD_PLATFORM];
  const provider = platform === undefined ? undefined : FAAS_PLATFORM_PROVIDER[platform];
  const account = attrs[ATTR_CLOUD_ACCOUNT_ID];
  const region = attrs[ATTR_CLOUD_REGION];
  return lookup(index, index.byName, attrs[ATTR_FAAS_NAME])
    .filter(byKind('function'))
    .filter((r) => provider === undefined || r.provider === provider)
    .filter((r) => account === undefined || r.scope.account === account)
    .filter((r) => region === undefined || r.scope.region === region);
};

const faasConfidence = (attrs: Attrs): Confidence =>
  attrs[ATTR_CLOUD_PLATFORM] !== undefined && FAAS_PLATFORM_PROVIDER[attrs[ATTR_CLOUD_PLATFORM]] !== undefined ? 'authoritative' : 'inferred';

const serviceName: Rule = (attrs, index) => {
  const name = attrs[ATTR_SERVICE_NAME];
  if (name === undefined) return [];
  return [
    ...lookup(index, index.byTag, tagKey(K8S_NAME_LABEL, name)).filter(byKind('k8s_workload')),
    ...lookup(index, index.byName, name).filter((r) => r.type === ECS_SERVICE_TYPE),
    ...SERVICE_TAGS.flatMap((tag) => lookup(index, index.byTag, tagKey(tag, name))),
  ].filter(inCluster(attrs));
};

const RULES: readonly RuleRow[] = Object.freeze([
  { id: 'cloud.resource_id', confidence: 'authoritative', match: cloudResourceId },
  { id: 'host.id', confidence: 'authoritative', match: hostId },
  { id: 'container.id', confidence: 'authoritative', match: containerId },
  { id: 'k8s.pod.uid', confidence: 'authoritative', match: k8sUid(ATTR_K8S_POD_UID, 'k8s_pod') },
  { id: 'k8s.node.uid', confidence: 'authoritative', match: k8sUid(ATTR_K8S_NODE_UID, 'k8s_node') },
  { id: 'k8s.node.name', confidence: 'authoritative', match: k8sNodeName },
  { id: 'k8s.workload.uid', confidence: 'authoritative', match: k8sWorkloadUid },
  { id: 'k8s.namespace.name', confidence: 'authoritative', match: k8sNamespaceName },
  { id: 'k8s.cluster.uid', confidence: 'authoritative', match: k8sUid(ATTR_K8S_CLUSTER_UID, 'container_cluster') },
  { id: 'faas.name', confidence: faasConfidence, match: faasName },
  { id: 'host.name', confidence: 'inferred', match: hostName },
  { id: 'service.name', confidence: 'inferred', match: serviceName },
] as const);

/** Rule ids in evaluation order; `explicit` always runs first. */
export const LINK_RULE_IDS: readonly string[] = Object.freeze(['explicit', ...RULES.map((r) => r.id)]);

const toLinks = (ids: Iterable<string>, confidence: Confidence, rule: string): EntityLink[] =>
  [...new Set(ids)].sort().map((resourceId) => Object.freeze({ resourceId, confidence, rule }));

const explicitMatches = (entity: Entity, explicit: readonly ExplicitLink[]): EntityLink[] =>
  toLinks(
    explicit
      .filter((link) => link.entityType === entity.type)
      .filter((link) => Object.entries(link.identifying).every(([k, v]) => entity.identifying[k] === v))
      .map((link) => link.resourceId),
    'declared',
    'explicit',
  );

const runRule = (row: RuleRow, attrs: Attrs, index: ResourceIndex): EntityLink[] => {
  const matches = row.match(attrs, index);
  if (matches.length === 0) return [];
  const confidence = typeof row.confidence === 'function' ? row.confidence(attrs) : row.confidence;
  return toLinks(matches.map((r) => r.id), confidence, row.id);
};

/**
 * Links a telemetry entity to resources. Explicit links (matching entity type
 * and every identifying attribute of the link) win with confidence `declared`;
 * otherwise the first rule of {@link LINK_RULE_IDS} with a match decides.
 * Identifying attributes take precedence over descriptive ones. Results are
 * sorted by resource id; an empty array means "unlinked".
 */
export const linkEntity = (entity: Entity, index: ResourceIndex, explicit: readonly ExplicitLink[] = []): EntityLink[] => {
  const declared = explicitMatches(entity, explicit);
  if (declared.length > 0) return declared;
  const attrs: Attrs = { ...entity.descriptive, ...entity.identifying };
  for (const row of RULES) {
    const links = runRule(row, attrs, index);
    if (links.length > 0) return links;
  }
  return [];
};
