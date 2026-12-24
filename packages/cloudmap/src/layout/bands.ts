// SPDX-License-Identifier: MIT

/**
 * Availability-zone bands: the rectangles drawn under the children of a
 * partitioned container, one per zone.
 *
 * A band is pure decoration - ELK never sees it - so it is only ever as true as
 * the layout underneath. `partitioning.activate` is honoured by elkjs only on the
 * graph its layered algorithm is run on, so the option set on a nested container
 * can be silently ignored and the zones come out interleaved down one layer. The
 * bounding box of each zone then overlaps its neighbour and encloses subnets of
 * the other zone: the picture asserts a zone membership the model never stated.
 *
 * {@link lyingBandContainers} is the guard. Every band a scene emits has been
 * through it; a container that fails is drawn without bands, because an unbanded
 * column is honest and a mislabelled band is not.
 */
import type { Rect, SceneBand } from '../render/scene.js';

/** Padding drawn around the children of one zone band. */
export const BAND_PADDING = 12;

/**
 * Headroom kept above the children of a band, on top of {@link BAND_PADDING}.
 * The renderer writes the zone name inside the band's top edge and children are
 * painted after the band, so a plain 12 px inset let a child cover the label.
 */
export const BAND_LABEL_GUTTER = 22;

/** One zoned child of a partitioned container - all a band is built from. */
export interface BandChild {
  readonly id: string;
  readonly containerId: string;
  readonly zone: string;
  readonly rect: Rect;
}

/** `true` when the two rectangles share any area at all. */
export const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const bandRect = (children: readonly Rect[], container: Rect): Rect => {
  const minX = Math.min(...children.map((r) => r.x)) - BAND_PADDING;
  const minY = Math.min(...children.map((r) => r.y)) - BAND_LABEL_GUTTER;
  const maxX = Math.max(...children.map((r) => r.x + r.w)) + BAND_PADDING;
  const maxY = Math.max(...children.map((r) => r.y + r.h)) + BAND_PADDING;
  const x = Math.max(minX, container.x);
  const y = Math.max(minY, container.y);
  return {
    x,
    y,
    w: Math.min(maxX, container.x + container.w) - x,
    h: Math.min(maxY, container.y + container.h) - y,
  };
};

/** The zoned children of `containers`, paired with the rectangles a layout gave them. */
export const bandChildrenOf = (
  nodes: readonly { readonly id: string; readonly parentId: string | null; readonly zone?: string }[],
  rects: ReadonlyMap<string, Rect>,
  containers: readonly string[],
): readonly BandChild[] => {
  const wanted = new Set(containers);
  return nodes.flatMap((node) => {
    const rect = rects.get(node.id);
    if (node.zone === undefined || node.parentId === null || !wanted.has(node.parentId) || rect === undefined) return [];
    return [{ id: node.id, containerId: node.parentId, zone: node.zone, rect }];
  });
};

/** One band per zone per container, sorted by container then zone. */
export const buildBands = (
  children: readonly BandChild[],
  containerRects: ReadonlyMap<string, Rect>,
  containers: readonly string[],
): readonly SceneBand[] =>
  [...containers].sort().flatMap((containerId) => {
    const container = containerRects.get(containerId);
    if (container === undefined) return [];
    const own = children.filter((c) => c.containerId === containerId);
    return [...new Set(own.map((c) => c.zone))].sort().flatMap((zone) => {
      const rects = own.filter((c) => c.zone === zone).map((c) => c.rect);
      return rects.length === 0 ? [] : [{ containerId, zone, rect: bandRect(rects, container) }];
    });
  });

const bandLies = (band: SceneBand, siblings: readonly SceneBand[], children: readonly BandChild[]): boolean =>
  siblings.some((other) => other !== band && other.containerId === band.containerId && intersects(band.rect, other.rect)) ||
  children.some((child) => child.containerId === band.containerId && child.zone !== band.zone && intersects(band.rect, child.rect));

/**
 * Containers whose bands would assert something the model never said: two bands
 * of the same container sharing area, or a band covering a child of another zone.
 * Sorted, so the caller's decisions are deterministic.
 */
export const lyingBandContainers = (bands: readonly SceneBand[], children: readonly BandChild[]): readonly string[] =>
  [...new Set(bands.filter((band) => bandLies(band, bands, children)).map((band) => band.containerId))].sort();

/** The bands of `containers` that survive {@link lyingBandContainers}. */
export const honestBands = (
  children: readonly BandChild[],
  containerRects: ReadonlyMap<string, Rect>,
  containers: readonly string[],
): readonly SceneBand[] => {
  const bands = buildBands(children, containerRects, containers);
  const lying = new Set(lyingBandContainers(bands, children));
  return bands.filter((band) => !lying.has(band.containerId));
};

/**
 * `true` when the bands `containers` would get from this layout assert something
 * the model never said. The pipeline's gate: a `true` here is what turns the
 * documented partition fallback from opt-in into the default for that run.
 */
export const bandsWouldLie = (
  nodes: readonly { readonly id: string; readonly parentId: string | null; readonly zone?: string }[],
  rects: ReadonlyMap<string, Rect>,
  containers: readonly string[],
): boolean => {
  const children = bandChildrenOf(nodes, rects, containers);
  return lyingBandContainers(buildBands(children, rects, containers), children).length > 0;
};
