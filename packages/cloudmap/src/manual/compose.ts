// SPDX-License-Identifier: MIT

/**
 * Composition: reads the observed graph and the op log together and returns a VIEW.
 *
 * The result is deliberately NOT a `Snapshot` and is not typed as one. A snapshot is
 * what an agent observed and signed; this is what an operator currently believes,
 * drawn on top of it. Keeping the two types apart is what stops a drawn label from
 * ever reaching a content hash, a diff of observations, or a resource-change history.
 * Nothing here modifies its inputs: the resources, the relationships and the log come
 * out of `compose` exactly as they went in.
 *
 * Precedence is one rule, applied everywhere: an OBSERVATION WINS OVER AN ASSERTION.
 * A drawn node whose id an agent has since observed is dropped in favour of the
 * observed row (see promote.ts for the ops that carry its decorations across), and a
 * drawn edge whose endpoints do not exist is dropped rather than drawn to nowhere.
 */
import type { Confidence, RelType, Relationship } from '../model/relationship.js';
import { relationshipKey } from '../model/relationship.js';
import type { Kind } from '../model/kinds.js';
import type { Resource } from '../model/resource.js';
import { effectiveOps } from './reconcile.js';
import type { CostAssumption, ManualField, ManualOp, ManualOpLog, Pin } from './schema.js';

/** A note the operator attached to a node. Notes are multi-valued: each `noteId` is its own slot. */
export interface ManualNote {
  readonly noteId: string;
  readonly body: string;
  readonly actor: string;
  /** Epoch ms of the assertion that produced this note (provenance, never an ordering input). */
  readonly updated: number;
}

/** A node of the composed view: an observation with overrides on it, or something the operator drew. */
export interface ComposedNode {
  readonly id: string;
  readonly origin: 'observed' | 'drawn';
  readonly label: string;
  readonly kind: Kind;
  readonly parentId: string | null;
  readonly hidden: boolean;
  readonly pin: Pin | null;
  readonly notes: readonly ManualNote[];
  readonly costAssumption: CostAssumption | null;
  /** Set by a `node.promote` op: the observed resource this drawn node claims to be. */
  readonly promotedTo: string | null;
  /** Fractional index (order.ts) when the operator ordered this node by hand. */
  readonly order: string | null;
  /** Which of the six ownable fields the operator currently asserts on this node. */
  readonly owned: readonly ManualField[];
  /** The observation behind the node; `undefined` for a drawn one — it has none, and never gains one here. */
  readonly resource: Resource | undefined;
}

/** An edge of the composed view. Drawn edges live on the same id space as observed ones. */
export interface ComposedEdge {
  readonly key: string;
  readonly type: RelType;
  readonly from: string;
  readonly to: string;
  readonly confidence: Confidence;
  readonly origin: 'observed' | 'drawn';
  readonly hidden: boolean;
}

/** What {@link compose} returns: a view, never a snapshot. */
export interface ComposedView {
  readonly nodes: readonly ComposedNode[];
  readonly edges: readonly ComposedEdge[];
}

const byId = <T>(select: (item: T) => string) => (a: T, b: T): number => (select(a) < select(b) ? -1 : select(a) > select(b) ? 1 : 0);

const lastOf = <T>(ops: ManualOpLog, pick: (op: ManualOp) => readonly [string, T] | undefined): ReadonlyMap<string, T> =>
  new Map(ops.flatMap((op) => { const entry = pick(op); return entry === undefined ? [] : [entry]; }));

const notesOf = (ops: ManualOpLog): ReadonlyMap<string, readonly ManualNote[]> => {
  const rows = ops.flatMap((op) =>
    op.op === 'note.add' || op.op === 'note.edit' ? [{ nodeId: op.nodeId, note: { noteId: op.noteId, body: op.body, actor: op.actor, updated: op.updated } }] : [],
  );
  const nodeIds = [...new Set(rows.map((row) => row.nodeId))];
  return new Map(nodeIds.map((nodeId) => [nodeId, Object.freeze(rows.filter((row) => row.nodeId === nodeId).map((row) => row.note).sort(byId((note) => note.noteId)))]));
};

const ownedOf = (ops: ManualOpLog): ReadonlyMap<string, readonly ManualField[]> => {
  const rows = ops.flatMap((op) => ('field' in op && 'nodeId' in op ? [[op.nodeId, op.field] as const] : []));
  const nodeIds = [...new Set(rows.map(([nodeId]) => nodeId))];
  return new Map(nodeIds.map((nodeId) => [nodeId, Object.freeze([...new Set(rows.filter(([id]) => id === nodeId).map(([, field]) => field))].sort())]));
};

/**
 * Cuts every parent cycle at its smallest id — the same deterministic rule
 * `breakCycles` applies in `../graph/containment.ts`, restated here because the manual
 * layer reparents a view rather than a resource set. It is also why this module needs
 * no CRDT: a movable tree is only hard when two concurrent moves must both survive, and
 * cutting at the smallest id makes the outcome a pure function of the winning ops.
 */
const cutParentCycles = (parents: ReadonlyMap<string, string | null>): ReadonlyMap<string, string | null> => {
  const result = new Map(parents);
  const safe = new Set<string>();
  for (const start of [...result.keys()].sort()) {
    const path: string[] = [];
    let cursor: string | null = start;
    while (cursor !== null && !safe.has(cursor)) {
      const at = path.indexOf(cursor);
      if (at >= 0) {
        result.set([...path.slice(at)].sort()[0] ?? cursor, null);
        break;
      }
      path.push(cursor);
      cursor = result.get(cursor) ?? null;
    }
    for (const id of path) safe.add(id);
  }
  return result;
};

