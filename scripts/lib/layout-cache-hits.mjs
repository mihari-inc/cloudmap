// SPDX-License-Identifier: MIT

/**
 * What the layout-cache budget of `docs/perf.md` is measured on: the per-container
 * content hash, a deterministic scan-to-scan drift, and the hit rate between two
 * scans.
 *
 * WHY PER CONTAINER. 05-TECH-DOC.md section 5.2 defines the cached unit as one
 * container's subtree - "when a container's content hash is unchanged since the
 * cached layout, its subtree is laid out once and reused as a fixed-size node in
 * the parent pass (layout cache key = `sha256(sortedChildIds + sortedEdgeKeys +
 * options)`)". A whole-snapshot key cannot have a hit rate worth measuring: one
 * recycled instance anywhere changes the snapshot's `contentHash` and every lookup
 * misses. The `options` half of that key is what `layoutCacheKey()` adds (view,
 * filter, group-by, projection, engine, strategy), so it is deliberately NOT
 * repeated here: this module hashes the container's content and hands that hash to
 * the package's own key builder.
 *
 * WHAT A CONTAINER'S CONTENT IS. Its direct children and the edges BETWEEN those
 * children - the only two things a per-container pass is given. A cross-container
 * edge belongs to the parent pass, and an attribute change on a child (a tag, a
 * state) changes no geometry, so neither moves the hash. That is not a leniency:
 * re-laying a container out because a tag changed would be a cache that never hits.
 */
import { createHash } from 'node:crypto';

/**
 * @typedef {{ readonly id: string, readonly parentId: string | null }} ScanResource
 * @typedef {{ readonly key: string, readonly from: string, readonly to: string, readonly type?: string }} ScanEdge
 * @typedef {{ readonly childIds: readonly string[], readonly edgeKeys: readonly string[] }} ContainerContent
 */

/** Container key of the top level: the root pass is a cached unit like any other. */
export const ROOT_CONTAINER = '#root';

const parentKey = (resource) => resource.parentId ?? ROOT_CONTAINER;

/**
 * Every container of a scan, keyed by id, with its direct children and its
 * intra-container edges - both sorted, so the hash never depends on input order.
 * @param {readonly ScanResource[]} resources
 * @param {readonly ScanEdge[]} relationships
 * @returns {Map<string, ContainerContent>}
 */
export const containerIndex = (resources, relationships) => {
  const children = new Map([[ROOT_CONTAINER, []]]);
  const parentOf = new Map();
  for (const resource of resources) {
    const parent = parentKey(resource);
    parentOf.set(resource.id, parent);
    const list = children.get(parent);
    if (list === undefined) children.set(parent, [resource.id]);
    else list.push(resource.id);
  }
  const edges = new Map([...children.keys()].map((id) => [id, []]));
  for (const edge of relationships) {
    // `contains` is the containment tree itself, which the child list already carries.
    if (edge.type === 'contains') continue;
    const from = parentOf.get(edge.from);
    if (from === undefined || from !== parentOf.get(edge.to)) continue;
    edges.get(from)?.push(edge.key);
  }
  return new Map([...children].map(([id, childIds]) => [id, { childIds: [...childIds].sort(), edgeKeys: [...(edges.get(id) ?? [])].sort() }]));
};

/**
 * `sha256(sortedChildIds + sortedEdgeKeys)` - the content half of the key of
 * 05-TECH-DOC.md section 5.2. The two lists are separated by a byte no id can
 * contain, so no child id can ever spell an edge key.
 * @param {ContainerContent} content
 * @returns {string}
 */
export const containerContentHash = (content) =>
  createHash('sha256')
    .update([...content.childIds].sort().join('\n'))
    .update(Buffer.from([0]))
    .update([...content.edgeKeys].sort().join('\n'))
    .digest('hex');

/** Resources nothing else names as a parent: the boxes an estate recycles. */
const leavesOf = (resources) => {
  const parents = new Set(resources.map((resource) => resource.parentId).filter((id) => id !== null));
  return resources.filter((resource) => !parents.has(resource.id));
};

