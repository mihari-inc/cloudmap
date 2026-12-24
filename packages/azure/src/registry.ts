// SPDX-License-Identifier: MIT

/**
 * The engine's view of an ARM type, with the Azure rows in hand.
 *
 * The rows live in the engine (`registry/azure-types.ts`) so a snapshot resolves the
 * same way with or without this package installed — but they are no longer part of the
 * engine's `defaultRegistry`: a browser opening an AWS map was downloading them for
 * nothing, so they moved behind the `@mihari/cloudmap/registry/azure` subpath and an
 * on-demand loader (`registry/lazy.ts`).
 *
 * This package is the one place that is ALWAYS about Azure, and it runs in Node where
 * nothing is budgeted, so it takes the eager subpath and composes its own registry once.
 * `defaultRegistry.with()` returns a new frozen instance; nothing is mutated.
 */
import { defaultRegistry } from '@mihari/cloudmap';
import type { ResolvedType, TypeRegistry } from '@mihari/cloudmap';
import { AZURE_TYPES } from '@mihari/cloudmap/registry/azure';

/** The engine registry plus every Azure row. */
export const azureRegistry: TypeRegistry = defaultRegistry.with(AZURE_TYPES);

/**
 * Resolves an ARM type through {@link azureRegistry}.
 *
 * @param type - the lower-cased ARM type as Azure Resource Graph returns it.
 * @returns the resolution; never throws, unknown types come back `known: false`.
 */
export const typeInfo = (type: string): ResolvedType => azureRegistry.resolve('azure', type);
