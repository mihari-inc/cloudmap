// SPDX-License-Identifier: MIT

/**
 * The eleven ops over an authored document. Every one of them is a PURE FUNCTION:
 * it reads a `Blueprint`, returns a new one with `version + 1`, and never touches
 * what it was given — the arrays, the resource objects and the geometry record all
 * come out of an op exactly as they went in.
 *
 * WHY NOT AN OP LOG, LIKE `./manual`. The manual layer is an append-only log because
 * it asserts things ABOUT AN OBSERVATION that keeps arriving underneath it: the log has
 * to survive a snapshot it does not control, so intents are stored and replayed. A
 * blueprint has nothing underneath it. It IS the document, so an edit is a new document
 * and the honest representation is a function from document to document. A host that
 * wants undo keeps the previous value; a host that wants history keeps the previous
 * `blueprintId`. Neither needs a second data model.
 *
 * THERE IS NO LAYOUT STEP AFTER AN OP, AND THAT IS THE DESIGN. `moveNode` and
 * `resizeNode` write geometry straight into the document because geometry is total
 * (validate.ts) and authoritative: nothing recomputes a box the author placed. ELK ran
 * once, at seed time (seed.ts), and only runs again if the user explicitly asks to
 * auto-arrange — which is an op a host builds by re-seeding, never something an edit
 * triggers behind their back.
 */
import { CloudmapError } from '../errors.js';
import { canContainKind, containmentLevelOf } from '../graph/containment.js';
import type { Confidence, RelType, Relationship } from '../model/relationship.js';
import { relationshipKey } from '../model/relationship.js';
import type { ProviderId, Resource } from '../model/resource.js';
import { AnnotationSchema } from './schema.js';
import type { Annotation, Blueprint, Box, Point } from './schema.js';

/** Error code raised when an op is asked for something the document cannot represent. */
export const E_BLUEPRINT_OP = 'E_BLUEPRINT_OP';

/** The eleven ops, in declaration order. */
export const BLUEPRINT_OPS = Object.freeze([
  'addNode',
  'removeNode',
  'renameNode',
  'moveNode',
  'resizeNode',
  'reparentNode',
  'addEdge',
  'removeEdge',
  'addAnnotation',
  'editAnnotation',
  'removeAnnotation',
] as const);
export type BlueprintOp = (typeof BLUEPRINT_OPS)[number];

const fail = (message: string): never => {
  throw new CloudmapError(E_BLUEPRINT_OP, message);
};

const nodeOf = (doc: Blueprint, id: string): Resource => doc.resources.find((r) => r.id === id) ?? fail(`${id} is not on this canvas`);

const boxOf = (doc: Blueprint, id: string): Box => doc.geometry[id] ?? fail(`${id} is not on this canvas`);

const positiveSize = (size: { readonly w: number; readonly h: number }): void => {
  if (!(Number.isFinite(size.w) && size.w > 0 && Number.isFinite(size.h) && size.h > 0)) fail('a box needs a positive width and a positive height');
};

const next = (doc: Blueprint, patch: Partial<Blueprint>): Blueprint => ({ ...doc, ...patch, version: doc.version + 1 });

const withBox = (doc: Blueprint, id: string, box: Box): Blueprint => next(doc, { geometry: { ...doc.geometry, [id]: box } });

/** Adds a resource and its box together, so geometry can never go partial. */
export const addNode = (doc: Blueprint, resource: Resource, box: Box): Blueprint => {
  if (doc.resources.some((r) => r.id === resource.id)) fail(`${resource.id} is already on this canvas`);
  positiveSize(box);
  return next(doc, { resources: [...doc.resources, resource], geometry: { ...doc.geometry, [resource.id]: box } });
};

/**
 * Removes a resource, its box and every edge that touched it. Its children are adopted
 * by its own parent rather than orphaned: deleting a VPC from a drawing must not make
 * the instances inside it disappear from the document with it.
 */
