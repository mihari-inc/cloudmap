// SPDX-License-Identifier: MIT
import { inflateSync } from 'node:zlib';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import { CloudmapError, isCloudmapError } from '../errors.js';
import { loadSnapshotFixture } from '../graph/testing.js';
import {
  E_PNG_TOO_LARGE,
  E_PNG_UNAVAILABLE,
  PNG_DEFAULT_BACKGROUND,
  PNG_MAX_PIXELS,
  isPngAvailable,
  pngRasterPlan,
  renderPng,
  renderPngFromSvg,
  resvgFontFile,
  svgMarkupSize,
} from './png.js';
import { BLUEPRINT_WATERMARK, COLOR_TOKENS, renderSvg } from './svg.js';
import { sceneFromSnapshot } from './testing.js';

const scene = sceneFromSnapshot(loadSnapshotFixture('aws-small'));
const PNG_MAGIC = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let available = false;

/** Raster size a PNG announces in its IHDR chunk. */
const rasterSize = (png: Uint8Array): { readonly width: number; readonly height: number } => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

const document = (width: number, height: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(width)} ${String(height)}" width="${String(width)}" height="${String(height)}">` +
  `<rect x="${String(width / 4)}" y="${String(height / 4)}" width="${String(width / 2)}" height="${String(height / 2)}" fill="var(--cm-band, #202833)"/></svg>`;

beforeAll(async () => {
  available = await isPngAvailable();
});

describe('renderPng', () => {
  it('ships exactly one OFL font next to the renderer', async () => {
    const font = await resvgFontFile();
    expect(font.endsWith('.ttf')).toBe(true);
  });

  it('renders a PNG when @resvg/resvg-js is installed', async (ctx) => {
    if (!available) ctx.skip('optionalDependency @resvg/resvg-js is not installed in this environment');
    const png = await renderPng(scene, { width: 800 });
    expect(png.slice(0, 8)).toEqual(PNG_MAGIC);
    expect(png.byteLength).toBeGreaterThan(1000);
  });

  it('renders byte-identically twice', async (ctx) => {
    if (!available) ctx.skip('optionalDependency @resvg/resvg-js is not installed in this environment');
    const [first, second] = await Promise.all([renderPng(scene, { width: 400 }), renderPng(scene, { width: 400 })]);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });

  it('refuses a width above the documented cap', async () => {
    await expect(renderPng(scene, { width: PNG_MAX_PIXELS + 1 })).rejects.toThrow(
      expect.objectContaining({ code: E_PNG_TOO_LARGE }),
    );
  });

  it('reports a typed, catchable error when resvg is absent', async () => {
    vi.resetModules();
    vi.doMock('@resvg/resvg-js', () => {
      throw new Error('Cannot find module');
    });
    const png = await import('./png.js');
    expect(await png.isPngAvailable()).toBe(false);
    // `vi.resetModules()` gives the reloaded module its own CloudmapError class,
    // so the contract checked here is the stable `code`, not the class identity.
    const error = (await png.renderPng(scene).catch((e: unknown) => e)) as { code?: string; message?: string };
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe(E_PNG_UNAVAILABLE);
    expect(error.message).toContain('@resvg/resvg-js');
    expect(isCloudmapError(new CloudmapError(E_PNG_UNAVAILABLE, 'shape check'))).toBe(true);
    vi.doUnmock('@resvg/resvg-js');
    vi.resetModules();
  });
});

describe('pngRasterPlan', () => {
  it('rasterises a document that fits the cap at its layout size', () => {
    expect(pngRasterPlan(1037, 505)).toEqual({ fitTo: { mode: 'original' }, scale: 1 });
    expect(pngRasterPlan(PNG_MAX_PIXELS, PNG_MAX_PIXELS)).toEqual({ fitTo: { mode: 'original' }, scale: 1 });
  });

  it('fits the longer side to the cap, height included, when the layout is bigger than it', () => {
    expect(pngRasterPlan(7920, 22227)).toEqual({ fitTo: { mode: 'height', value: PNG_MAX_PIXELS }, scale: PNG_MAX_PIXELS / 22227 });
    expect(pngRasterPlan(22227, 7920)).toEqual({ fitTo: { mode: 'width', value: PNG_MAX_PIXELS }, scale: PNG_MAX_PIXELS / 22227 });
  });

  it('keeps an explicit width that fits, and reports the scale it applies', () => {
    expect(pngRasterPlan(1000, 500, 800)).toEqual({ fitTo: { mode: 'width', value: 800 }, scale: 0.8 });
  });

  it('refuses an explicit width outside the cap, and one whose implied height is above it', () => {
    for (const width of [0, -1, PNG_MAX_PIXELS + 1]) {
      expect(() => pngRasterPlan(1000, 1000, width)).toThrow(expect.objectContaining({ code: E_PNG_TOO_LARGE }));
    }
    expect(() => pngRasterPlan(1000, 20_000, 4000)).toThrow(expect.objectContaining({ code: E_PNG_TOO_LARGE }));
  });

  it('rasterises as laid out when the document announces no usable size', () => {
    expect(pngRasterPlan(undefined, undefined)).toEqual({ fitTo: { mode: 'original' }, scale: 1 });
  });
});

