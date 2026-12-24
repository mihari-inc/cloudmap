// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as blueprint from './index.js';

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as {
  readonly exports: Record<string, unknown>;
  readonly typesVersions: Record<string, Record<string, readonly string[]>>;
};

describe('the ./blueprint barrel', () => {
  it('exports the surface of every module of the subpath', () => {
    for (const name of ['BLUEPRINT_SCHEMA', 'BlueprintSchema', 'AnnotationSchema', 'BoxSchema', 'MAX_BLUEPRINT_RESOURCES', 'SEED_KINDS', 'slugify']) {
      expect(blueprint).toHaveProperty(name);
    }
    for (const name of ['blueprintId', 'stampBlueprintId', 'verifyBlueprintId']) expect(blueprint).toHaveProperty(name);
    for (const name of ['validateBlueprint', 'safeValidateBlueprint', 'E_BLUEPRINT_INVALID']) expect(blueprint).toHaveProperty(name);
    for (const name of ['seedBlueprint', 'seedGeometry', 'boxFromPosition']) expect(blueprint).toHaveProperty(name);
    for (const name of ['BLUEPRINT_OPS', 'E_BLUEPRINT_OP', ...blueprint.BLUEPRINT_OPS]) expect(blueprint).toHaveProperty(name);
    for (const name of ['BLUEPRINT_JSON_SCHEMA_FILE', 'buildBlueprintJsonSchema', 'renderBlueprintJsonSchema']) expect(blueprint).toHaveProperty(name);
  });

  it('re-exports nothing that would let a caller build or validate a snapshot from here', () => {
    for (const name of ['validateSnapshot', 'safeValidateSnapshot', 'computeStats', 'contentHash', 'verifySnapshotId', 'SnapshotSchema', 'SNAPSHOT_SCHEMA']) {
      expect(blueprint).not.toHaveProperty(name);
    }
  });
});

describe('the package declares the ./blueprint subpath', () => {
  it('is in the exports map with the dual shape the other subpaths use', () => {
    expect(manifest.exports['./blueprint']).toEqual({
      import: { types: './dist/blueprint.d.ts', default: './dist/blueprint.js' },
      require: { types: './dist/blueprint.d.cts', default: './dist/blueprint.cjs' },
    });
  });

  it('is reachable by a node10 TypeScript host', () => {
    expect(manifest.typesVersions['*']?.['blueprint']).toEqual(['./dist/blueprint.d.ts']);
  });

  it('publishes the JSON Schema beside the snapshot one', () => {
    expect(manifest.exports['./schema/snapshot.v1.json']).toBe('./schema/cloudmap.snapshot.v1.json');
    expect(manifest.exports['./schema/blueprint.v1.json']).toBe('./schema/cloudmap.blueprint.v1.json');
  });

  it('is an entry point of the build, so the files the exports map promises exist', () => {
    const tsup = readFileSync(fileURLToPath(new URL('../../tsup.config.ts', import.meta.url)), 'utf8');
    expect(tsup).toMatch(/blueprint:\s*'src\/blueprint\/index\.ts'/);
  });
});
