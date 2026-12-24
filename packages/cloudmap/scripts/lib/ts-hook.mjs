// SPDX-License-Identifier: MIT
/**
 * Registers the resolve hook that lets `node --experimental-strip-types` run the
 * `scripts/*.mts` generators directly against the TypeScript sources, whose
 * relative imports carry `.js` extensions (NodeNext convention).
 */
import { register } from 'node:module';

register('./ts-hook-resolver.mjs', import.meta.url);