export const removeNode = (doc: Blueprint, id: string): Blueprint => {
  const node = nodeOf(doc, id);
  const { [id]: _dropped, ...geometry } = doc.geometry;
  return next(doc, {
    resources: doc.resources.filter((r) => r.id !== id).map((r) => (r.parentId === id ? { ...r, parentId: node.parentId } : r)),
    relationships: doc.relationships.filter((r) => r.from !== id && r.to !== id),
    geometry,
  });
};

/** Renames a node. The id is the identity; a rename never re-mints it, so edges and boxes survive. */
export const renameNode = (doc: Blueprint, id: string, name: string): Blueprint => {
  nodeOf(doc, id);
  return next(doc, { resources: doc.resources.map((r) => (r.id === id ? { ...r, name } : r)) });
};

/** Moves a box, keeping its size. */
export const moveNode = (doc: Blueprint, id: string, point: Point): Blueprint => withBox(doc, id, { ...boxOf(doc, id), x: point.x, y: point.y });

/** Resizes a box, keeping its position. */
export const resizeNode = (doc: Blueprint, id: string, size: { readonly w: number; readonly h: number }): Blueprint => {
  const box = boxOf(doc, id);
  positiveSize(size);
  return withBox(doc, id, { ...box, w: size.w, h: size.h });
};

const wouldCycle = (doc: Blueprint, id: string, parentId: string): boolean => {
  const parentOf = new Map(doc.resources.map((r) => [r.id, r.parentId]));
  let cursor: string | null = parentId;
  while (cursor !== null) {
    if (cursor === id) return true;
    cursor = parentOf.get(cursor) ?? null;
  }
  return false;
};

/**
 * Why a nest is refused, in the words of the chain that refused it. One sentence, both
 * kinds named, so the message is usable verbatim in a tooltip.
 */
const containmentRefusal = (provider: ProviderId, parent: Resource, child: Resource): string => {
  const parentLevel = containmentLevelOf(provider, parent.kind);
  const childLevel = containmentLevelOf(provider, child.kind);
  const at = `${parent.kind} (${parent.id})`;
  const it = `${child.kind} (${child.id})`;
  if (parentLevel === undefined) {
    return `a ${at} cannot contain a ${it}: the ${provider} containment chain puts ${parent.kind} on no level, which makes it a leaf, and a leaf contains nothing`;
  }
  if (parentLevel === childLevel) {
    return `a ${at} cannot contain a ${it}: they share level ${parentLevel} of the ${provider} containment chain and that level does not nest`;
  }
  return `a ${at} cannot contain a ${it}: level ${parentLevel} of the ${provider} containment chain is not shallower than level ${String(childLevel)}, and a parent must sit outside its child`;
};

/**
 * Reparents a node. Three refusals, in this order: the ids must be on the canvas,
 * `parentId` is a tree so a cycle is refused rather than broken silently, and the nest
 * must be one the provider's containment chain admits.
 *
 * THE CHAIN CHECK LIVES HERE, NOT ONLY IN A DRAG HANDLER. A rule enforced in the browser
 * is a rule the format does not hold: the same document arrives through the API, through
 * an import and through a script, and all three would otherwise be free to write a region
 * inside a subnet. The provider is read off the CHILD's own `scope.provider` — the chain
 * that governs a resource is the chain of the cloud it is drawn for, and a document may
 * mix clouds.
 *
 * A DOCUMENT THAT ALREADY HOLDS AN ILLEGAL NEST IS NOT BROKEN BY THIS. `validate.ts` is
 * unchanged, so such a document still loads, still renders, still validates and still
 * accepts every other op — including `reparentNode` to a legal parent or to `null`, which
 * is how it gets fixed. Only the act of CREATING an illegal nest is refused, because
 * failing a saved drawing on load would punish the reader for what the writer did.
 */