describe('svgMarkupSize', () => {
  it('reads the width and height of the root tag', () => {
    expect(svgMarkupSize(document(120, 40))).toEqual({ width: 120, height: 40 });
  });

  it('falls back to the viewBox, and gives up on markup that is not an SVG', () => {
    expect(svgMarkupSize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 150"></svg>')).toEqual({ width: 300, height: 150 });
    expect(svgMarkupSize('not markup')).toBeUndefined();
  });
});

describe('renderPngFromSvg', () => {
  it('clamps a document taller than the cap instead of rasterising it at layout size', async (ctx) => {
    if (!available) ctx.skip('optionalDependency @resvg/resvg-js is not installed in this environment');
    const size = rasterSize(await renderPngFromSvg(document(9000, 20_000)));
    expect(size.height).toBe(PNG_MAX_PIXELS);
    expect(size.width).toBeLessThanOrEqual(PNG_MAX_PIXELS);
    expect(Math.abs(size.width / size.height - 9000 / 20_000)).toBeLessThan(0.01);
  });

  it('clamps a document wider than the cap the same way', async (ctx) => {
    if (!available) ctx.skip('optionalDependency @resvg/resvg-js is not installed in this environment');
    const size = rasterSize(await renderPngFromSvg(document(20_000, 9000)));
    expect(size.width).toBe(PNG_MAX_PIXELS);
    expect(size.height).toBeLessThanOrEqual(PNG_MAX_PIXELS);
  });

  it('paints the surface-0 literal behind the scene unless the caller names a background', async (ctx) => {
    if (!available) ctx.skip('optionalDependency @resvg/resvg-js is not installed in this environment');
    expect(PNG_DEFAULT_BACKGROUND).toBe(COLOR_TOKENS['surface-0']);
    const markup = document(64, 32);
    const [byDefault, explicit, transparent] = await Promise.all([
      renderPngFromSvg(markup),
      renderPngFromSvg(markup, { background: PNG_DEFAULT_BACKGROUND }),
      renderPngFromSvg(markup, { background: 'transparent' }),
    ]);
    expect(Buffer.from(byDefault).equals(Buffer.from(explicit))).toBe(true);
    expect(Buffer.from(byDefault).equals(Buffer.from(transparent))).toBe(false);
  });
});

/**
 * The watermark has to reach the PIXELS, not just the markup: a corner plate that
 * resvg silently drops (a missing font, a flattened token, an option the raster
 * path forgets to forward) leaves an authored blueprint indistinguishable from a
 * discovered map once it is a flat file. So these decode the raster.
 */
const rgba = (png: Uint8Array): { readonly width: number; readonly height: number; readonly data: Uint8Array } => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 8 <= png.byteLength; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.slice(at + 4, at + 8));
    if (type === 'IDAT') parts.push(png.slice(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts.map((part) => Buffer.from(part))));
  const stride = width * 4;
  const data = new Uint8Array(height * stride);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)] ?? 0;
    for (let i = 0; i < stride; i += 1) {
      const value = raw[row * (stride + 1) + 1 + i] ?? 0;
      const left = i >= 4 ? (data[row * stride + i - 4] ?? 0) : 0;
      const up = row > 0 ? (data[(row - 1) * stride + i] ?? 0) : 0;
      const upLeft = row > 0 && i >= 4 ? (data[(row - 1) * stride + i - 4] ?? 0) : 0;
      data[row * stride + i] = (value + unfilter(filter, left, up, upLeft)) & 0xff;
    }
  }
  return { width, height, data };
};

/** The PNG predictor of one byte (RFC 2083 §6); `paeth` is the only non-obvious one. */
const unfilter = (filter: number, left: number, up: number, upLeft: number): number => {
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return Math.floor((left + up) / 2);
  if (filter === 4) {
    const estimate = left + up - upLeft;
    const [dl, du, dul] = [Math.abs(estimate - left), Math.abs(estimate - up), Math.abs(estimate - upLeft)];
    return dl <= du && dl <= dul ? left : du <= dul ? up : upLeft;
  }
  return 0;
};

/** Pixels of `image` that differ from `other`, counted inside a fractional band of the raster. */
const differingPixels = (image: ReturnType<typeof rgba>, other: ReturnType<typeof rgba>, fromY: number, toY: number): number => {
  let count = 0;
  for (let row = Math.floor(image.height * fromY); row < Math.floor(image.height * toY); row += 1) {
    for (let column = 0; column < image.width; column += 1) {
      const at = row * image.width * 4 + column * 4;
      if (image.data[at] !== other.data[at] || image.data[at + 1] !== other.data[at + 1] || image.data[at + 2] !== other.data[at + 2]) count += 1;
    }
  }
  return count;
};

describe('renderPng — the blueprint watermark reaches the raster', () => {
  it('rasterises a watermark an observed export does not carry, in the bottom of the image only', async (ctx) => {
    if (!available) ctx.skip('optionalDependency @resvg/resvg-js is not installed in this environment');
    const [blueprint, observed] = await Promise.all([
      renderPng(scene, { width: 800, svg: { blueprint: true, title: 'Payments rebuild' } }),
      renderPng(scene, { width: 800, svg: { title: 'Payments rebuild' } }),
    ]);
    expect(Buffer.from(blueprint).equals(Buffer.from(observed))).toBe(false);
    const [a, b] = [rgba(blueprint), rgba(observed)];
    expect(a.width).toBe(b.width);
    expect(differingPixels(a, b, 0, 0.5)).toBe(0);
    expect(differingPixels(a, b, 0.5, 1)).toBeGreaterThan(100);
  });

  it('carries the watermark through the markup path a caller rasterises by hand', async (ctx) => {
    if (!available) ctx.skip('optionalDependency @resvg/resvg-js is not installed in this environment');
    const markup = renderSvg(scene, { blueprint: true });
    expect(markup).toContain(BLUEPRINT_WATERMARK);
    const [fromMarkup, fromScene] = await Promise.all([
      renderPngFromSvg(markup, { width: 400 }),
      renderPng(scene, { width: 400, svg: { blueprint: true } }),
    ]);
    expect(Buffer.from(fromMarkup).equals(Buffer.from(fromScene))).toBe(true);
  });
});
