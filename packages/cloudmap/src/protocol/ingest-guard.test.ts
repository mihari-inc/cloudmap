// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { SOURCES } from '../model/resource.js';
import type { Resource, Source } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';
import { RUN_ERROR_CODES } from './config.js';
import { EnvelopeSchema, buildEnvelope, parseEnvelope, serializeEnvelope } from './envelope.js';
import { buildProtocolJsonSchema } from './schema.js';
import {
  E_MANUAL_SOURCE_NOT_INGESTABLE,
  MANUAL_SOURCE_NOT_INGESTABLE,
  NON_INGESTABLE_SOURCES,
  assertIngestableSources,
  checkIngestableSources,
  findNonIngestableSource,
  isIngestableSource,
} from './ingest-guard.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));
const specPath = fileURLToPath(new URL('../../../../docs/protocol/snapshot-v1.md', import.meta.url));
const awsSmall = JSON.parse(readFileSync(`${fixturesDir}aws-small.json`, 'utf8')) as Snapshot;

const AGENT = 'aaaa-bbbb-cccc-dddd-eeee-ffff-gggg-hhhh';
const PUB = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const agent = { id: AGENT, version: '0.1.0', publicKey: PUB, engineVersion: '0.1.0' };

/** The fixture with the resource at `index` re-provenanced to `source` — never mutating the fixture. */
const withSource = (source: Source, index = 0): Snapshot => ({
  ...awsSmall,
  resources: awsSmall.resources.map((resource: Resource, i: number) =>
    i === index ? { ...resource, provenance: { ...resource.provenance, source } } : resource,
  ),
});

const codeOf = (thrown: unknown): string => (isCloudmapError(thrown) ? thrown.code : `not a CloudmapError: ${String(thrown)}`);

const throwsWith = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return codeOf(error);
  }
  return 'did not throw';
};

describe('the non-ingestable source vocabulary', () => {
  it('names `manual` and only `manual`', () => {
    expect([...NON_INGESTABLE_SOURCES]).toEqual(['manual']);
    expect(isIngestableSource('manual')).toBe(false);
    expect(isIngestableSource('aws-sdk')).toBe(true);
  });

  it('sits in the run-error table beside SCHEMA_INVALID and ENVELOPE_HEADER_MISMATCH', () => {
    expect(MANUAL_SOURCE_NOT_INGESTABLE).toBe('MANUAL_SOURCE_NOT_INGESTABLE');
    expect([...RUN_ERROR_CODES]).toContain('SCHEMA_INVALID');
    expect([...RUN_ERROR_CODES]).toContain('ENVELOPE_HEADER_MISMATCH');
    expect([...RUN_ERROR_CODES]).toContain(MANUAL_SOURCE_NOT_INGESTABLE);
  });
});

describe('findNonIngestableSource', () => {
  it('names the code and the exact path of the drawn row', () => {
    const rejection = findNonIngestableSource(withSource('manual', 1));
    expect(rejection?.code).toBe(MANUAL_SOURCE_NOT_INGESTABLE);
    expect(rejection?.path).toBe('resources.1.provenance.source');
    expect(rejection?.source).toBe('manual');
  });

  it('passes the same resource under every observed source', () => {
    const observed = SOURCES.filter((source) => source !== 'manual');
    expect(observed.length).toBeGreaterThan(5);
    for (const source of observed) {
      expect(checkIngestableSources(withSource(source))).toEqual({ ok: true });
    }
  });

  it('ignores bodies that carry no resources array', () => {
    expect(findNonIngestableSource(undefined)).toBeUndefined();
    expect(findNonIngestableSource({ resources: 'nope' })).toBeUndefined();
    expect(findNonIngestableSource({ resources: [null, 3, { provenance: 7 }] })).toBeUndefined();
  });

  // The guard's whole job is to stand between drawn rows and an inventory, so the one
  // input shape it must never answer with silence is a bare row list: `composedLayoutInput`
  // returns exactly that, and handing it straight to the guard is the natural mistake.
  it('scans a bare row array, because that is the shape a composed view hands a caller', () => {
    const drawn = withSource('manual', 1).resources;
    const rejection = findNonIngestableSource(drawn);
    expect(rejection?.code).toBe(MANUAL_SOURCE_NOT_INGESTABLE);
    expect(rejection?.path).toBe('resources.1.provenance.source');
    expect(() => assertIngestableSources(drawn)).toThrow(/MANUAL_SOURCE_NOT_INGESTABLE/);
    expect(checkIngestableSources(awsSmall.resources)).toEqual({ ok: true });
  });

  it('assertIngestableSources throws a CloudmapError naming the run code', () => {
    expect(throwsWith(() => assertIngestableSources(withSource('manual')))).toBe(E_MANUAL_SOURCE_NOT_INGESTABLE);
    try {
      assertIngestableSources(withSource('manual'));
    } catch (error) {
      expect((error as Error).message).toContain(MANUAL_SOURCE_NOT_INGESTABLE);
      expect((error as { cause?: { code?: string } }).cause?.code).toBe(MANUAL_SOURCE_NOT_INGESTABLE);
    }
    expect(() => assertIngestableSources(withSource('aws-sdk'))).not.toThrow();
  });
});

