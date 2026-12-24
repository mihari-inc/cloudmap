// SPDX-License-Identifier: MIT

/**
 * Stage 1 and 2 of the pipeline: the view filter, then Group By.
 *
 * The containment tree gives every resource exactly one parent. Group By may key
 * on something else — a scope field, a tag, or a *membership* relation — and then
 * virtual containers are inserted above the tree: a resource is drawn inside the
 * innermost group it resolves, and keeps its tree parent only while that parent
 * lands in the same group. A membership key can resolve to several groups, and
 * the resource is then drawn once per membership, every drawing carrying
 * `instanceOf` so a viewer treats them as one selection.
 *
 * Nothing here is ever mutated: the input resources are read, and new plan nodes
 * are returned.
 */
import { compileFilter } from '../filter/eval.js';
import { buildContainment } from '../graph/containment.js';
import { defaultIconProvider } from '../icons/provider.js';
import type { IconProvider } from '../icons/provider.js';
import { KNOWN_KINDS } from '../model/kinds.js';
import { CONTAINMENT_REL_TYPES, SYMMETRIC_REL_TYPES } from '../model/relationship.js';
import type { Relationship } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import type { View } from '../model/view.js';
import type { NodeOrigin } from '../render/scene.js';
import { buildMemberships, buildScopeOwners, groupKindOf, isMembershipKey, resolveGroupValues } from './group-keys.js';
import type { GroupContext, GroupValue } from './group-keys.js';
import type { LayoutInput, LayoutPlan, PlanEdge, PlanNode } from './types.js';

const KIND_ORDER: ReadonlyMap<string, number> = new Map(KNOWN_KINDS.map((k, i) => [k, i]));

/** Sort rank of a kind: documented kinds keep their taxonomy order, others sort last. */
export const kindRank = (kind: string): number => KIND_ORDER.get(kind) ?? KNOWN_KINDS.length;

/** Stable model order — the tie-break ELK is told to respect. */
export const compareNodes = (a: PlanNode, b: PlanNode): number =>
  kindRank(a.kind) - kindRank(b.kind) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id);

/** Id of the virtual container for `key`=`value`, nested under `parentGroupId`. */
export const groupNodeId = (key: string, value: string, parentGroupId?: string): string =>
  `${parentGroupId ?? '#group'}/${key}=${value}`;

/**
 * The icon ref of a subject, through the chain the caller supplies.
 *
 * THIS IS WHERE A SCENE'S REFS ARE DECIDED, and it is why `layout()` is async: a
 * provider whose type table is loaded on demand (`../registry/lazy.ts`) must have it
 * loaded BEFORE this runs, or an Azure VM would be frozen into the scene as a category
 * glyph and `renderSvg` — which only reads refs — could never recover it.
 */
const iconFor = (icons: IconProvider, subject: { provider?: string; type?: string; kind?: string; category?: string }): string =>
  icons.resolve(subject).ref;

/** The one `Source` value that means "a human asserted this row", not "an agent saw it". */
const MANUAL_SOURCE = 'manual';

/**
 * Where a box came from, derived from the row itself and from nothing else:
 *
 *   origin === 'drawn'  iff  resource.provenance.source === 'manual'
 *
 * ONE rule with TWO enforcement points, both reading the same frozen member of the
 * signed `SOURCES` enum (`../model/resource.ts`). `../protocol/ingest-guard.ts`
 * refuses that value on the wire (`MANUAL_SOURCE_NOT_INGESTABLE`) because it
 * describes authored data; this function marks the very same value on the canvas so
 * `../render/svg.ts` can draw the dashed boundary and the "hand-added" pill. A
 * signed snapshot therefore cannot contain a drawing, and a drawing cannot be
 * mistaken for an observation - the two halves of ADR-15.
 *
 * `undefined` rather than `'observed'` on purpose: the scene contract says absence
 * IS the observed case, which is every document a discovery pipeline produces, and
 * it keeps those documents byte-identical to what they rendered before.
 */
const originOf = (resource: Resource): NodeOrigin | undefined => (resource.provenance.source === MANUAL_SOURCE ? 'drawn' : undefined);

