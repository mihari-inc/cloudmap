// SPDX-License-Identifier: MIT

/**
 * Graph module: containment tree derivation, snapshot diffing, the resource
 * index and telemetry entity linking. Everything here is pure — inputs are
 * never modified and results are new objects.
 */
export * from './resource-index.js';
export * from './containment.js';
export * from './diff.js';
export * from './link-entity.js';
