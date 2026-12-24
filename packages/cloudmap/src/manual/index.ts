// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/manual` — the manual intent layer.
 *
 * A cloudmap map is an OBSERVATION: a discovery agent pushes a signed snapshot and
 * every position on the map is computed from it. This subpath is how a human adds
 * things beside that live map without ever touching it. The hard boundary of the
 * design (ADR-15/16) is that drawn data is an ASSERTION and must never become an
 * observation, so the layer is an append-only log of intents over the observed graph:
 *
 *   - `schema.ts`    the twelve op kinds and the CLOSED allowlist of ownable fields
 *                    (`label`, `parentId`, `hidden`, `pin`, `note`, `costAssumption`),
 *                    enforced by zod at parse time — the idea is Kubernetes
 *                    Server-Side Apply field ownership, no Kubernetes code.
 *   - `ops.ts`       ids minted through the engine's own `resourceId()` (with a
 *                    vendored uuid v7), so a drawn node's id is shape-identical to an
 *                    observed one and there is no second id space.
 *   - `reconcile.ts` last-write-wins per slot, the rule ported from Excalidraw (MIT).
 *   - `order.ts`     fractional indexing, vendored rather than depended on.
 *   - `compose.ts`   observations + op log -> a composed VIEW (never a `Snapshot`).
 *   - `layout-input.ts` that view handed to `layout()`, drawn rows carrying
 *                    `provenance.source: 'manual'` so the canvas marks them.
 *   - `promote.ts`   what happens when an agent finally observes the drawn thing.
 *   - `diff.ts`      what changed in the INTENTS; deliberately unlike `diffSnapshots`.
 *
 * NO CRDT, ON PURPOSE. Yjs, loro-crdt and automerge are all MIT and all would work,
 * and all three were rejected. They buy roughly a megabyte of WASM and a second data
 * model for a conflict rate near zero: cloudmap's manual layer is a single-writer
 * product feature — one operator annotating their own estate — where two simultaneous
 * edits of the same field of the same node are the rare case, not the design centre.
 * What a CRDT would genuinely add over last-write-wins is the movable-tree guarantee
 * (concurrent reparenting that cannot produce a cycle), and the engine already has
 * that: `../graph/containment.ts` derives the parent tree and its `breakCycles` pass
 * "cuts every cycle at its smallest id", deterministically, so any two peers that see
 * the same winning ops derive the same forest. `compose.ts` applies the same rule to
 * the reparented view. The trade accepted here is the usual one: a lost
 * concurrent edit of a single field, instead of a megabyte of runtime and a second
 * conflict model to reason about.
 *
 * @example
 * ```ts
 * import { compose, mintManualNodeId, mintOp } from '@mihari/cloudmap/manual';
 *
 * const nodeId = await mintManualNodeId('aws', '123456789012');
 * const log = [mintOp({ op: 'node.add', field: 'label', nodeId, label: 'planned cache' }, { actor: 'ana' })];
 * const view = compose(snapshot.resources, snapshot.relationships, log);
 * const { scene } = await layout(composedLayoutInput(view, snapshot.relationships, { drawnScope: { provider: 'aws', account: '123456789012' } }));
 * ```
 */
export * from './schema.js';
export * from './ops.js';
export * from './order.js';
export * from './reconcile.js';
export * from './compose.js';
export * from './layout-input.js';
export * from './promote.js';
export * from './diff.js';
