// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import {
  E_FORMAT_UNKNOWN,
  EXPORT_FORMATS,
  defaultExporters,
  exportScene,
  getExporter,
  listExporters,
  withExporter,
} from './exporter.js';
import { sceneFromSnapshot } from './testing.js';

const scene = sceneFromSnapshot(loadSnapshotFixture('mixed-declared'));

describe('exporter registry', () => {
  it('lists every documented format in a stable order', () => {
    expect(listExporters(defaultExporters).map((e) => e.format)).toEqual([...EXPORT_FORMATS]);
  });

  it('exports SVG and JSON with their media type and extension', async () => {
    const svg = await exportScene('svg', scene, { svg: { snapshotId: 'snap-1' } });
    expect(svg.mediaType).toBe('image/svg+xml');
    expect(svg.extension).toBe('svg');
    expect(String(svg.data).startsWith('<svg ')).toBe(true);
    const json = await exportScene('json', scene);
    expect(json.mediaType).toBe('application/json');
    expect(JSON.parse(String(json.data))).toBeTypeOf('object');
  });

  it('exports draw.io, D2 and Mermaid with their media type and extension', async () => {
    const drawio = await exportScene('drawio', scene, { drawio: { title: 'mixed' } });
    expect(drawio.mediaType).toBe('application/vnd.jgraph.mxfile');
    expect(drawio.extension).toBe('drawio');
    expect(String(drawio.data)).toContain('<mxfile ');
    const d2 = await exportScene('d2', scene, { d2: { title: 'mixed' } });
    expect(d2.mediaType).toBe('text/plain');
    expect(d2.extension).toBe('d2');
    expect(String(d2.data)).toContain('direction: right');
    const mermaid = await exportScene('mermaid', scene, { mermaid: { title: 'mixed' } });
    expect(mermaid.mediaType).toBe('text/plain');
    expect(mermaid.extension).toBe('mmd');
    expect(String(mermaid.data).startsWith('architecture-beta')).toBe(true);
  });

  it('rejects an unknown format with a typed error', () => {
    expect(() => getExporter('bitmap')).toThrow(expect.objectContaining({ code: E_FORMAT_UNKNOWN }));
  });

  it('accepts a plug-in writer without mutating the default registry', async () => {
    const drawio = {
      format: 'drawio' as const,
      mediaType: 'application/vnd.jgraph.mxfile',
      extension: 'drawio',
      export: async () => ({ format: 'drawio' as const, mediaType: 'application/vnd.jgraph.mxfile', extension: 'drawio', data: '<mxfile/>' }),
    };
    const extended = withExporter(defaultExporters, drawio);
    expect(String((await exportScene('drawio', scene, {}, extended)).data)).toBe('<mxfile/>');
    expect(String((await exportScene('drawio', scene)).data)).not.toBe('<mxfile/>');
    expect(getExporter('drawio', defaultExporters)).not.toBe(drawio);
    expect(defaultExporters.size).toBe(EXPORT_FORMATS.length);
  });
});
