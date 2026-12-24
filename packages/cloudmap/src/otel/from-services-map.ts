// SPDX-License-Identifier: MIT

/**
 * Services map → inferred edges between resources.
 *
 * A services map is a list of `caller → callee` service calls, which a host
 * derives from `peer.service` on its client spans.
 * Once both service names resolve to resources through the batch linker, the
 * call becomes a `depends_on` relationship with confidence `inferred` and
 * source `otel`. No synthetic resource is ever created for a service: a name
 * that links to nothing produces no edge, never a placeholder node.
 */
import type { Relationship } from '../model/relationship.js';
import { relationshipKey } from '../model/relationship.js';
import { ENTITY_ATTRS } from './from-resource-attrs.js';
import type { BatchEntityLink } from './link-batch.js';
import type { AttrMap, SpanLike } from './types.js';
import { compact, nonEmpty } from './types.js';

/** One aggregated caller → callee pair (service names). */
export interface ServiceCall {
  readonly from: string;
  readonly to: string;
  readonly requests: number;
  /** `db.system` / `messaging.system` value, `grpc`, `http` or `tcp`. */
  readonly protocol?: string;
}

/** Service name → ids of the resources it links to (sorted, possibly empty). */
export type ServiceResolver = (serviceName: string) => readonly string[];

/**
 * The pre-1.26 semantic-convention attribute names most collectors still write;
 * a host's services-map query reads the same keys.
 */
const LEGACY_DB_SYSTEM = 'db.system';
const LEGACY_MESSAGING_SYSTEM = 'messaging.system';
const LEGACY_RPC_SYSTEM = 'rpc.system';
const GRPC = 'grpc';
const HTTP = 'http';
const TCP = 'tcp';

const protocolOf = (span: SpanLike, attrs: AttrMap): string =>
  nonEmpty(attrs[LEGACY_DB_SYSTEM]) ??
  nonEmpty(attrs[LEGACY_MESSAGING_SYSTEM]) ??
  (nonEmpty(attrs[LEGACY_RPC_SYSTEM]) === undefined ? undefined : GRPC) ??
  (nonEmpty(span.httpMethod) === undefined ? undefined : HTTP) ??
  TCP;

const callOf = (span: SpanLike): ServiceCall | undefined => {
  const attrs = span.attributes ?? {};
  const from = nonEmpty(span.service) ?? nonEmpty(attrs[ENTITY_ATTRS.SERVICE_NAME]);
  const to = nonEmpty(attrs[ENTITY_ATTRS.PEER_SERVICE]);
  if (from === undefined || to === undefined || from === to) return undefined;
  return { from, to, requests: 1, protocol: protocolOf(span, attrs) };
};

/**
 * Aggregates the `peer.service` calls of spans into one entry per pair, in
 * first-seen order. Self-calls and spans without a peer are skipped.
 */
export const serviceCallsFromSpans = (spans: readonly SpanLike[]): ServiceCall[] => {
  const calls = new Map<string, ServiceCall>();
  for (const span of spans) {
    const call = callOf(span);
    if (call === undefined) continue;
    const key = `${call.from}|${call.to}`;
    const seen = calls.get(key);
    calls.set(key, seen === undefined ? call : { ...seen, requests: seen.requests + 1 });
  }
  return [...calls.values()].map((call) => Object.freeze(call));
};

/** Resolver over a linked batch: the links of every `service` entity, by `service.name`. */
export const serviceResolverFrom = (batch: readonly BatchEntityLink[]): ServiceResolver => {
  const byName = new Map<string, readonly string[]>();
  for (const row of batch) {
    const name = row.entity.type === 'service' ? row.entity.identifying[ENTITY_ATTRS.SERVICE_NAME] : undefined;
    if (name === undefined) continue;
    const ids = new Set([...(byName.get(name) ?? []), ...row.links.map((link) => link.resourceId)]);
    byName.set(name, Object.freeze([...ids].sort()));
  }
  return (serviceName) => byName.get(serviceName) ?? [];
};

const edge = (from: string, to: string, protocol: string | undefined): Relationship =>
  compact<Relationship>({
    key: relationshipKey('depends_on', from, to),
    type: 'depends_on',
    from,
    to,
    confidence: 'inferred',
    source: 'otel',
    attrs: protocol === undefined ? undefined : { protocol },
  });

/**
 * `depends_on` edges between every resource of the caller and every resource
 * of the callee, one per resource pair, never a self edge; a call whose ends
 * do not both resolve yields nothing.
 */
export const inferServiceEdges = (calls: readonly ServiceCall[], resolve: ServiceResolver): Relationship[] => {
  const edges = new Map<string, Relationship>();
  for (const call of calls) {
    for (const from of resolve(call.from)) {
      for (const to of resolve(call.to)) {
        if (from === to) continue;
        const rel = edge(from, to, call.protocol);
        if (!edges.has(rel.key)) edges.set(rel.key, Object.freeze(rel));
      }
    }
  }
  return [...edges.values()];
};
