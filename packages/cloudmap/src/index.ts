// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap` — root entry point: model (schemas, types, ids, kinds),
 * type registry, scene types, and the graph / scrub / filter modules.
 *
 * Everything here is pure data handling: no layout engine, no DOM, no renderer and no
 * crypto, so importing the package costs the model and the type registry and nothing
 * else. The heavier parts are separate subpaths, each its own bundle, each barrelled by
 * `src/<name>/index.ts`: `./iac`, `./layout` (plus `./layout/worker` and
 * `./layout/worker-inline`), `./render`, `./view`, `./protocol`, `./icons`, `./policy`,
 * `./otel`.
 * They are declared in `package.json` `exports` and built by `tsup.config.ts`; nothing
 * re-exports them from here, so a host never pays for a module it did not ask for.
 *
 * `./provider.js` is the one exception in spirit and not in fact: it is the
 * SDK-free `DiscoveryProvider` contract of 03-ARCHITECTURE.md §3, which the root
 * export owes both sides of the wire (§11), and it costs one structural
 * validator and no dependency at all.
 */
export { CloudmapError, isCloudmapError } from './errors.js';
export type { CloudmapErrorOptions } from './errors.js';

export * from './model/index.js';
export * from './registry/index.js';
export * from './render/scene.js';
export * from './graph/index.js';
export * from './scrub/index.js';
export * from './filter/index.js';
export * from './provider.js';

import { SNAPSHOT_SCHEMA } from './model/snapshot.js';

/** Alias of {@link SNAPSHOT_SCHEMA} (the name used in the architecture notes). */
export const SNAPSHOT_SCHEMA_ID = SNAPSHOT_SCHEMA;
