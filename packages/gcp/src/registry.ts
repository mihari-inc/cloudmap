// SPDX-License-Identifier: MIT

/**
 * The engine's view of a Google Cloud asset type.
 *
 * The rows themselves live in the engine (`registry/gcp-types.ts`) so that
 * `cloudmap` resolves a CAI type with no provider package installed — the same
 * rule the policies follow. This module names the kinds the layout depends on and
 * owns the lookup.
 *
 * The rows are no longer in the engine's `defaultRegistry`: a browser opening an AWS
 * map was downloading them for nothing, so they moved behind the
 * `@mihari/cloudmap/registry/gcp` subpath and an on-demand loader (`registry/lazy.ts`).
 * This package is always about Google Cloud and runs in Node, where nothing is
 * budgeted, so it takes the eager subpath and composes its own registry once.
 * `defaultRegistry.with()` returns a new frozen instance; nothing is mutated.
 */
import { defaultRegistry } from '@mihari/cloudmap';
import type { ResolvedType, TypeRegistry } from '@mihari/cloudmap';
import { GCP_TYPES } from '@mihari/cloudmap/registry/gcp';

import { PROVIDER_ID } from './cai-types.js';

/**
 * The kind a project resolves to.
 *
 * `layout/group-keys.ts` maps the `project` Group By key onto an ancestor of
 * kind `account`, so a project row that is not an `account` silently produces an
 * ungrouped render. The registry row and this constant are asserted against each
 * other in `registry.test.ts`.
 */
export const GROUP_BY_PROJECT_KIND = 'account' as const;

/** The three kinds the synthesised scope rows carry, outermost first. */
export const SCOPE_KINDS: readonly string[] = Object.freeze(['organization', 'folder', GROUP_BY_PROJECT_KIND]);

/** The engine registry plus every Google Cloud row. */
export const gcpRegistry: TypeRegistry = defaultRegistry.with(GCP_TYPES);

/**
 * Resolves a CAI asset type through {@link gcpRegistry}.
 *
 * @param assetType - `compute.googleapis.com/Instance`, verbatim.
 * @returns the resolution; never throws, unknown types come back `known: false`.
 */
export const typeInfo = (assetType: string): ResolvedType => gcpRegistry.resolve(PROVIDER_ID, assetType);