const DEFAULT_DRAWN_KIND: Kind = 'unknown';

/** What a node starts as, before the op log decorates it: an observation, or a `node.add`. */
interface NodeSeed {
  readonly id: string;
  readonly origin: 'observed' | 'drawn';
  readonly label: string;
  readonly kind: Kind;
  readonly parentId: string | null;
  readonly resource: Resource | undefined;
}

/**
 * Applies an op log over an observed graph. Pure and deterministic: the log is
 * reconciled first (reconcile.ts), so the order the ops arrived in never shows.
 */
export const compose = (resources: readonly Resource[], relationships: readonly Relationship[], opLog: ManualOpLog): ComposedView => {
  const live = effectiveOps(opLog);
  const observedIds = new Set(resources.map((resource) => resource.id));

  const labels = lastOf(live, (op) => (op.op === 'node.rename' ? [op.nodeId, op.label] : undefined));
  const reparents = lastOf(live, (op) => (op.op === 'node.reparent' ? [op.nodeId, op.parentId] : undefined));
  const hiddenNodes = lastOf(live, (op) => (op.op === 'node.hide' ? [op.nodeId, op.hidden] : undefined));
  const pins = lastOf(live, (op) => (op.op === 'pin.set' ? [op.nodeId, op.pin] : undefined));
  const costs = lastOf(live, (op) => (op.op === 'cost.assume' ? [op.nodeId, op.costAssumption] : undefined));
  const promotions = lastOf(live, (op) => (op.op === 'node.promote' ? [op.nodeId, op.observedId] : undefined));
  const orders = lastOf(live, (op) => ((op.op === 'node.add' || op.op === 'node.reparent') && op.order !== undefined ? [op.nodeId, op.order] : undefined));
  const hiddenEdges = lastOf(live, (op) => (op.op === 'edge.hide' ? [op.edgeKey, op.hidden] : undefined));
  const notes = notesOf(live);
  const owned = ownedOf(live);

  const drawnAdds = live
    .flatMap((op) => (op.op === 'node.add' && !observedIds.has(op.nodeId) ? [op] : []))
    .sort((a, b) => (orders.get(a.nodeId) ?? '').localeCompare(orders.get(b.nodeId) ?? '') || (a.nodeId < b.nodeId ? -1 : 1));

  const seeds: readonly NodeSeed[] = [
    ...resources.map((resource) => ({ id: resource.id, origin: 'observed' as const, label: resource.name, kind: resource.kind, parentId: resource.parentId, resource })),
    ...drawnAdds.map((op) => ({ id: op.nodeId, origin: 'drawn' as const, label: op.label, kind: op.kind ?? DEFAULT_DRAWN_KIND, parentId: op.parentId, resource: undefined })),
  ];
  const ids = new Set(seeds.map((seed) => seed.id));

  const claimed = new Map(seeds.map((seed) => {
    const parentId = reparents.has(seed.id) ? (reparents.get(seed.id) ?? null) : seed.parentId;
    return [seed.id, parentId !== null && parentId !== seed.id && ids.has(parentId) ? parentId : null];
  }));
  const parents = cutParentCycles(claimed);

  const nodes = seeds.map((seed) => ({
    id: seed.id,
    origin: seed.origin,
    label: labels.get(seed.id) ?? seed.label,
    kind: seed.kind,
    parentId: parents.get(seed.id) ?? null,
    hidden: hiddenNodes.get(seed.id) ?? false,
    pin: pins.get(seed.id) ?? null,
    notes: notes.get(seed.id) ?? [],
    costAssumption: costs.get(seed.id) ?? null,
    promotedTo: promotions.get(seed.id) ?? null,
    order: orders.get(seed.id) ?? null,
    owned: owned.get(seed.id) ?? [],
    resource: seed.resource,
  }));

  const observedEdges = relationships.map((relationship) => ({
    key: relationship.key,
    type: relationship.type,
    from: relationship.from,
    to: relationship.to,
    confidence: relationship.confidence,
    origin: 'observed' as const,
    hidden: hiddenEdges.get(relationship.key) ?? false,
  }));
  const observedKeys = new Set(observedEdges.map((edge) => edge.key));
  const drawnEdges = live
    .flatMap((op) => (op.op === 'edge.add' && ids.has(op.from) && ids.has(op.to) ? [op] : []))
    .map((op) => ({
      key: relationshipKey(op.relType, op.from, op.to),
      type: op.relType,
      from: op.from,
      to: op.to,
      confidence: 'declared' as const,
      origin: 'drawn' as const,
      hidden: false,
    }))
    .filter((edge) => !observedKeys.has(edge.key))
    .map((edge) => ({ ...edge, hidden: hiddenEdges.get(edge.key) ?? false }))
    .sort(byId((edge) => edge.key));

  return { nodes: Object.freeze(nodes), edges: Object.freeze([...observedEdges, ...drawnEdges]) };
};

/** One node of a composed view by id; `undefined` when the view has none. */
export const composedNode = (view: ComposedView, id: string): ComposedNode | undefined => view.nodes.find((node) => node.id === id);

/** One edge of a composed view by key; `undefined` when the view has none. */
export const composedEdge = (view: ComposedView, key: string): ComposedEdge | undefined => view.edges.find((edge) => edge.key === key);
