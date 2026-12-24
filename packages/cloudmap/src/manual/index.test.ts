// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as manual from './index.js';

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as {
  readonly exports: Record<string, unknown>;
  readonly typesVersions: Record<string, Record<string, readonly string[]>>;
  readonly dependencies: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
};

describe('the ./manual barrel', () => {
  it('exports the surface of every module of the layer', () => {
    for (const name of ['MANUAL_FIELDS', 'MANUAL_OPS', 'ManualOpSchema', 'parseManualOp', 'ownedField']) expect(manual).toHaveProperty(name);
    for (const name of ['uuidv7', 'manualNativeId', 'mintManualNodeId', 'mintOp', 'reviseOp', 'withdrawOp']) expect(manual).toHaveProperty(name);
    for (const name of ['generateKeyBetween', 'FIRST_ORDER_KEY', 'isOrderKey']) expect(manual).toHaveProperty(name);
    for (const name of ['reconcile', 'reconcileOp', 'effectiveOps', 'slotKey']) expect(manual).toHaveProperty(name);
    for (const name of ['compose', 'composedNode', 'composedEdge']) expect(manual).toHaveProperty(name);
    for (const name of ['planPromotions', 'applyPromotions', 'promote']) expect(manual).toHaveProperty(name);
    for (const name of ['diffManual', 'manualIntents', 'MANUAL_DIFF_KEYS']) expect(manual).toHaveProperty(name);
  });

  it('does not re-export the snapshot diff, so the two diffs can never be confused', () => {
    expect(manual).not.toHaveProperty('diffSnapshots');
    expect(manual).not.toHaveProperty('validateSnapshot');
  });
});

describe('the package declares the ./manual subpath', () => {
  it('is in the exports map with the dual shape the other subpaths use', () => {
    expect(manifest.exports['./manual']).toEqual({
      import: { types: './dist/manual.d.ts', default: './dist/manual.js' },
      require: { types: './dist/manual.d.cts', default: './dist/manual.cjs' },
    });
  });

  it('is reachable by a node10 TypeScript host', () => {
    expect(manifest.typesVersions['*']?.['manual']).toEqual(['./dist/manual.d.ts']);
  });
});

describe('no CRDT, and no dependency for what is vendored', () => {
  it('takes on none of the three CRDT runtimes the design note rejects', () => {
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies });
    for (const crdt of ['yjs', 'y-protocols', 'loro-crdt', '@automerge/automerge', 'automerge']) expect(declared).not.toContain(crdt);
  });

  it('takes on no uuid and no fractional-indexing dependency either — both are vendored in this layer', () => {
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies });
    for (const vendored of ['uuid', 'nanoid', 'ulid', 'fractional-indexing']) expect(declared).not.toContain(vendored);
  });
});
