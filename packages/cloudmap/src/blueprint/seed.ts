// SPDX-License-Identifier: MIT

/**
 * `seedBlueprint()` — the ONE-WAY door from an observation (or from nothing) into an
 * authored document.
 *
 * ELK RUNS ONCE, HERE, AND NEVER AGAIN. A blueprint's geometry is TOTAL: every resource
 * has a box, stored in the document (validate.ts enforces both directions). So there is
 * nothing left for a layout pass to compute — no unplaced node to position, no cached
 * layout to invalidate, no re-layout to make the author's boxes drift. A host that wants
 * an auto-arrange button runs `layout()` itself and seeds a NEW document from the result;
 * that is a deliberate, user-initiated act, never something an edit triggers. Everything
 * the caller has already laid out arrives here as `positions` (the `PositionMap` a
 * layout run returns) and is stored verbatim; whatever the pass did not place gets a
 * deterministic grid box, so the document is complete the moment it exists.
 *
 * THE DOOR ONLY OPENS ONE WAY (ADR-15). `snapshot`, `tfstate`, `tf-plan` and `hcl` are
 * things you can START from. There is no function anywhere in this subpath that turns a
 * blueprint back into a `Snapshot`, and `boundary.test.ts` fails the build if one
 * appears. `seededFrom` is a note to the reader — free text and a timestamp — not a link:
 * nothing re-reads the source, nothing re-syncs, and a blueprint whose source has since
 * changed is not stale. A design does not drift; an observation does.
 *
 * THE ENGINE SHIPS NO HCL PARSER, on purpose (`./iac` reads state and plan JSON only).
 * The IaC seeds therefore take rows the caller already produced — `importTerraform()`
 * from `@mihari/cloudmap/iac`, or the host's own reader for HCL — and this module records
 * WHICH kind of document they came from. That keeps the blueprint bundle free of the
 * importers, and keeps `seededFrom` honest about provenance without pretending to own it.
 */
import { CloudmapError } from '../errors.js';
import type { LayoutPosition } from '../layout/types.js';
import type { Relationship } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import type { Projection } from '../model/view.js';
import { stampBlueprintId } from './identity.js';
import { BLUEPRINT_SCHEMA, slugify } from './schema.js';
import type { Annotation, Assumption, Blueprint, Box, Geometry, SeedKind } from './schema.js';
import { E_BLUEPRINT_INVALID, validateBlueprint } from './validate.js';

/** The rows a seed carries: whatever produced them, they are already `Resource`s. */
export interface SeedGraph {
  readonly resources: readonly Resource[];
  readonly relationships?: readonly Relationship[];
}

/** Everything {@link seedBlueprint} lets a caller decide. */
export interface SeedOptions {
  readonly from: SeedKind;
  readonly name: string;
  /** Derived from `name` when absent. */
  readonly slug?: string;
  /** The rows the source produced. REQUIRED for every `from` but `blank`, and enforced: see {@link assertSeedProvenance}. */
  readonly source?: SeedGraph;
  /** The `PositionMap` of a single layout run; anything missing falls back to the grid. */
  readonly positions?: Readonly<Record<string, LayoutPosition>>;
  /** Free text recording what the rows came from (snapshot hash, tfstate serial+lineage, file name). */
  readonly ref?: string;
  /** ISO-8601 seed time; `now` when absent. */
  readonly at?: string;
  readonly annotations?: readonly Annotation[];
  readonly assumptions?: readonly Assumption[];
  readonly theme?: 'dark' | 'light';
  readonly projection?: Projection;
}

/** Default box of a resource the layout pass did not place. */
export const SEED_BOX_SIZE = Object.freeze({ w: 160, h: 80 });

/** Gap between two grid boxes. */
export const SEED_BOX_GAP = 40;

/** One ELK position → one stored box. */
export const boxFromPosition = (position: LayoutPosition): Box => ({ x: position.x, y: position.y, w: position.width, h: position.height });

