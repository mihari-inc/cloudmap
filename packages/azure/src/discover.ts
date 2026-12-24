// SPDX-License-Identifier: MIT

/**
 * One discovery pass: two queries, one snapshot.
 *
 * `ResourceContainers` is read before `Resources` because a resource group row
 * carries the name, tags and location that a resource row only references, and
 * because the containment tree wants its containers present before the things
 * inside them.
 *
 * The subscription list is an **input**, never something this module discovers
 * for itself. ARG requires an explicit list on every query, and making the
 * caller state it means the blast radius of a discovery pass is decided by
 * whoever deployed the job — not by whatever the credential happens to be able
 * to see this week.
 */
import { CloudmapError } from '@mihari/cloudmap';
import type { Coverage, Snapshot } from '@mihari/cloudmap';

import { E_ARG_QUERY, queryAll } from './arg-client.js';
import type { QueryOptions } from './arg-client.js';
import { CONTAINERS_QUERY, RESOURCES_QUERY } from './kql.js';
import { buildSnapshot } from './snapshot.js';
import type { ArgRow, ArgTransport } from './types.js';

/** Options of {@link discover}. */
export interface DiscoverOptions extends QueryOptions {
  /** Instant stamped on every row; now by default. */
  readonly observedAt?: string;
  /** Coverage rows the caller already knows failed. */
  readonly coverage?: readonly Coverage[];
}

/** Rows a discovery pass read, before they become a snapshot. */
export interface DiscoveredRows {
  readonly containers: readonly ArgRow[];
  readonly resources: readonly ArgRow[];
}

/**
 * Reads the management hierarchy and every resource inside it.
 *
 * @param transport - the ARG port; recorded in tests, HTTP in production.
 * @param subscriptions - subscriptions to read; batched at 300 per query.
 * @param options - paging and timing options.
 * @returns the container rows and the resource rows.
 * @throws CloudmapError `E_ARG_QUERY` with no subscription, or when ARG refuses.
 * @throws CloudmapError `E_ARG_TRUNCATED` when the quota cut a result short.
 */
export const discoverRows = async (
  transport: ArgTransport,
  subscriptions: readonly string[],
  options: DiscoverOptions = {},
): Promise<DiscoveredRows> => {
  if (subscriptions.length === 0) {
    throw new CloudmapError(E_ARG_QUERY, `${E_ARG_QUERY}: discovery needs at least one subscription to read`);
  }
  const containers = await queryAll(transport, CONTAINERS_QUERY, subscriptions, options);
  const resources = await queryAll(transport, RESOURCES_QUERY, subscriptions, options);
  return { containers, resources };
};

/**
 * A full discovery pass.
 *
 * @param transport - the ARG port.
 * @param subscriptions - subscriptions to read.
 * @param options - paging and timing options.
 * @returns a `cloudmap.snapshot/v1` snapshot of the estate.
 */
export const discover = async (
  transport: ArgTransport,
  subscriptions: readonly string[],
  options: DiscoverOptions = {},
): Promise<Snapshot> => {
  const rows = await discoverRows(transport, subscriptions, options);
  return await buildSnapshot([...rows.containers, ...rows.resources], {
    ...(options.observedAt === undefined ? {} : { observedAt: options.observedAt }),
    ...(options.coverage === undefined ? {} : { coverage: options.coverage }),
  });
};
