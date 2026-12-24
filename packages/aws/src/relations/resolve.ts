// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * Alias resolution, the last pass of a scan.
 *
 * Several of the Workload Discovery rules of 05-TECH-DOC.md §7.1 name their
 * target by something that is not an ARN — a load-balancer target that is an
 * IP, a CloudFront origin that is a DNS name, a Route 53 alias, an ARN found in
 * an environment variable. Handlers emit those as {@link PendingEdge}s and this
 * pass turns them into edges against the engine index built from `akas`.
 *
 * A pending edge whose target is not in the scan is dropped: a node outside the
 * snapshot is not a node, and a dangling edge would render as a stub.
 */
import { buildResourceIndex } from '@mihari/cloudmap';
import type { Relationship, Resource } from '@mihari/cloudmap';

import { edge } from '../normalize/edge.js';
import type { PendingEdge } from '../handlers/runtime.js';

const hostOf = (value: string): string => {
  const withoutScheme = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const host = withoutScheme.split('/')[0] ?? withoutScheme;
  return host.split(':')[0] ?? host;
};

/** Lookup keys tried for one alias, in order: verbatim, then the host of a URL or endpoint. */
const candidatesOf = (aka: string): readonly string[] => {
  const host = hostOf(aka);
  const trimmed = host.endsWith('.') ? host.slice(0, -1) : host;
  return Array.from(new Set([aka, host, trimmed]));
};

/**
 * Resolves pending edges against the resources of the scan.
 *
 * @param resources - every resource of the scan.
 * @param pending - the edges awaiting resolution.
 * @returns the edges whose target was found; unresolved ones are dropped.
 */
export const resolvePending = (resources: readonly Resource[], pending: readonly PendingEdge[]): readonly Relationship[] => {
  const index = buildResourceIndex(resources);
  const lookup = (aka: string): string | undefined => {
    for (const candidate of candidatesOf(aka)) {
      const byNative = index.byNativeId.get(candidate)?.[0];
      if (byNative !== undefined) return byNative;
      const byAka = index.byAka.get(candidate)?.[0];
      if (byAka !== undefined) return byAka;
    }
    return undefined;
  };
  return pending.flatMap((item) => {
    const target = lookup(item.toAka);
    if (target === undefined || target === item.from) return [];
    const [from, to] = item.reverse === true ? [target, item.from] : [item.from, target];
    return [
      edge(item.type, from, to, {
        ...(item.confidence === undefined ? {} : { confidence: item.confidence }),
        ...(item.attrs === undefined ? {} : { attrs: item.attrs }),
      }),
    ];
  });
};

/** Drops edges whose endpoints are not both in the scan, so no connector dangles. */
export const pruneDangling = (resources: readonly Resource[], relationships: readonly Relationship[]): readonly Relationship[] => {
  const ids = new Set(resources.map((resource) => resource.id));
  return relationships.filter((item) => ids.has(item.from) && ids.has(item.to));
};
