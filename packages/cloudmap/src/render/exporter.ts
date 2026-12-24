// SPDX-License-Identifier: MIT

/**
 * The `Exporter` contract and a small immutable registry. SVG, JSON, PNG, draw.io,
 * D2 and Mermaid all ship here, and a host can register its own writer.
 * Registering one returns a new registry — nothing here is ever mutated in place.
 */
import { CloudmapError } from '../errors.js';
import type { D2Options } from './d2.js';
import { D2_MEDIA_TYPE, renderD2 } from './d2.js';
import type { DrawioOptions } from './drawio.js';
import { DRAWIO_MEDIA_TYPE, renderDrawio } from './drawio.js';
import type { JsonOptions } from './json.js';
import { renderJson } from './json.js';
import type { MermaidOptions } from './mermaid.js';
import { MERMAID_MEDIA_TYPE, renderMermaid } from './mermaid.js';
import type { PngOptions } from './png.js';
import { renderPng } from './png.js';
import type { SceneGraph } from './scene.js';
import type { SvgOptions } from './svg.js';
import { renderSvg } from './svg.js';

/** No exporter is registered under that name. */
export const E_FORMAT_UNKNOWN = 'E_FORMAT_UNKNOWN';

/** Documented export formats, in the order {@link listExporters} returns them. */
export const EXPORT_FORMATS = Object.freeze(['svg', 'png', 'json', 'drawio', 'd2', 'mermaid'] as const);
/** Open union: a documented format or one a host registered. */
export type ExportFormat = (typeof EXPORT_FORMATS)[number] | (string & {});

/** Everything a caller needs to name, serve or save one export. */
export interface ExportResult {
  readonly format: ExportFormat;
  readonly mediaType: string;
  /** File extension without the dot. */
  readonly extension: string;
  readonly data: string | Uint8Array;
}

/** Per-format options, passed through to the writer that needs them. */
export interface ExportOptions {
  readonly svg?: SvgOptions | undefined;
  readonly json?: JsonOptions | undefined;
  readonly png?: PngOptions | undefined;
  readonly drawio?: DrawioOptions | undefined;
  readonly d2?: D2Options | undefined;
  readonly mermaid?: MermaidOptions | undefined;
}

/** One writer. */
export interface Exporter {
  readonly format: ExportFormat;
  readonly mediaType: string;
  readonly extension: string;
  export(scene: SceneGraph, options?: ExportOptions): Promise<ExportResult>;
}

/** Immutable format -> writer map. */
export type ExporterRegistry = ReadonlyMap<ExportFormat, Exporter>;

const result = (exporter: Exporter, data: string | Uint8Array): ExportResult => ({
  format: exporter.format,
  mediaType: exporter.mediaType,
  extension: exporter.extension,
  data,
});

const svgExporter: Exporter = Object.freeze({
  format: 'svg',
  mediaType: 'image/svg+xml',
  extension: 'svg',
  export: (scene: SceneGraph, options: ExportOptions = {}) => Promise.resolve(result(svgExporter, renderSvg(scene, options.svg ?? {}))),
});

const jsonExporter: Exporter = Object.freeze({
  format: 'json',
  mediaType: 'application/json',
  extension: 'json',
  export: (scene: SceneGraph, options: ExportOptions = {}) => Promise.resolve(result(jsonExporter, renderJson(scene, options.json ?? {}))),
});

const pngExporter: Exporter = Object.freeze({
  format: 'png',
  mediaType: 'image/png',
  extension: 'png',
  export: async (scene: SceneGraph, options: ExportOptions = {}) => result(pngExporter, await renderPng(scene, options.png ?? {})),
});

const drawioExporter: Exporter = Object.freeze({
  format: 'drawio',
  mediaType: DRAWIO_MEDIA_TYPE,
  extension: 'drawio',
  export: (scene: SceneGraph, options: ExportOptions = {}) => Promise.resolve(result(drawioExporter, renderDrawio(scene, options.drawio ?? {}))),
});

const d2Exporter: Exporter = Object.freeze({
  format: 'd2',
  mediaType: D2_MEDIA_TYPE,
  extension: 'd2',
  export: (scene: SceneGraph, options: ExportOptions = {}) => Promise.resolve(result(d2Exporter, renderD2(scene, options.d2 ?? {}))),
});

const mermaidExporter: Exporter = Object.freeze({
  format: 'mermaid',
  mediaType: MERMAID_MEDIA_TYPE,
  extension: 'mmd',
  export: (scene: SceneGraph, options: ExportOptions = {}) => Promise.resolve(result(mermaidExporter, renderMermaid(scene, options.mermaid ?? {}))),
});

/** Builds a registry from a list of writers (later entries win). */
export const createRegistry = (exporters: readonly Exporter[]): ExporterRegistry =>
  new Map(exporters.map((exporter) => [exporter.format, exporter]));

/** The writers this build ships, in {@link EXPORT_FORMATS} order. */
export const defaultExporters: ExporterRegistry = createRegistry([
  svgExporter,
  pngExporter,
  jsonExporter,
  drawioExporter,
  d2Exporter,
  mermaidExporter,
]);

/** Registry entries in {@link EXPORT_FORMATS} order, host-registered formats last. */
export const listExporters = (registry: ExporterRegistry = defaultExporters): readonly Exporter[] => {
  const documented = EXPORT_FORMATS.map((format) => registry.get(format)).filter((exporter): exporter is Exporter => exporter !== undefined);
  const extra = [...registry.values()].filter((exporter) => !(EXPORT_FORMATS as readonly string[]).includes(exporter.format));
  return [...documented, ...extra];
};

/** The writer for a format; throws {@link E_FORMAT_UNKNOWN} when none is registered. */
export const getExporter = (format: ExportFormat, registry: ExporterRegistry = defaultExporters): Exporter => {
  const exporter = registry.get(format);
  if (exporter === undefined) {
    throw new CloudmapError(E_FORMAT_UNKNOWN, `Unknown export format "${format}" (known: ${listExporters(registry).map((e) => e.format).join(', ')})`);
  }
  return exporter;
};

/** A copy of `registry` with `exporter` added or replaced; the input is untouched. */
export const withExporter = (registry: ExporterRegistry, exporter: Exporter): ExporterRegistry =>
  new Map([...registry, [exporter.format, exporter]]);

/**
 * Exports a scene in one format.
 *
 * @throws {CloudmapError} `E_FORMAT_UNKNOWN` when the format is not registered.
 */
export const exportScene = async (
  format: ExportFormat,
  scene: SceneGraph,
  options: ExportOptions = {},
  registry: ExporterRegistry = defaultExporters,
): Promise<ExportResult> => getExporter(format, registry).export(scene, options);
