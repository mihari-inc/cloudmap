// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/blueprint` — the blank-canvas design document.
 *
 * `./manual` annotates an OBSERVATION: an agent pushed a snapshot, the engine computed
 * every box from it, and a human added labels, notes and pins beside it. This subpath is
 * the other half of the same design (ADR-15): a `Blueprint` is a document a human
 * AUTHORED. No agent discovered it, nothing signed it, and because there is no
 * observation underneath, it stores its own geometry.
 *
 *   - `schema.ts`      the document, and the one new shape: `Annotation` (note | frame | arrow).
 *                      `Resource` and `Relationship` are the MODEL schemas, reused verbatim.
 *   - `validate.ts`    the structural rules a per-field schema cannot state, chiefly that
 *                      geometry is TOTAL, plus the 2000-resource cap.
 *   - `identity.ts`    `blueprintId = sha256Hex(canonicalJson(doc))`, through the engine's own helpers.
 *   - `ops.ts`         eleven pure ops, document -> document, never mutating.
 *   - `seed.ts`        the ONE-WAY door in: snapshot | tfstate | tf-plan | hcl | blank.
 *   - `json-schema.ts` the committed `schema/cloudmap.blueprint.v1.json`.
 *
 * ELK RUNS ONCE, AT SEED TIME, AND NEVER AGAIN unless the user asks to auto-arrange.
 * Blueprint geometry is total — every resource has a box — so a layout pass has nothing
 * left to compute, and running one anyway would move boxes a human placed on purpose.
 * `seededFrom` is informational and one-way: it records what the author started from,
 * it is not a link, nothing re-reads it, and no function in this package turns a
 * blueprint back into a `Snapshot`.
 *
 * ZERO NEW CODE DOWNSTREAM. Containment, the resource index, the filter grammar, Group
 * By, layout, the SVG writer, the icon chain and the type registry all accept a
 * blueprint as they are, because every one of them is typed on `Resource` and a drawn
 * resource IS a `Resource`. `interop.test.ts` pushes one document through all eight.
 *
 * @example
 * ```ts
 * import { addNode, moveNode, seedBlueprint, stampBlueprintId } from '@mihari/cloudmap/blueprint';
 *
 * const doc = await seedBlueprint({ from: 'blank', name: 'Payments rebuild' });
 * const saved = await stampBlueprintId(moveNode(addNode(doc, resource, { x: 0, y: 0, w: 160, h: 80 }), resource.id, { x: 40, y: 0 }));
 * ```
 */
export * from './schema.js';
export * from './validate.js';
export * from './identity.js';
export * from './ops.js';
export * from './seed.js';
export * from './json-schema.js';