const keepWithAncestors = (resources: readonly Resource[], parentOf: ReadonlyMap<string, string | null>, matches: (r: Resource) => boolean): ReadonlySet<string> => {
  const kept = new Set<string>();
  for (const resource of resources) {
    if (!matches(resource)) continue;
    let cursor: string | null = resource.id;
    while (cursor !== null && !kept.has(cursor)) {
      kept.add(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
  }
  return kept;
};

const nearestKept = (id: string | null, parentOf: ReadonlyMap<string, string | null>, kept: ReadonlySet<string>): string | null => {
  let cursor = id;
  while (cursor !== null && !kept.has(cursor)) cursor = parentOf.get(cursor) ?? null;
  return cursor;
};

interface GroupPlacement {
  /** Innermost container of one drawing, `null` when the key chain resolved nothing. */
  readonly groupId: string | null;
  /**
   * Where the resource itself is drawn. The same as {@link GroupPlacement.groupId}
   * except when the resource *is* the group - a region node under `groupBy region`
   * - and then it is drawn one level out instead of inside itself.
   */
  readonly drawnIn: string | null;
  /** Suffix appended to the resource id when it is drawn several times. */
  readonly membership: string | null;
}

/** What one key adds to one chain: an existing node when the estate holds it, else a virtual container. */
const placeIn = (
  chain: GroupPlacement,
  key: string,
  value: GroupValue,
  resource: Resource,
  register: (node: PlanNode) => void,
  isDrawn: (id: string) => boolean,
  icons: IconProvider,
): GroupPlacement => {
  const membership = isMembershipKey(key) ? value.id : chain.membership;
  // The estate usually already holds the entity the key names: the `region` node
  // for `region`, the VPC for `vpc`. Wrapping it in a virtual container of the
  // same name drew two frames 16 units apart carrying the identical title, one
  // inside the other, and pushed the account out into a `global` group as a
  // childless tile. The real node is the container.
  if (isDrawn(value.id)) {
    return { groupId: value.id, drawnIn: value.id === resource.id ? chain.drawnIn : value.id, membership };
  }
  const id = groupNodeId(key, value.id, chain.groupId ?? undefined);
  // NO `origin` HERE, INCLUDING WHEN EVERY CHILD IS DRAWN. A virtual container is a
  // frame this pipeline minted from a group key; nobody observed it and nobody drew
  // it. Marking it `'drawn'` would put the dashed "hand-added" boundary around a
  // region or an account the operator never asserted, which is the exact confusion
  // `originOf` exists to prevent - and the children inside already carry their own
  // chrome, so nothing is lost by leaving the frame neutral. The other branch above
  // reuses a real resource as the container, and that node keeps whatever origin its
  // own provenance gives it.
  register({
    id,
    kind: groupKindOf(key),
    label: value.label,
    parentId: chain.groupId,
    icon: iconFor(icons, { kind: groupKindOf(key) }),
    badges: [],
    virtual: true,
  });
  return { groupId: id, drawnIn: id, membership };
};

/** All group chains one resource belongs to (one entry = one drawing). */
const placementsOf = (
  ctx: GroupContext,
  keys: readonly string[],
  resource: Resource,
  register: (node: PlanNode) => void,
  isDrawn: (id: string) => boolean,
  icons: IconProvider,
): readonly GroupPlacement[] => {
  const start: GroupPlacement[] = [{ groupId: null, drawnIn: null, membership: null }];
  return keys.reduce<GroupPlacement[]>((chains, key) => {
    const values = resolveGroupValues(ctx, key, resource);
    if (values.length === 0) return chains;
    return chains.flatMap((chain) => values.map((value: GroupValue) => placeIn(chain, key, value, resource, register, isDrawn, icons)));
  }, start);
};

const planNodeOf = (resource: Resource, parentId: string | null, membership: string | null, icons: IconProvider): PlanNode => {
  const zone = resource.placement?.zone ?? resource.scope.zone;
  const origin = originOf(resource);
  return {
    id: membership === null ? resource.id : `${resource.id}@${membership}`,
    kind: resource.kind,
    label: resource.name,
    parentId,
    icon: iconFor(icons, { provider: resource.provider, type: resource.type, kind: resource.kind, category: resource.category }),
    badges: [],
    virtual: false,
    ...(zone === undefined ? {} : { zone }),
    ...(membership === null ? {} : { instanceOf: resource.id }),
    // Every drawing of a multi-membership resource inherits it: the same assertion
    // seen from two groups is still one assertion.
    ...(origin === undefined ? {} : { origin }),
  };
};

const parentForDrawing = (
  resource: Resource,
  placement: GroupPlacement,
  parentOf: ReadonlyMap<string, string | null>,
  kept: ReadonlySet<string>,
  groupOf: ReadonlyMap<string, string | null>,
): string | null => {
  const treeParent = nearestKept(parentOf.get(resource.id) ?? null, parentOf, kept);
  if (placement.drawnIn === null) return treeParent;
  const keepsTree = treeParent !== null && (treeParent === placement.drawnIn || groupOf.get(treeParent) === placement.groupId);
  return keepsTree ? treeParent : placement.drawnIn;
};

/** `true` when `ancestorId` is `id`'s parent, or its parent's parent, and so on. */
const isAncestor = (parentOf: ReadonlyMap<string, string | null>, ancestorId: string, id: string): boolean => {
  const seen = new Set<string>();
  let cursor = parentOf.get(id) ?? null;
  while (cursor !== null && !seen.has(cursor)) {
    if (cursor === ancestorId) return true;
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return false;
};

/**
 * `true` when this relationship would only restate the containment already drawn:
 * a `member_of` / `runs_on` between a node and the box it sits in.
 *
 * ELK has no geometry to give such an edge - `member_of` from a pod to its own
 * ReplicaSet came out as a 21 px arrow in blank space, 117 px from the node it
 * started at - and the nesting says it better anyway. Other types between nested
 * endpoints (a `routes_to` from a VPC into one of its instances) do say something
 * new and are kept.
 */
const restatesNesting = (parentOf: ReadonlyMap<string, string | null>, type: string, a: string, b: string): boolean =>
  CONTAINMENT_REL_TYPES.has(type) && (isAncestor(parentOf, a, b) || isAncestor(parentOf, b, a));

/** One drawn connector per unordered pair of a symmetric type; the lower key wins. */
const symmetricKey = (relationship: Relationship): string | undefined =>
  SYMMETRIC_REL_TYPES.has(relationship.type) ? `${relationship.type}|${[relationship.from, relationship.to].sort().join('|')}` : undefined;

/** Keeps the first direction of every symmetric pair, in `key` order, and everything else. */
const withoutReverseDuplicates = (relationships: readonly Relationship[]): readonly Relationship[] => {
  const seen = new Set<string>();
  return [...relationships]
    .sort((a, b) => a.key.localeCompare(b.key))
    .filter((relationship) => {
      const key = symmetricKey(relationship);
      if (key === undefined) return true;
      const first = !seen.has(key);
      seen.add(key);
      return first;
    });
};

/** The edge endpoints of one resource: its single node, or one node per membership. */
const endpointsOf = (drawings: ReadonlyMap<string, readonly PlanNode[]>, id: string): readonly PlanNode[] => drawings.get(id) ?? [];

const chooseEndpoints = (from: readonly PlanNode[], to: readonly PlanNode[]): readonly [PlanNode, PlanNode] | undefined => {
  const [firstFrom] = from;
  const [firstTo] = to;
  if (firstFrom === undefined || firstTo === undefined) return undefined;
  const sameParent = from.flatMap((a) => to.filter((b) => a.parentId === b.parentId).map((b) => [a, b] as const));
  return sameParent[0] ?? [firstFrom, firstTo];
};

/** Options of {@link buildPlan}. */
export interface BuildPlanOptions {
  /**
   * The icon chain the plan's refs come from.
   *
   * Defaults to the eager chain, which knows the bundled providers only. `layout()`
   * passes one built over the tables of the providers the estate actually contains —
   * that is what keeps an Azure VM on `cb:virtual-machine` now that the Azure table is
   * loaded on demand.
   */
  readonly icons?: IconProvider;
}

/**
 * Applies the view filter and Group By and returns the plan the summariser and
 * the ELK graph builder consume. Containers whose children survive the filter are
 * kept so nothing is ever orphaned.
 */
export const buildPlan = (input: LayoutInput, options: BuildPlanOptions = {}): LayoutPlan => {
  const icons = options.icons ?? defaultIconProvider;
  const { resources, view } = input;
  const relationships = input.relationships ?? [];
  const parentOf = buildContainment(resources, relationships);
  const predicate = view === undefined || view.filter.trim() === '' ? () => true : compileFilter(view.filter);
  const excluded = new Set(view?.excludedKinds ?? []);
  const kept = keepWithAncestors(resources, parentOf, (r) => predicate(r) && !excluded.has(r.kind));
  const visible = resources.filter((r) => kept.has(r.id));

  const ctx: GroupContext = {
    byId: new Map(resources.map((r) => [r.id, r])),
    parentOf,
    memberships: buildMemberships(relationships),
    scopeOwners: buildScopeOwners(resources),
  };
  const keys = view?.groupBy ?? [];
  const groups = new Map<string, PlanNode>();
  const register = (node: PlanNode): void => {
    if (!groups.has(node.id)) groups.set(node.id, node);
  };
  const isDrawn = (id: string): boolean => kept.has(id);
  const placements = new Map(
    visible.map((r) => [r.id, keys.length === 0 ? [{ groupId: null, drawnIn: null, membership: null }] : placementsOf(ctx, keys, r, register, isDrawn, icons)]),
  );
  const groupOf = new Map([...placements].map(([id, chains]) => [id, chains[0]?.groupId ?? null]));

  const drawings = new Map<string, readonly PlanNode[]>(
    visible.map((resource) => {
      const chains = placements.get(resource.id) ?? [];
      const multi = chains.length > 1;
      return [
        resource.id,
        chains.map((placement) =>
          planNodeOf(resource, parentForDrawing(resource, placement, parentOf, kept, groupOf), multi ? placement.membership : null, icons),
        ),
      ];
    }),
  );

  const nodes = [...groups.values(), ...visible.flatMap((r) => endpointsOf(drawings, r.id))];
  const drawnParentOf = new Map(nodes.map((n) => [n.id, n.parentId]));
  const edges = withoutReverseDuplicates(relationships.filter((r) => r.type !== 'contains'))
    .flatMap<PlanEdge>((relationship) => {
      const pair = chooseEndpoints(endpointsOf(drawings, relationship.from), endpointsOf(drawings, relationship.to));
      if (pair === undefined || pair[0].id === pair[1].id) return [];
      if (restatesNesting(drawnParentOf, relationship.type, pair[0].id, pair[1].id)) return [];
      return [{ id: relationship.key, from: pair[0].id, to: pair[1].id, kind: relationship.type, confidence: relationship.confidence }];
    });

  return { nodes, edges, hiddenNodes: resources.length - visible.length, summaryNodes: 0 };
};
