// SPDX-License-Identifier: MIT

/**
 * Stage 3 of the pipeline: summarisation.
 *
 * Two rules, both deterministic and both purely subtractive - a summary node
 * always carries the count of what it replaced, so nothing is silently dropped:
 *
 * 1. more than {@link SUMMARY_THRESHOLD} leaves of one kind inside one container
 *    collapse into a single typed summary node;
 * 2. the whole plan is then held under {@link VISIBLE_NODE_CAP} visible nodes by
 *    collapsing the largest remaining groups first (biggest group, then container
 *    id, then kind - never a container, never a group with a single member, and
 *    never a hand-drawn node - see {@link collapsibleGroups}).
 *
 * The cap is the figure measured in `docs/perf.md`: a single `INCLUDE_CHILDREN`
 * pass lays 1 987 nodes out in ~1 s, so 1 500 keeps an interactive re-layout
 * comfortably under a second.
 */
import type { Kind } from '../model/kinds.js';
import { compareNodes } from './group.js';
import type { LayoutPlan, PlanEdge, PlanNode } from './types.js';

/** More leaves of one kind than this in one container collapse into a summary node. */
export const SUMMARY_THRESHOLD = 40;

/** Hard ceiling on drawn nodes (measured in `docs/perf.md`). */
export const VISIBLE_NODE_CAP = 1500;

/** Id of the summary node standing for the `kind` leaves of `containerId`. */
export const summaryNodeId = (containerId: string | null, kind: Kind): string => `${containerId ?? '#root'}#summary:${kind}`;

/** Options of {@link summarisePlan}. */
export interface SummariseOptions {
  readonly threshold?: number;
  readonly cap?: number;
}

interface Group {
  readonly containerId: string | null;
  readonly kind: Kind;
  readonly members: readonly PlanNode[];
}

const groupKey = (node: PlanNode): string => `${node.parentId ?? '#root'} ${node.kind}`;

/**
 * A DRAWING IS NEVER COLLAPSED, and a summary node therefore never carries an origin.
 *
 * The alternative - letting a summary stand for a mixed set and marking it - cannot be
 * drawn honestly: `../render/svg.ts` paints "collapsed" and "hand-added" with the same
 * dashed boundary and picks one, so a node that is both reads as neither, and a summary
 * over 39 observations plus one assertion would claim all forty were authored (or, the
 * other way round, hide the assertion behind a count). Excluding drawn leaves keeps the
 * guarantee literally true in both directions: every box that renders with manual chrome
 * IS one drawing, and no drawing disappears into a number.
 *
 * The cost is bounded. Drawn rows come from a human typing (`../manual/schema.ts`), so
 * they are counted in tens, not in the thousands the {@link VISIBLE_NODE_CAP} defends
 * against; they simply always count against the cap.
 */
const collapsibleGroups = (nodes: readonly PlanNode[]): readonly Group[] => {
  const containerIds = new Set(nodes.map((n) => n.parentId).filter((id): id is string => id !== null));
  const leaves = nodes.filter((n) => !n.virtual && n.summary === undefined && n.origin !== 'drawn' && !containerIds.has(n.id));
  const keys = [...new Set(leaves.map(groupKey))].sort();
  return keys.map((key) => {
    const members = leaves.filter((n) => groupKey(n) === key).sort(compareNodes);
    const [first] = members;
    return { containerId: first?.parentId ?? null, kind: first?.kind ?? 'unknown', members };
  });
};

const summaryNodeOf = (group: Group): PlanNode => {
  const [first] = group.members;
  return {
    id: summaryNodeId(group.containerId, group.kind),
    kind: group.kind,
    label: `${group.members.length} ${group.kind}`,
    parentId: group.containerId,
    icon: first?.icon ?? 'lu:box',
    badges: [],
    virtual: false,
    summary: { of: group.kind, count: group.members.length },
  };
};

/** Groups to collapse: over the threshold first, then the largest until the cap holds. */
const groupsToCollapse = (nodes: readonly PlanNode[], threshold: number, cap: number): readonly Group[] => {
  const groups = collapsibleGroups(nodes);
  const collapsed = new Set(groups.filter((g) => g.members.length > threshold));
  const sizeOf = (): number => [...collapsed].reduce((total, g) => total - g.members.length + 1, nodes.length);
  const rest = groups
    .filter((g) => !collapsed.has(g) && g.members.length > 1)
    .sort((a, b) => b.members.length - a.members.length || `${a.containerId}`.localeCompare(`${b.containerId}`) || a.kind.localeCompare(b.kind));
  for (const group of rest) {
    if (sizeOf() <= cap) break;
    collapsed.add(group);
  }
  return [...collapsed];
};

const rewriteEdges = (edges: readonly PlanEdge[], replacement: ReadonlyMap<string, string>): readonly PlanEdge[] => {
  const seen = new Set<string>();
  return edges.flatMap<PlanEdge>((edge) => {
    const from = replacement.get(edge.from) ?? edge.from;
    const to = replacement.get(edge.to) ?? edge.to;
    const key = `${edge.kind}|${from}|${to}`;
    if (from === to || seen.has(key)) return [];
    seen.add(key);
    return [{ ...edge, from, to }];
  });
};

/**
 * Applies both summarisation rules. The input plan is never modified; the result
 * carries the running `hiddenNodes` and `summaryNodes` totals.
 */
export const summarisePlan = (plan: LayoutPlan, options: SummariseOptions = {}): LayoutPlan => {
  const threshold = options.threshold ?? SUMMARY_THRESHOLD;
  const cap = options.cap ?? VISIBLE_NODE_CAP;
  const collapsed = groupsToCollapse(plan.nodes, threshold, cap);
  if (collapsed.length === 0) return plan;

  const summaries = collapsed.map(summaryNodeOf).sort((a, b) => a.id.localeCompare(b.id));
  const replacement = new Map(
    collapsed.flatMap((group) => group.members.map((m) => [m.id, summaryNodeId(group.containerId, group.kind)] as const)),
  );
  const nodes = [...plan.nodes.filter((n) => !replacement.has(n.id)), ...summaries];
  const hidden = collapsed.reduce((total, group) => total + group.members.length, 0);
  return {
    nodes,
    edges: rewriteEdges(plan.edges, replacement),
    hiddenNodes: plan.hiddenNodes + hidden,
    summaryNodes: plan.summaryNodes + summaries.length,
  };
};
