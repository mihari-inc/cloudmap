// SPDX-License-Identifier: MIT

/**
 * Writing a scene in one of the engine's export formats.
 *
 * Shared by `render` and by `import --format svg|png`, so the two commands
 * cannot disagree about which formats exist and which ones refuse to be piped
 * to a terminal.
 */
import { EXPORT_FORMATS, PNG_MAX_PIXELS, exportScene, getExporter, pngRasterPlan, svgDocumentSize } from '@mihari/cloudmap/render';
import type { ExportOptions, SceneGraph, SvgOptions } from '@mihari/cloudmap/render';

import { CliError } from './errors.js';
import { writeBytes, writeText } from './files.js';
import type { CliIo } from './io.js';
import { note } from './io.js';

/** `--format` names no registered exporter. */
export const E_RENDER_FORMAT = 'E_RENDER_FORMAT';
/** The format writes bytes and no `--out` was given. */
export const E_RENDER_BINARY_STDOUT = 'E_RENDER_BINARY_STDOUT';

/**
 * Checks `format` before anything is read or laid out.
 *
 * @param format - Value of `--format`.
 * @param out - Value of `--out`, so a binary format without one fails early.
 * @throws CliError when the format is unknown, or writes bytes with nowhere to
 * put them.
 */
export const assertExportable = (format: string, out: string | undefined): void => {
  if (!(EXPORT_FORMATS as readonly string[]).includes(format)) {
    throw new CliError(E_RENDER_FORMAT, `unknown --format "${format}"; this build knows ${EXPORT_FORMATS.join(', ')}`);
  }
  const exporter = getExporter(format);
  if (out === undefined && exporter.mediaType.startsWith('image/') && format !== 'svg') {
    throw new CliError(E_RENDER_BINARY_STDOUT, `--format ${format} writes bytes: pass -o <file>`);
  }
};

/**
 * Exports `scene` and writes it to `out`, or to stdout when `out` is undefined.
 *
 * @param format - An already-checked export format ({@link assertExportable}).
 * @param scene - The scene to write.
 * @param out - Destination file, or `undefined` for stdout.
 * @param snapshotId - `Snapshot.id` of the input, recorded in the document.
 * @param io - Where the document and the summary line go.
 */
/** Width and height a PNG announces in its IHDR chunk; `undefined` for anything else. */
const rasterSizeOf = (data: Uint8Array): { readonly width: number; readonly height: number } | undefined => {
  if (data.byteLength < 24) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

/**
 * What the `wrote …` line adds for a raster: the pixels it really has, and the
 * downscale when the scene was laid out larger than the engine's cap — a scene
 * bigger than {@link PNG_MAX_PIXELS} is fitted to it, and saying so keeps that
 * from happening silently.
 */
const rasterDetail = (scene: SceneGraph, svg: SvgOptions, data: string | Uint8Array): string => {
  const size = typeof data === 'string' ? undefined : rasterSizeOf(data);
  if (size === undefined) return '';
  const laidOut = svgDocumentSize(scene, svg);
  const { scale } = pngRasterPlan(laidOut.width, laidOut.height);
  const capped = scale < 1 ? `; downscaled to ${String(Math.round(scale * 100))}% to fit the ${String(PNG_MAX_PIXELS)} px cap` : '';
  return `, ${String(size.width)}x${String(size.height)} px${capped}`;
};

/**
 * @param svgExtra - Options the caller adds to the SVG (and to the SVG a PNG is
 * rasterised from): the `blueprint` watermark and the document title, which only
 * the caller knows. Everything else about the document stays decided here.
 */
export const writeScene = async (
  format: string,
  scene: SceneGraph,
  out: string | undefined,
  snapshotId: string | undefined,
  io: CliIo,
  svgExtra: SvgOptions = {},
): Promise<void> => {
  const metadata = snapshotId === undefined ? {} : { snapshotId };
  const svg: SvgOptions = { ...metadata, ...svgExtra };
  const options: ExportOptions = { svg, json: { ...metadata, pretty: true }, png: { svg } };
  const result = await exportScene(format, scene, options);

  if (typeof result.data === 'string') await writeText(out, result.data, io);
  else if (out === undefined) throw new CliError(E_RENDER_BINARY_STDOUT, `--format ${format} writes bytes: pass -o <file>`);
  else await writeBytes(out, result.data);

  const detail = format === 'png' ? rasterDetail(scene, svg, result.data) : '';
  if (out !== undefined) note(io, `wrote ${out} (${result.mediaType}${detail})`);
};
