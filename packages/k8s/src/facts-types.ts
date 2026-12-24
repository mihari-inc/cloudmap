// SPDX-License-Identifier: MIT

/** Shapes shared by the per-kind fact functions. */
import type { Exposure, Resource, State } from '@mihari/cloudmap';

/** Network facts of a resource, as the core model defines them. */
export type NetworkFacts = NonNullable<Resource['network']>;

/** Size facts of a resource, as the core model defines them. */
export type SizeFacts = NonNullable<Resource['size']>;

/** What a kind contributes beyond its identity: lifecycle, exposure, addresses, capacity, aliases. */
export interface KindFacts {
  readonly state: State;
  /** The provider's own word for the state (`Running`, `Bound`, `Ready`), when it has one. */
  readonly stateRaw?: string;
  readonly exposure: Exposure;
  readonly network?: NetworkFacts;
  readonly size?: SizeFacts;
  /** Cross-system aliases, most specific first. */
  readonly akas: readonly string[];
  /** Availability zone; an attribute, never a parent (03-ARCHITECTURE.md §2.2). */
  readonly zone?: string;
}

/** The zone of every node, by node name: a pod inherits the zone of the node it runs on. */
export interface ZoneLookup {
  readonly zoneByNode: ReadonlyMap<string, string>;
}

/** A resource with no lifecycle, no exposure and no addresses (config objects, unknown kinds). */
export const staticFacts = (state: State = 'available'): KindFacts => ({ state, exposure: 'none', akas: [] });
