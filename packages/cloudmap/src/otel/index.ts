// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/otel` — backend-agnostic telemetry builders.
 *
 * Three pure steps a host composes over its own metrics / logs / traces store:
 *
 * 1. **entities** — {@link entitiesFromAttrs} (and the record adapters
 *    {@link entitiesFromLogRecord} / {@link entitiesFromSpan}) read OpenTelemetry
 *    resource attributes and emit the `Entity` values `linkEntity()` understands;
 * 2. **links** — {@link linkEntities} resolves a whole window of distinct entities
 *    against a `ResourceIndex` once, keyed for the host's cache;
 * 3. **presence** — {@link summariseSignalPresence} aggregates which signal was
 *    seen on which resource id for the coverage overlay.
 *
 * Two more builders make synthetic topology when there is no discovery agent:
 * {@link buildKsmTree} turns the kube-state-metrics last-values of one cluster
 * ({@link splitKsmClusters} tells several apart) into a
 * `cluster > node | namespace > workload > pod > container` tree, and
 * {@link inferServiceEdges} turns a services map into `depends_on` edges.
 * Everything here is `inferred` and sourced `otel`; nothing reads a cloud SDK,
 * a database or the clock.
 *
 * @example
 * ```ts
 * import { buildResourceIndex } from '@mihari/cloudmap';
 * import { entitiesFromLogRecord, linkEntities, summariseSignalPresence } from '@mihari/cloudmap/otel';
 *
 * const batch = linkEntities(records.flatMap(entitiesFromLogRecord), buildResourceIndex(resources));
 * const presence = summariseSignalPresence(batch.map(({ links }) => ({ signal: 'logs', links })));
 * ```
 */
export type { AttrMap, KsmSample, LogRecordLike, MetricSampleLike, SignalKind, SpanLike } from './types.js';
export { SIGNAL_KINDS } from './types.js';
export { ENTITY_ATTRS, entitiesFromAttrs, entitiesFromLogRecord, entitiesFromSpan, mergeAttrs } from './from-resource-attrs.js';
export type { BatchEntityLink } from './link-batch.js';
export { entityKey, linkEntities } from './link-batch.js';
export type { SignalObservation, SignalPresence, SignalPresenceSummary, SignalStat } from './summarise.js';
export { signalCoverage, summariseSignalPresence } from './summarise.js';
export type { ServiceCall, ServiceResolver } from './from-services-map.js';
export { inferServiceEdges, serviceCallsFromSpans, serviceResolverFrom } from './from-services-map.js';
export type { KsmClusterIdentity, KsmDegradation, KsmTree, KsmTreeOptions } from './from-ksm.js';
export { KSM_METRIC_FAMILIES, buildKsmTree, ksmSampleFromMetric, parseNodeProviderId } from './from-ksm.js';
export type { KsmClusterNode, KsmClusterSamples } from './ksm-clusters.js';
export { UNNAMED_CLUSTER, splitKsmClusters } from './ksm-clusters.js';
export type { KsmContainerFacts, KsmNamespaceFacts, KsmNodeFacts, KsmObjects, KsmOwner, KsmPodFacts, KsmWorkloadFacts, KsmWorkloadKind } from './ksm-samples.js';
export { groupKsmSamples, tagsOfLabels } from './ksm-samples.js';
export type { NodeProviderCloud, NodeProviderRef } from './provider-id.js';
export { regionOfZone } from './provider-id.js';