describe('the ingest boundary', () => {
  it('parseEnvelope refuses a hand-built body carrying one drawn resource', () => {
    const observed = buildEnvelope({ snapshot: withSource('aws-sdk', 0), agent, seq: 4, kind: 'snapshot' });
    const drawn = JSON.stringify({
      ...observed,
      resources: observed.resources.map((resource, i) =>
        i === 0 ? { ...resource, provenance: { ...resource.provenance, source: 'manual' } } : resource,
      ),
    });
    expect(throwsWith(() => parseEnvelope(drawn))).toBe(E_MANUAL_SOURCE_NOT_INGESTABLE);
  });

  it('parseEnvelope accepts the very same envelope under an observed source', () => {
    const observed = serializeEnvelope(buildEnvelope({ snapshot: withSource('aws-config', 0), agent, seq: 4, kind: 'snapshot' }));
    expect(parseEnvelope(observed).resources[0]?.provenance.source).toBe('aws-config');
  });

  it('rejects before the full schema traversal, so a garbage body still fails on the drawn row', () => {
    const garbage = JSON.stringify({ schema: 'cloudmap.snapshot/v1', resources: [{ provenance: { source: 'manual' } }] });
    expect(throwsWith(() => parseEnvelope(garbage))).toBe(E_MANUAL_SOURCE_NOT_INGESTABLE);
  });

  it('buildEnvelope refuses to wrap drawn data for a push', () => {
    expect(throwsWith(() => buildEnvelope({ snapshot: withSource('manual', 0), agent, seq: 4 }))).toBe(E_MANUAL_SOURCE_NOT_INGESTABLE);
  });
});

/** The `$defs` entry an Envelope property points at, resolved through its `$ref`. */
const envelopeItemDef = (): Record<string, unknown> => {
  const schema = buildProtocolJsonSchema() as { $defs: Record<string, Record<string, unknown>> };
  const envelope = schema.$defs['Envelope'] as { properties: Record<string, { items?: { $ref?: string } }> };
  const ref = envelope.properties['resources']?.items?.$ref ?? '';
  const name = ref.slice(ref.lastIndexOf('/') + 1);
  return schema.$defs[name] ?? {};
};

const sourceEnumOf = (def: Record<string, unknown>): readonly string[] => {
  const properties = (def['properties'] ?? {}) as Record<string, Record<string, unknown>>;
  const provenance = (properties['provenance']?.['properties'] ?? {}) as Record<string, Record<string, unknown>>;
  return (provenance['source']?.['enum'] ?? []) as readonly string[];
};

describe('the schema half of the boundary', () => {
  it('EnvelopeSchema itself refuses a drawn row, not only the guarded parseEnvelope', () => {
    const observed = buildEnvelope({ snapshot: withSource('aws-sdk', 0), agent, seq: 4, kind: 'snapshot' });
    const drawn = {
      ...observed,
      resources: observed.resources.map((resource, i) =>
        i === 0 ? { ...resource, provenance: { ...resource.provenance, source: 'manual' } } : resource,
      ),
    };
    expect(EnvelopeSchema.safeParse(drawn).success).toBe(false);
    expect(EnvelopeSchema.safeParse(observed).success).toBe(true);
  });

  it('accepts every observed source through EnvelopeSchema', () => {
    for (const source of SOURCES.filter((s) => s !== 'manual')) {
      const envelope = buildEnvelope({ snapshot: withSource(source, 0), agent, seq: 4, kind: 'snapshot' });
      expect(EnvelopeSchema.safeParse(envelope).success).toBe(true);
    }
  });

  it('keeps `manual` out of the generated wire schema, so a server validating the JSON Schema refuses it too', () => {
    expect(sourceEnumOf(envelopeItemDef())).not.toContain('manual');
    expect(sourceEnumOf(envelopeItemDef()).length).toBe(SOURCES.length - 1);
  });

  it('leaves the model half untouched: `manual` is still a Source and still validates as a Resource', () => {
    expect([...SOURCES]).toContain('manual');
    const snapshotSchema = readFileSync(fileURLToPath(new URL('../../schema/cloudmap.snapshot.v1.json', import.meta.url)), 'utf8');
    expect(snapshotSchema).toContain('"manual"');
  });
});

describe('the spec page', () => {
  const spec = readFileSync(specPath, 'utf8');

  it('documents the code in the error-code section', () => {
    expect(spec).toContain(MANUAL_SOURCE_NOT_INGESTABLE);
    const section = spec.slice(spec.indexOf('## 14. Error codes'));
    expect(section).toContain(MANUAL_SOURCE_NOT_INGESTABLE);
  });

  it('states the rule the code encodes', () => {
    expect(spec).toMatch(/observed inventory/i);
  });
});