const gridBox = (index: number, columns: number): Box => ({
  x: (index % columns) * (SEED_BOX_SIZE.w + SEED_BOX_GAP),
  y: Math.floor(index / columns) * (SEED_BOX_SIZE.h + SEED_BOX_GAP),
  w: SEED_BOX_SIZE.w,
  h: SEED_BOX_SIZE.h,
});

/**
 * Total geometry over `resources`: the layout run's boxes where it produced one, and a
 * deterministic grid (sorted by id, square-ish) for the rest — so two identical seeds
 * hash identically and a re-seed is reproducible.
 */
export const seedGeometry = (resources: readonly Resource[], positions: Readonly<Record<string, LayoutPosition>> = {}): Geometry => {
  const placed = resources.flatMap((r) => {
    const position = positions[r.id];
    return position === undefined ? [] : [[r.id, boxFromPosition(position)] as const];
  });
  const unplaced = resources.filter((r) => positions[r.id] === undefined).map((r) => r.id).sort();
  const columns = Math.max(1, Math.ceil(Math.sqrt(unplaced.length)));
  return { ...Object.fromEntries(placed), ...Object.fromEntries(unplaced.map((id, index) => [id, gridBox(index, columns)])) };
};

/**
 * A non-blank `from` is a CLAIM about where the rows came from, so it is refused unless
 * rows were actually handed over. Without this, `seedBlueprint({ from: 'snapshot', name })`
 * returned a valid, stamped, empty document whose `seededFrom.from` said `snapshot` — a
 * provenance the document did not have. `seededFrom` is never re-read (ADR-15), so nothing
 * downstream can ever catch the lie; the only place to catch it is the door.
 *
 * AN ABSENT SOURCE IS NOT AN EMPTY ONE, and the test is deliberately `=== undefined`
 * rather than `resources.length === 0`. An estate can legitimately hold nothing — a fresh
 * account, a plan that destroys everything, a scope that matched no resource — and a
 * blueprint seeded from a genuinely empty snapshot is HONEST: someone looked, and there
 * was nothing there. Rejecting that would refuse a true statement in order to catch a
 * false one. `{ resources: [] }` is the caller saying "I looked"; omitting `source`
 * entirely is the caller saying nothing at all.
 */
export const assertSeedProvenance = (from: SeedKind, source: SeedGraph | undefined): void => {
  if (from === 'blank' || source !== undefined) return;
  throw new CloudmapError(
    E_BLUEPRINT_INVALID,
    `Invalid seed: options.source is required when options.from is '${from}', because that value claims the rows came from a ${from} — expected a SeedGraph, ` +
      `and an estate that is genuinely empty is { resources: [] }, not an omitted source. Only from: 'blank' may omit it.`,
  );
};

/**
 * Builds a valid, stamped `cloudmap.blueprint/v1` document. Throws
 * `E_BLUEPRINT_INVALID` when the seed cannot make one — when a non-blank `from` arrives
 * with no `source` to back the provenance it claims, and notably past the 2000-resource
 * cap, which is refused rather than silently truncated.
 */
export const seedBlueprint = async (options: SeedOptions): Promise<Blueprint> => {
  assertSeedProvenance(options.from, options.source);
  const resources = [...(options.source?.resources ?? [])];
  const ids = new Set(resources.map((r) => r.id));
  /** An edge to a row the seed did not carry would be drawn to nowhere, so it is dropped here. */
  const relationships = [...(options.source?.relationships ?? [])].filter((r) => ids.has(r.from) && ids.has(r.to));
  const content = {
    schema: BLUEPRINT_SCHEMA,
    name: options.name,
    slug: options.slug ?? slugify(options.name),
    version: 1,
    seededFrom: { from: options.from, ...(options.ref === undefined ? {} : { ref: options.ref }), at: options.at ?? new Date().toISOString() },
    resources,
    relationships,
    geometry: seedGeometry(resources, options.positions),
    annotations: [...(options.annotations ?? [])],
    ...(options.assumptions === undefined ? {} : { assumptions: [...options.assumptions] }),
    ...(options.theme === undefined ? {} : { theme: options.theme }),
    ...(options.projection === undefined ? {} : { projection: options.projection }),
  };
  return validateBlueprint(await stampBlueprintId(content));
};
