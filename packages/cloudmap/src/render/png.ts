// SPDX-License-Identifier: MIT

/**
 * PNG export through the optional `@resvg/resvg-js` peer. The dependency is an
 * `optionalDependency`: when it is missing the call fails with a typed, catchable
 * {@link E_PNG_UNAVAILABLE} error instead of crashing the host, and callers report
 * the format as unavailable (never a hard-coded version string).
 *
 * resvg knows no CSS custom properties, so the SVG is flattened through
 * `inlineVarFallbacks()` first and text is drawn with the one bundled OFL font
 * (`./fonts/`, SIL Open Font License 1.1) with `loadSystemFonts: false`, so the
 * same input renders identically on every machine.
 */
import { CloudmapError } from '../errors.js';
import type { SceneGraph } from './scene.js';
import type { SvgOptions } from './svg.js';
import { COLOR_TOKENS, inlineVarFallbacks, renderSvg } from './svg.js';

/** `@resvg/resvg-js` is not installed in this environment. */
export const E_PNG_UNAVAILABLE = 'E_PNG_UNAVAILABLE';
/** The requested raster is larger than {@link PNG_MAX_PIXELS} on one of its sides. */
export const E_PNG_TOO_LARGE = 'E_PNG_TOO_LARGE';
/** The bundled OFL font did not ship next to this module. */
export const E_PNG_FONT_MISSING = 'E_PNG_FONT_MISSING';
/** The raster rendering itself failed. */
export const E_PNG_RENDER_FAILED = 'E_PNG_RENDER_FAILED';

/** Largest raster side, in pixels (the render queue enforces the same cap). */
export const PNG_MAX_PIXELS = 4096;
/** Family name of the bundled font. */
export const PNG_FONT_FAMILY = 'Atkinson Hyperlegible';
/** File name of the bundled font (OFL 1.1, licence next to it). */
export const PNG_FONT_FILE = 'AtkinsonHyperlegible-Regular.ttf';
/**
 * Colour painted behind the scene when the caller names none: the `surface-0`
 * literal the palette is built on. A raster is a flat file with no host to map
 * the tokens, so a transparent one would read against whatever it is pasted on.
 */
export const PNG_DEFAULT_BACKGROUND: string = COLOR_TOKENS['surface-0'] ?? '#000000';

/** Options of {@link renderPng}. */
export interface PngOptions {
  /** Raster width in pixels, at most {@link PNG_MAX_PIXELS}; the scene width when omitted. */
  readonly width?: number | undefined;
  /** CSS colour painted behind the scene ({@link PNG_DEFAULT_BACKGROUND} when omitted, `'transparent'` for none). */
  readonly background?: string | undefined;
  /** Options forwarded to the SVG serializer. */
  readonly svg?: SvgOptions | undefined;
  /** Absolute path of a font file replacing the bundled one. */
  readonly fontFile?: string | undefined;
}

/** How the intrinsic size of a document is mapped onto the raster. */
export type PngFitTo = { readonly mode: 'original' } | { readonly mode: 'width' | 'height'; readonly value: number };

/** The raster a document is drawn at, and the factor its layout size is multiplied by. */
export interface PngRasterPlan {
  /** Size instruction handed to the rasteriser. */
  readonly fitTo: PngFitTo;
  /** 1 when the document is drawn as laid out, below 1 when the cap downscaled it. */
  readonly scale: number;
}

const AS_LAID_OUT: PngRasterPlan = Object.freeze({ fitTo: Object.freeze({ mode: 'original' as const }), scale: 1 });

const positive = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value) && value > 0;

/**
 * Decides the raster size of a document, applying {@link PNG_MAX_PIXELS} to **both**
 * sides: a scene laid out larger than the cap is downscaled to fit rather than
 * rasterised at its layout size, which is unbounded and driven by snapshot content.
 *
 * @param width - Intrinsic document width, `undefined` when it cannot be read.
 * @param height - Intrinsic document height, `undefined` when it cannot be read.
 * @param requested - An explicit raster width the caller asked for.
 * @returns The plan; never mutates its inputs.
 * @throws {CloudmapError} `E_PNG_TOO_LARGE` when `requested`, or the height it
 * implies at the document's aspect ratio, is outside `1..PNG_MAX_PIXELS`.
 */
export const pngRasterPlan = (width?: number, height?: number, requested?: number): PngRasterPlan => {
  if (requested !== undefined) {
    if (!positive(requested) || requested > PNG_MAX_PIXELS) {
      throw new CloudmapError(E_PNG_TOO_LARGE, `PNG width ${String(requested)} is outside 1..${PNG_MAX_PIXELS} pixels`);
    }
    const implied = positive(width) && positive(height) ? (requested * height) / width : 0;
    if (implied > PNG_MAX_PIXELS) {
      throw new CloudmapError(
        E_PNG_TOO_LARGE,
        `PNG width ${String(requested)} implies a height of ${String(Math.round(implied))} pixels, above the ${PNG_MAX_PIXELS} pixel cap`,
      );
    }
    return { fitTo: { mode: 'width', value: requested }, scale: positive(width) ? requested / width : 1 };
  }
  if (!positive(width) || !positive(height)) return AS_LAID_OUT;
  const longest = Math.max(width, height);
  if (longest <= PNG_MAX_PIXELS) return AS_LAID_OUT;
  return { fitTo: { mode: width >= height ? 'width' : 'height', value: PNG_MAX_PIXELS }, scale: PNG_MAX_PIXELS / longest };
};