/**
 * Which leaves the next scan replaces, as a set of ids.
 *
 * `clustered` is what a real estate does: an autoscaling group recycles instances
 * inside ONE subnet, so the churn lands in as few containers as it can. `scattered`
 * is the worst case for a per-container cache - the same number of leaves spread
 * evenly over the whole estate, every container touched - and the spread is a fixed
 * stride rather than a PRNG draw, so "evenly" is a fact and not an average.
 */
const victims = (leaves, count, mode, seed) => {
  const sorted = [...leaves].sort((a, b) => a.id.localeCompare(b.id));
  const chosen = new Set();
  if (count <= 0) return chosen;
  if (mode === 'scattered') {
    const step = Math.max(1, Math.floor(sorted.length / count));
    for (let i = 0; chosen.size < count; i += 1) {
      const index = (seed % step) + i * step;
      if (index >= sorted.length) break;
      chosen.add(sorted[index].id);
    }
    // A stride that ran off the end tops up from the front, in id order.
    for (const leaf of sorted) {
      if (chosen.size >= count) break;
      chosen.add(leaf.id);
    }
    return chosen;
  }
  const byContainer = new Map();
  for (const leaf of sorted) {
    const parent = parentKey(leaf);
    const list = byContainer.get(parent);
    if (list === undefined) byContainer.set(parent, [leaf]);
    else list.push(leaf);
  }
  const containers = [...byContainer.keys()].sort();
  for (let i = 0; i < containers.length && chosen.size < count; i += 1) {
    const container = containers[(seed + i) % containers.length];
    for (const leaf of byContainer.get(container) ?? []) {
      if (chosen.size >= count) break;
      chosen.add(leaf.id);
    }
  }
  return chosen;
};

/**
 * The next scan of the same estate: a share of its leaves comes back with new ids,
 * in the same containers, and every relationship that named one is re-pointed - an
 * instance an autoscaler replaced is a new resource doing the same job. Containers
 * are never recycled, because a subnet does not come back under a new id.
 *
 * Pure and deterministic: same arguments in, same scan out, and the input arrays
 * are never written.
 * @param {readonly ScanResource[]} resources
 * @param {readonly ScanEdge[]} relationships
 * @param {{ readonly fraction: number, readonly mode?: 'clustered' | 'scattered', readonly seed?: number }} options
 * @returns {{ resources: ScanResource[], relationships: ScanEdge[], recycled: number }}
 */
export const driftScan = (resources, relationships, options) => {
  const mode = options.mode ?? 'clustered';
  const seed = options.seed ?? 1;
  const leaves = leavesOf(resources);
  const renamed = new Map([...victims(leaves, Math.round(leaves.length * options.fraction), mode, seed)].map((id) => [id, `${id}~scan${seed}`]));
  const rename = (id) => renamed.get(id) ?? id;
  return {
    resources: resources.map((resource) => (renamed.has(resource.id) ? { ...resource, id: rename(resource.id) } : resource)),
    relationships: relationships.map((edge) =>
      renamed.has(edge.from) || renamed.has(edge.to)
        ? { ...edge, key: `${edge.key.split('|')[0]}|${rename(edge.from)}|${rename(edge.to)}`, from: rename(edge.from), to: rename(edge.to) }
        : edge,
    ),
    recycled: renamed.size,
  };
};

/**
 * Hit rate of a per-container layout cache between two scans: of the containers the
 * NEW scan has to lay out, how many find their key already in the cache. A container
 * that appeared is a miss - it has no cached layout - and one that disappeared is
 * never looked up, so it is neither.
 * @param {ReadonlyMap<string, string>} previous container id -> cache key of the previous scan
 * @param {ReadonlyMap<string, string>} current container id -> cache key of this scan
 * @returns {{ containers: number, hits: number, misses: number, rate: number }}
 */
export const cacheHitRate = (previous, current) => {
  let hits = 0;
  for (const [id, key] of current) if (previous.get(id) === key) hits += 1;
  const containers = current.size;
  return { containers, hits, misses: containers - hits, rate: containers === 0 ? 0 : hits / containers };
};
