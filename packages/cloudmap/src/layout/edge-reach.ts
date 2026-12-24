// SPDX-License-Identifier: MIT

/**
 * Which edges of a plan a pass can still route, and which of a container's own
 * children they land in.
 *
 * Both questions are asked of the containment chains and nothing else, because
 * both are decided before any layout runs. `pack.ts` asks the first to know what
 * packing a container would *cost* - a packed container's edges leave the ELK
 * graph and are drawn as straight connectors - and the second to know what
 * `layered` would *do* with the container if it were left alone, since an edge
 * between two of its children is what creates a second layer.
 *
 * The blocked set is the same list in both: a packed container and a container
 * an earlier pass fixed in size each swallow every edge below them, exactly as
 * `edgesByContainer` in `elk-graph.ts` drops them.
 */
import type { ChildEdge } from './stack-estimate.js';
import type { LayoutPlan } from './types.js';

/** Both containment chains of one edge: each endpoint, then its ancestors. */
export interface EdgeChain {
  readonly from: readonly string[];
  readonly to: readonly string[];
}

/** One endpoint's chain: the node itself, then every ancestor. Cycle-safe. */
const chainOf = (parentOf: ReadonlyMap<string, string | null>, id: string): readonly string[] => {
  const chain: string[] = [id];
  let cursor = parentOf.get(id) ?? null;
  while (cursor !== null && !chain.includes(cursor)) {
    chain.push(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return chain;
};

/** Both endpoint chains of every edge, built once per plan. */
export const edgeChains = (plan: LayoutPlan, parentOf: ReadonlyMap<string, string | null>): readonly EdgeChain[] =>
  plan.edges.map((edge) => ({ from: chainOf(parentOf, edge.from), to: chainOf(parentOf, edge.to) }));

/** `true` when no ancestor of this endpoint is one ELK will not route through. */
export const reachable = (chain: readonly string[], blocked: ReadonlySet<string>): boolean =>
  !chain.slice(1).some((ancestor) => blocked.has(ancestor));

/**
 * `true` when some edge this pass can still route touches `id`'s subtree, so
 * packing `id` would cost a routed connector.
 *
 * The blocked set is read as it stands, deepest-first. An edge whose far end
 * sits inside a container decided *after* this one therefore still counts as
 * routed here, which only ever refuses a pack: the estimate errs towards keeping
 * the connector.
 */
export const hasRoutableEdge = (chains: readonly EdgeChain[], blocked: ReadonlySet<string>, id: string): boolean =>
  chains.some(
    (edge) =>
      (edge.from.includes(id) || edge.to.includes(id)) && reachable(edge.from, blocked) && reachable(edge.to, blocked),
  );

/** The direct child of `id` an endpoint sits in; for the root, the endpoint's own outermost ancestor. */
const childIn = (chain: readonly string[], id: string | null): string | undefined => {
  if (id === null) return chain[chain.length - 1];
  const at = chain.indexOf(id);
  return at >= 1 ? chain[at - 1] : undefined;
};

/**
 * The edges `layered` would turn into layers inside `id`: the ones whose two ends
 * sit in *different* direct children of it and that this pass can still route.
 *
 * An edge swallowed by a packed or fixed container never reaches ELK, so it
 * creates no layer and must not widen the estimate. `id` is `null` for the pass's
 * own root, whose direct children are the plan's roots.
 */
export const childEdgesOf = (
  chains: readonly EdgeChain[],
  blocked: ReadonlySet<string>,
  id: string | null,
): readonly ChildEdge[] =>
  chains.flatMap((edge) => {
    const from = childIn(edge.from, id);
    const to = childIn(edge.to, id);
    if (from === undefined || to === undefined || from === to) return [];
    return reachable(edge.from, blocked) && reachable(edge.to, blocked) ? [{ from, to }] : [];
  });
