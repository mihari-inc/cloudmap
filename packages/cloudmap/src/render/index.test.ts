// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import * as render from './index.js';

describe('@mihari/cloudmap/render surface', () => {
  it('exports the scene helpers, the writers and the exporter registry', () => {
    for (const name of [
      'emptyScene',
      'sceneBounds',
      'escapeXml',
      'escapeAttr',
      'escapeLabel',
      'renderSvg',
      'inlineVarFallbacks',
      'svgIconRefs',
      'renderJson',
      'sceneToJsonValue',
      'renderPng',
      'renderPngFromSvg',
      'pngRasterPlan',
      'svgMarkupSize',
      'svgDocumentSize',
      'isPngAvailable',
      'exportScene',
      'getExporter',
      'listExporters',
      'withExporter',
      'createRegistry',
    ]) {
      expect(render, name).toHaveProperty(name);
    }
  });

  it('exports the stable constants a host branches on', () => {
    expect(render.CLOUDMAP_SVG_VERSION).toBe('1.0');
    expect(render.SCENE_JSON_SCHEMA).toBe('cloudmap.scene/v1');
    expect(render.EXPORT_FORMATS).toContain('svg');
    expect(render.E_PNG_UNAVAILABLE).toBe('E_PNG_UNAVAILABLE');
    expect(render.E_FORMAT_UNKNOWN).toBe('E_FORMAT_UNKNOWN');
    expect(render.PNG_MAX_PIXELS).toBe(4096);
    expect(render.PNG_DEFAULT_BACKGROUND).toBe(render.COLOR_TOKENS['surface-0']);
  });

  it('leaks no test helper into the subpath', () => {
    expect(render).not.toHaveProperty('sceneFromSnapshot');
    expect(render).not.toHaveProperty('validateSvgMarkup');
  });
});