export const reparentNode = (doc: Blueprint, id: string, parentId: string | null): Blueprint => {
  const child = nodeOf(doc, id);
  if (parentId !== null) {
    const parent = nodeOf(doc, parentId);
    if (parentId === id) fail(`reparenting ${id} under itself would make a cycle`);
    if (wouldCycle(doc, id, parentId)) fail(`reparenting ${id} under ${parentId} would make a cycle`);
    const provider = child.scope.provider;
    if (!canContainKind(provider, parent.kind, child.kind)) fail(containmentRefusal(provider, parent, child));
  }
  return next(doc, { resources: doc.resources.map((r) => (r.id === id ? { ...r, parentId } : r)) });
};

/** What {@link addEdge} needs; the key is derived, never supplied. */
export interface EdgeSpec {
  readonly type: RelType;
  readonly from: string;
  readonly to: string;
  /** `declared` by default: an authored edge is something the author states, never something observed. */
  readonly confidence?: Confidence;
  readonly attrs?: Relationship['attrs'];
}

/** Adds a typed edge between two nodes of the document. */
export const addEdge = (doc: Blueprint, spec: EdgeSpec): Blueprint => {
  nodeOf(doc, spec.from);
  nodeOf(doc, spec.to);
  const key = relationshipKey(spec.type, spec.from, spec.to);
  if (doc.relationships.some((r) => r.key === key)) fail(`${key} is already on this canvas`);
  const edge: Relationship = {
    key,
    type: spec.type,
    from: spec.from,
    to: spec.to,
    confidence: spec.confidence ?? 'declared',
    source: 'manual',
    ...(spec.attrs === undefined ? {} : { attrs: spec.attrs }),
  };
  return next(doc, { relationships: [...doc.relationships, edge] });
};

/** Removes the edge with this `${type}|${from}|${to}` key. */
export const removeEdge = (doc: Blueprint, key: string): Blueprint => {
  if (!doc.relationships.some((r) => r.key === key)) fail(`no edge ${key} on this canvas`);
  return next(doc, { relationships: doc.relationships.filter((r) => r.key !== key) });
};

/** Adds a note, a frame or an arrow. Parsed here, so a malformed mark never reaches the document. */
export const addAnnotation = (doc: Blueprint, annotation: Annotation): Blueprint => {
  const parsed = AnnotationSchema.parse(annotation);
  if (doc.annotations.some((a) => a.id === parsed.id)) fail(`annotation ${parsed.id} is already on this canvas`);
  return next(doc, { annotations: [...doc.annotations, parsed] });
};

/** `Omit` that keeps a union a union instead of collapsing it to its common keys. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The part of an annotation an edit may replace: its payload, never its kind or its id. */
export type AnnotationPatch = Partial<DistributiveOmit<Annotation, 'kind' | 'id'>>;

/**
 * Edits one annotation in place. The kind is immutable: a note and a frame carry
 * different fields, so "turning" one into the other is a remove plus an add, and
 * pretending otherwise would leave half of the old shape behind.
 */
export const editAnnotation = (doc: Blueprint, id: string, patch: AnnotationPatch): Blueprint => {
  const current = doc.annotations.find((a) => a.id === id) ?? fail(`no annotation ${id} on this canvas`);
  const kind = (patch as { readonly kind?: string }).kind;
  if (kind !== undefined && kind !== current.kind) fail(`an annotation cannot change kind (${current.kind} -> ${kind}); remove it and add the other one`);
  const edited = AnnotationSchema.parse({ ...current, ...patch, kind: current.kind, id });
  return next(doc, { annotations: doc.annotations.map((a) => (a.id === id ? edited : a)) });
};

/** Removes one annotation. */
export const removeAnnotation = (doc: Blueprint, id: string): Blueprint => {
  if (!doc.annotations.some((a) => a.id === id)) fail(`no annotation ${id} on this canvas`);
  return next(doc, { annotations: doc.annotations.filter((a) => a.id !== id) });
};