const ROOT_TAG = /<svg\b[^>]*>/;
const WIDTH_ATTR = /\swidth="([^"]*)"/;
const HEIGHT_ATTR = /\sheight="([^"]*)"/;
const VIEW_BOX_ATTR = /\sviewBox="([^"]*)"/;

const lengthOf = (tag: string, pattern: RegExp): number => Number.parseFloat(pattern.exec(tag)?.[1] ?? '');

/**
 * Intrinsic pixel size of an SVG document: the root `width`/`height`, else the
 * `viewBox`, else `undefined` when the markup announces neither.
 */
export const svgMarkupSize = (markup: string): { readonly width: number; readonly height: number } | undefined => {
  const tag = ROOT_TAG.exec(markup)?.[0];
  if (tag === undefined) return undefined;
  const width = lengthOf(tag, WIDTH_ATTR);
  const height = lengthOf(tag, HEIGHT_ATTR);
  if (positive(width) && positive(height)) return { width, height };
  const [, , boxWidth, boxHeight] = (VIEW_BOX_ATTR.exec(tag)?.[1] ?? '').trim().split(/[\s,]+/).map(Number.parseFloat);
  return positive(boxWidth) && positive(boxHeight) ? { width: boxWidth, height: boxHeight } : undefined;
};

interface RasterImage {
  asPng(): Uint8Array;
}
interface ResvgModule {
  readonly Resvg: new (svg: string, options?: unknown) => { render(): RasterImage };
}

const FONT_CANDIDATES: readonly string[] = Object.freeze([`./fonts/${PNG_FONT_FILE}`, `../src/render/fonts/${PNG_FONT_FILE}`]);

/** Absolute path of the font resvg draws text with; throws {@link E_PNG_FONT_MISSING}. */
export const resvgFontFile = async (override?: string): Promise<string> => {
  if (override !== undefined) return override;
  const { access } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  for (const candidate of FONT_CANDIDATES) {
    const path = fileURLToPath(new URL(candidate, import.meta.url));
    try {
      await access(path);
      return path;
    } catch {
      continue;
    }
  }
  throw new CloudmapError(E_PNG_FONT_MISSING, `The bundled font ${PNG_FONT_FILE} was not found next to the renderer`);
};

const loadResvg = async (): Promise<ResvgModule> => {
  try {
    // `@vite-ignore`: optionalDependency, see layout/fallback-dagre.ts.
    return (await import(/* @vite-ignore */ '@resvg/resvg-js')) as unknown as ResvgModule;
  } catch (cause) {
    throw new CloudmapError(
      E_PNG_UNAVAILABLE,
      'PNG export needs the optional dependency @resvg/resvg-js; install it to enable this format',
      { cause },
    );
  }
};

/** Whether this build can write PNG (i.e. whether `@resvg/resvg-js` resolves). */
export const isPngAvailable = async (): Promise<boolean> => {
  try {
    await loadResvg();
    return true;
  } catch {
    return false;
  }
};

/**
 * Rasterises an SVG document produced by {@link renderSvg}.
 *
 * The {@link PNG_MAX_PIXELS} cap applies to both sides on every path: a document
 * larger than it is downscaled to fit ({@link pngRasterPlan}), never rasterised
 * at its layout size.
 *
 * @param markup - SVG text; CSS variables are flattened to their literal fallbacks.
 * @param options - Raster size, background and font.
 * @returns The PNG bytes.
 */
export const renderPngFromSvg = async (markup: string, options: PngOptions = {}): Promise<Uint8Array> => {
  const size = svgMarkupSize(markup);
  const plan = pngRasterPlan(size?.width, size?.height, options.width);
  const { Resvg } = await loadResvg();
  const fontFile = await resvgFontFile(options.fontFile);
  try {
    const image = new Resvg(inlineVarFallbacks(markup), {
      font: { loadSystemFonts: false, fontFiles: [fontFile], defaultFontFamily: PNG_FONT_FAMILY, sansSerifFamily: PNG_FONT_FAMILY },
      fitTo: plan.fitTo,
      background: options.background ?? PNG_DEFAULT_BACKGROUND,
      logLevel: 'off',
    }).render();
    return Uint8Array.from(image.asPng());
  } catch (cause) {
    if (cause instanceof CloudmapError) throw cause;
    throw new CloudmapError(E_PNG_RENDER_FAILED, 'resvg failed to rasterise the scene', { cause });
  }
};

/**
 * Renders a scene straight to PNG bytes.
 *
 * @param scene - Layout output; never mutated.
 * @param options - Raster size, background, font and SVG options.
 * @returns The PNG bytes.
 */
export const renderPng = async (scene: SceneGraph, options: PngOptions = {}): Promise<Uint8Array> =>
  renderPngFromSvg(renderSvg(scene, options.svg ?? {}), options);
