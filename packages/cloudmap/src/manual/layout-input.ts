// SPDX-License-Identifier: MIT

/**
 * The bridge from a composed VIEW to a layout INPUT.
 *
 * `compose()` returns a `ComposedView`, deliberately not a `Snapshot`; `layout()`
 * takes `LayoutInput`, whose `resources` are `Resource[]`. Without this function a
 * host that wants to lay a composed view out has to invent the conversion, and the
 * cheap way to invent it — feed the observed resources and drop the drawings — is
 * exactly how a hand-drawn box ends up rendering as a discovered one.
 *
 * WHAT MAKES A ROW A DRAWING IS `provenance.source === 'manual'`, and nothing else.
 * That is the same frozen member of the signed `SOURCES` enum that
 * `../protocol/ingest-guard.ts` refuses on the wire (`MANUAL_SOURCE_NOT_INGESTABLE`)
 * and that `../layout/group.ts` turns into `origin: 'drawn'` on the plan node, which
 * `../render/svg.ts` draws as the dashed boundary and the "hand-added" pill. One rule,
 * three sites, one enum value: a signed snapshot can never carry a drawing, and a
 * drawing can never pass for an observation.
 *
 * THE ROWS THIS PRODUCES ARE A PROJECTION, NOT A SNAPSHOT. They exist to be laid out
 * and drawn. They must never be signed, pushed or hashed into a `contentHash`; the
 * ingest guard is what stops that from happening by accident, and it is tested against
 * the output of this function.
 *
 * An OVERRIDE IS NOT AN ASSERTION ABOUT EXISTENCE. Renaming, reparenting or pinning an
 * observed resource changes the row's label or parent and leaves its provenance alone,
 * so it keeps rendering as the observation it is.
 */
import type { LayoutInput } from '../layout/types.js';
import { buildUrn } from '../model/ids.js';
import type { Relationship } from '../model/relationship.js';
import type { Resource, Scope, Source } from '../model/resource.js';
import type { ComposedEdge, ComposedNode, ComposedView } from './compose.js';
import { MANUAL_NATIVE_ID_PREFIX, MANUAL_TYPE_KEY } from './ops.js';

/** What a drawn row asserts about where it came from — see the module comment. */
const MANUAL_SOURCE: Source = 'manual';

/**
 * The Unix epoch, on every drawn row.
 *
 * `provenance.observedAt` is required by the schema and a drawing was never observed,
 * so the honest value is the one no agent can ever report rather than a clock reading:
 * a clock would make the same view produce different rows on every call and break the
 * determinism the layout pipeline promises.
 */
const NEVER_OBSERVED_AT = '1970-01-01T00:00:00.000Z';

/** sha256 of `canonicalJson(null)` — the `rawHash` of a row whose `raw` is `null`, precomputed so this stays synchronous. */
const NULL_RAW_HASH = '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b';

/** Options of {@link composedLayoutInput}. */
export interface ComposedLayoutInputOptions {
  /**
   * The provider and account drawn rows are attributed to.
   *
   * Required rather than guessed: the host already minted every drawn id through
   * `mintManualNodeId(provider, account)`, so it holds this pair, and inventing one
   * here would put an assertion in an account nobody chose.
   */
  readonly drawnScope: Scope;
}

/**
 * The synthetic row behind one drawn node. Nothing here claims to be an observation:
 * the type is the engine's own `cm::Manual` synthetic key, `raw` is `null` because no
 * provider payload exists, and the source is `manual`.
 *
 * The minting uuid of `nativeId` is not recorded in the op log (only the id it hashes
 * into is), so the row restates the node's own id behind the `manual:` prefix that
 * makes a drawn row recognisable without a flag.
 */
const drawnResource = (node: ComposedNode, scope: Scope): Resource => ({
  id: node.id,
  urn: buildUrn({ provider: scope.provider, account: scope.account, ...(scope.region === undefined ? {} : { region: scope.region }), type: MANUAL_TYPE_KEY, local: node.id }),
  nativeId: `${MANUAL_NATIVE_ID_PREFIX}${node.id}`,
  akas: [],
  provider: scope.provider,
  type: MANUAL_TYPE_KEY,
  kind: node.kind,
  category: 'unknown',
  service: '',
  name: node.label,
  scope,
  parentId: node.parentId,
  state: 'unknown',
  tags: {},
  exposure: 'unknown',
  raw: null,
  rawHash: NULL_RAW_HASH,
  provenance: { source: MANUAL_SOURCE, observedAt: NEVER_OBSERVED_AT },
});

/** An observation carrying the operator's overrides: a new object, the input resource untouched. */
const overriddenResource = (node: ComposedNode, resource: Resource): Resource => ({ ...resource, name: node.label, parentId: node.parentId });

/** A drawn edge as a relationship. `confidence` is already `declared` — the manual layer never claims to have seen one. */
const drawnRelationship = (edge: ComposedEdge): Relationship => ({
  key: edge.key,
  type: edge.type,
  from: edge.from,
  to: edge.to,
  confidence: edge.confidence,
  source: MANUAL_SOURCE,
});

/**
 * Turns a composed view into something `layout()` accepts.
 *
 * `relationships` must be the array the view was composed from: a `ComposedEdge` drops
 * the `source`, `attrs` and `provenance` of the observation behind it, so an observed
 * edge is handed back VERBATIM from this array rather than rebuilt from the view, and
 * only a drawn edge is minted here.
 *
 * Hidden nodes and hidden edges are dropped — hiding is the operator saying "not on my
 * map" — and an edge whose endpoint went with them is dropped too, so nothing is ever
 * drawn to a box that is not there. Nothing in the inputs is modified.
 */
export const composedLayoutInput = (composed: ComposedView, relationships: readonly Relationship[], options: ComposedLayoutInputOptions): LayoutInput => {
  const visible = composed.nodes.filter((node) => !node.hidden);
  const resources = visible.map((node) => (node.resource === undefined ? drawnResource(node, options.drawnScope) : overriddenResource(node, node.resource)));

  const ids = new Set(resources.map((resource) => resource.id));
  const observedByKey = new Map(relationships.map((relationship) => [relationship.key, relationship]));
  const edges = composed.edges
    .filter((edge) => !edge.hidden && ids.has(edge.from) && ids.has(edge.to))
    .map((edge) => observedByKey.get(edge.key) ?? drawnRelationship(edge));

  return { resources, relationships: edges };
};
