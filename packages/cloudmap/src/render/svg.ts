// SPDX-License-Identifier: MIT

/**
 * The canonical SVG serializer: one pure function from a {@link SceneGraph} to a
 * standalone document. Structure follows the export contract — nested
 * `<g role="group" aria-label>` per container, `<rect>` planes, `<use>` against an
 * inlined `<symbol>` sheet, orthogonal `<path>` edges with confidence markers and
 * a trailing overlay layer a host fills later.
 *
 * Paint order matters as much as structure. A zone band is decoration the layout
 * engine never sees, so edges route straight across it: the band *rectangle* is
 * drawn behind its container's children, but the band *label* is drawn in its own
 * layer after the edges, on a chip in the band's own fill, so a crossing edge is
 * interrupted instead of striking the text.
 *
 * Colours are only ever `var(--cm-*, <literal>)`: a host page maps the tokens to
 * its theme, and a downloaded file still renders because of the literal fallback.
 * Output is deterministic — ids sorted, no timestamp, no host string, no random.
 * There is no script, no event handler, no external reference and no
 * `foreignObject` by construction.
 */
import { isoIconMatrix, isoIconPlacement } from '../icons/iso/policy.js';
import { PLAIN_TILE_REF } from '../icons/tier1.js';
import { buildIsoSymbolDefs, isoTileRef } from '../icons/iso/tiles.js';
import { buildSymbolDefs } from '../icons/sprite.js';
import type { IconProvider } from '../icons/provider.js';
import type { Confidence } from '../model/relationship.js';
import type { Badge } from '../model/view.js';
import { escapeAttr, escapeLabel, escapeXml, sanitizeLabel } from './escape.js';
import { FONT_STACK, badgeFillToken, badgeTextToken, statusToken, surfaceToken, token } from './tokens.js';
import type { TruncationMode } from './metrics.js';
import { ELLIPSIS, fitText, measureText } from './metrics.js';
import { isoEdgeOwners, isoEdgePoints } from './iso/connectors.js';
import type { IsoLabel } from './iso/labels.js';
import { bandLabel, containerTitle, isoLabelBounds, leafLabel, renderIsoLabels } from './iso/labels.js';
import { painterOrder } from './iso/painter.js';
import { ISO_BOX_HEIGHT, ISO_LEVEL, containerFaces, isoElevation, isoGround, renderBandPlane, renderPlaneTop, renderTileTop, tileFaces } from './iso/planes.js';
import type { IsoOptions, IsoRatio, ScreenPoint } from './iso/project.js';
import { isoBoxBounds, isoCorners, isoNum } from './iso/project.js';
import { renderWalls } from './iso/walls.js';
import type { IconRef, Rect, SceneBand, SceneEdge, SceneGraph, SceneNode } from './scene.js';
import { isDrawnNode, sceneBoundsOf, unionRect } from './scene.js';

/** SVG namespace of every document produced here. */
export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
/** Value of the `data-cloudmap` attribute: the structure contract version. */
export const CLOUDMAP_SVG_VERSION = '1.0';
/** Blank space kept around the scene bounds, in layout units. */
export const DEFAULT_PADDING = 24;
/** Side of the icon square drawn inside a leaf tile. */
export const DEFAULT_ICON_SIZE = 28;
/**
 * Text of the corner mark every blueprint export carries.
 *
 * A blueprint is a document someone AUTHORED; a map is what an agent observed.
 * Once an export leaves the product it carries no banner, no route and no chrome
 * around it, so the mark has to be burned into the document itself — otherwise a
 * drawing shown in a review is indistinguishable from the estate (ADR-15).
 */
export const BLUEPRINT_WATERMARK = 'Blueprint — not observed infrastructure';

export { COLOR_TOKENS } from './tokens.js';

/** Options of {@link renderSvg}. */
export interface SvgOptions {
  /** `Snapshot.id`, emitted as `data-snapshot` so a golden identifies its input. */
  readonly snapshotId?: string | undefined;
  /** Document `<title>` and root `aria-label`; a neutral default when omitted. */
  readonly title?: string | undefined;
  /** Icon chain used for the inlined `<symbol>` sheet; the bundled Tier-1 chain by default. */
  readonly provider?: IconProvider | undefined;
  /** Blank space around the scene bounds (default {@link DEFAULT_PADDING}). */
  readonly padding?: number | undefined;
  /** Icon square side inside a leaf tile (default {@link DEFAULT_ICON_SIZE}). */
  readonly iconSize?: number | undefined;
  /** Drops every host/time attribute (default `true`); set `false` to record a `generator`. */
  readonly deterministic?: boolean | undefined;
  /** Producer string, emitted as `data-generator` only when `deterministic` is `false`. */
  readonly generator?: string | undefined;
  /** Marks the document as an authored blueprint: burns {@link BLUEPRINT_WATERMARK} into a corner. */
  readonly blueprint?: boolean | undefined;
  /**
   * Which isometric convention an `iso` scene is drawn in (default `true`, the
   * real camera). Ignored by a `2d` scene: the PROJECTION is the scene's, never
   * the caller's - a document must not be able to disagree with the view it was
   * laid out for.
   */
  readonly isoRatio?: IsoRatio | undefined;
}

const CONFIDENCES: readonly Confidence[] = Object.freeze(['authoritative', 'inferred', 'declared'] as const);
const confidenceOf = (value: string): Confidence => (CONFIDENCES as readonly string[]).includes(value) ? (value as Confidence) : 'inferred';

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const bandKey = (band: SceneBand): string => `${band.containerId}|${band.zone}`;

/** Two decimals at most, no `-0`, no exponent: identical input gives identical text. */
const num = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

const attr = (name: string, value: string | undefined): string => (value === undefined ? '' : ` ${name}="${value}"`);
const rectAttrs = (rect: Rect): string =>
  `${attr('x', num(rect.x))}${attr('y', num(rect.y))}${attr('width', num(Math.max(rect.w, 0)))}${attr('height', num(Math.max(rect.h, 0)))}`;

/** Nodes drawn as tiles: no child node and no band of their own. */
const leafIdsOf = (scene: SceneGraph): ReadonlySet<string> => {
  const ids = new Set(scene.nodes.map((node) => node.id));
  const parents = new Set(
    scene.nodes.flatMap((node) => (node.parentId !== null && ids.has(node.parentId) ? [node.parentId] : [])),
  );
  for (const band of scene.bands) parents.add(band.containerId);
  return new Set([...ids].filter((id) => !parents.has(id)));
};

/**
 * Icon refs used by a scene, deduplicated and sorted (the `<defs>` sheet order).
 *
 * Only leaves draw a `<use>`, so only their refs are collected: inlining the
 * symbol of a container nothing references left 43 % of a Kubernetes document as
 * dead markup.
 */
export const svgIconRefs = (scene: SceneGraph): readonly IconRef[] => {
  const leaves = leafIdsOf(scene);
  return [...new Set(scene.nodes.flatMap((node) => (leaves.has(node.id) ? [node.icon] : [])))].sort(byString);
};

/**
 * Replaces every `var(--token, literal)` **in attribute position** with its
 * literal, for renderers without CSS variables.
 *
 * Attribute position only: a customer may legitimately name a resource
 * `var(--a, RENT)`, and the PNG path must not silently rewrite that label to
 * `RENT` while the SVG shows the real name.
 */
export const inlineVarFallbacks = (markup: string): string =>
  markup.replace(/="var\(\s*--[a-z0-9-]+\s*,\s*([^"()]*?)\s*\)"/g, '="$1"');

/**
 * Everything the isometric branch needs, worked out once.
 *
 * `undefined` for a `2d` scene, and that is the whole switch: every iso-only
 * decision below is `iso === undefined ? <the 2D thing> : <the iso thing>`, so a
 * flat document is written by exactly the code that wrote it before this mode
 * existed and its goldens cannot move.
 */
interface IsoContext {
  readonly options: IsoOptions;
  /** Nodes with nothing inside them: the ones drawn as a box rather than as a floor. */
  readonly leaves: ReadonlySet<string>;
  /** Elevation of a node's top face - its floor plus its height. */
  readonly topOf: (node: SceneNode) => number;
  /** Connectors bucketed by the container whose floor they run on (`''` = the ground). */
  readonly edgesByOwner: ReadonlyMap<string, readonly SceneEdge[]>;
}

interface Layers {
  readonly children: ReadonlyMap<string, readonly SceneNode[]>;
  readonly bands: ReadonlyMap<string, readonly SceneBand[]>;
  readonly byId: ReadonlyMap<string, SceneNode>;
  readonly iconSize: number;
  readonly iso: IsoContext | undefined;
}

const groupBy = <T>(items: readonly T[], key: (item: T) => string): ReadonlyMap<string, readonly T[]> => {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(key(item), [...(map.get(key(item)) ?? []), item]);
  return map;
};

/** The isometric context of a scene, or `undefined` when the scene is flat. */
const isoContextOf = (scene: SceneGraph, options: SvgOptions): IsoContext | undefined => {
  if (scene.projection !== 'iso') return undefined;
  const leaves = leafIdsOf(scene);
  const owners = isoEdgeOwners(scene);
  const byOwner = new Map<string, SceneEdge[]>();
  for (const edge of [...scene.edges].sort((a, b) => byString(a.id, b.id))) {
    const owner = owners.get(edge.id) ?? '';
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), edge]);
  }
  return {
    options: { ratio: options.isoRatio },
    leaves,
    topOf: (node) => (leaves.has(node.id) ? isoGround(node.depth) + ISO_BOX_HEIGHT : isoElevation(node.depth)),
    edgesByOwner: byOwner,
  };
};

/**
 * Sibling order. Flat scenes go out in id order, as they always have; an
 * isometric one goes out back to front, because in a projection the sequence IS
 * the depth information (`./iso/painter.ts`).
 */
const orderSiblings = (nodes: readonly SceneNode[], iso: IsoContext | undefined): readonly SceneNode[] => {
  if (iso === undefined) return nodes;
  const boxes = nodes.map((node) => ({
    id: node.id,
    rect: node.rect,
    z: iso.topOf(node),
    height: iso.leaves.has(node.id) ? ISO_BOX_HEIGHT : ISO_LEVEL,
    node,
  }));
  return painterOrder(boxes, iso.options).map((box) => box.node);
};

const layersOf = (scene: SceneGraph, iconSize: number, iso: IsoContext | undefined): Layers => {
  const ids = new Set(scene.nodes.map((node) => node.id));
  const parentKey = (node: SceneNode): string => (node.parentId !== null && ids.has(node.parentId) ? node.parentId : '');
  const sorted = [...scene.nodes].sort((a, b) => byString(a.id, b.id));
  const children = new Map([...groupBy(sorted, parentKey)].map(([key, list]) => [key, orderSiblings(list, iso)]));
  return {
    children,
    bands: groupBy([...scene.bands].sort((a, b) => byString(bandKey(a), bandKey(b))), (band) => band.containerId),
    byId: new Map(scene.nodes.map((node) => [node.id, node])),
    iconSize,
    iso,
  };
};

const ariaLabelOf = (node: SceneNode): string => {
  const name =
    node.summary === undefined
      ? `${escapeLabel(node.label)} (${escapeLabel(node.kind)})`
      : `${escapeLabel(node.label)} (${String(node.summary.count)} ${escapeLabel(node.summary.of)})`;
  // The chrome below is visual; a screen reader has to hear the same distinction.
  return isDrawnNode(node) ? `${name}, ${MANUAL_TEXT}` : name;
};

const nodeDataAttrs = (node: SceneNode): string =>
  `${attr('data-id', escapeAttr(node.id))}${attr('data-kind', escapeAttr(node.kind))}${attr('data-depth', String(node.depth))}` +
  // Emitted for a drawing only: absence is the observed case, which is every
  // document a discovery pipeline produces, and it stays byte-identical.
  `${attr('data-origin', isDrawnNode(node) ? 'drawn' : undefined)}` +
  `${attr('data-status', node.status === undefined ? undefined : escapeAttr(node.status))}` +
  `${attr('data-summary-of', node.summary === undefined ? undefined : escapeAttr(node.summary.of))}` +
  `${attr('data-summary-count', node.summary === undefined ? undefined : String(node.summary.count))}` +
  `${attr('data-instance-of', node.instanceOf === undefined ? undefined : escapeAttr(node.instanceOf))}`;

/** Blank space kept on each side of a label inside its box. */
const LABEL_INSET = 6;

/** Display form of a host string, fitted to `width` with real advance widths. */
const fitDisplay = (value: string, width: number, fontSize: number, mode: TruncationMode = 'end'): string =>
  fitText(sanitizeLabel(value), Math.max(width - LABEL_INSET * 2, 0), fontSize, mode);

/** {@link fitDisplay} then escaped: the only way a host string becomes drawn text. */
const fitLabel = (value: string, width: number, fontSize: number, mode: TruncationMode = 'end'): string =>
  escapeXml(fitDisplay(value, width, fontSize, mode));

/**
 * Chrome of a hand-added node — ADR-15's visible half. A drawn box loses the solid
 * boundary of an observation and takes the `declared` colour the manual layer
 * already mints its edges in, so one colour means "someone asserted this" across
 * the whole document, nodes and edges alike.
 *
 * The dash is deliberately coarser than the summary dash below: both boundaries
 * are dashed and a reader has to be able to tell "collapsed" from "hand-added".
 */
const MANUAL_TEXT = 'hand-added';
const MANUAL_FONT = 9;
const MANUAL_PILL_HEIGHT = 14;
const MANUAL_PILL_WIDTH = measureText(MANUAL_TEXT, MANUAL_FONT) + 10;
const MANUAL_DASH = ' stroke-dasharray="8 4"';

/** The mark, never wider than the box it marks: a narrow tile gets a narrow pill. */
const manualPillWidth = (anchor: ChromeAnchor): number => Math.max(Math.min(MANUAL_PILL_WIDTH, anchor.width - 12), MANUAL_PILL_HEIGHT);
const SUMMARY_DASH = ' stroke-dasharray="4 3"';

/** Stroke of a drawn box, whatever a status would otherwise paint on it. */
const manualStroke = (): string => token('edge-declared');

const BADGE_HEIGHT = 16;
const BADGE_FONT = 9;

/** Badges of a node: a summary tile always carries its count as the first pill. */
const badgesOf = (node: SceneNode): readonly Badge[] =>
  node.summary === undefined ? node.badges : [{ kind: 'summary', count: node.summary.count }, ...node.badges];

/**
 * Where the chrome of a node hangs: the top-right of its tile in 2D, the top-right
 * of its projected top FACE in isometric. One anchor for badges and for the
 * hand-added pill, so the two can go on packing away from the same corner without
 * either of them knowing which projection it is in.
 */
interface ChromeAnchor {
  readonly right: number;
  readonly top: number;
  /**
   * Screen width of the node's OWN drawing: the tile in 2D, the projected rhombus
   * in isometric. Chrome annotates one node, so it may never be wider than that -
   * see {@link chromeRoom}.
   */
  readonly width: number;
}

const anchorOf = (node: SceneNode, iso: IsoContext | undefined): ChromeAnchor => {
  if (iso === undefined) return { right: node.rect.x + node.rect.w, top: node.rect.y, width: node.rect.w };
  // Hung from the RIGHT CORNER of the top face and pulled back INSIDE it, not from
  // the middle of the upper-right edge.
  //
  // The edge midpoint reads as attached to the solid, which is why it was chosen -
  // but a pill run packed leftwards from the rhombus's widest point leaves the face
  // almost at once, and what it leaves into is the screen band where the box up-left
  // drops its name. That is how a count came to be printed inside "tab here nul
  // escape". Pulling the row back along the edge by its own height (`slope` is the
  // horizontal run of that edge per unit of drop, so the arithmetic holds for the
  // 2:1 convention as well as the true camera) keeps the whole run over the node's
  // own top face and walls.
  const corners = isoCorners(node.rect, iso.topOf(node), iso.options);
  const slope = (corners.right[0] - corners.top[0]) / Math.max(corners.right[1] - corners.top[1], 1);
  // A container goes the other way: OUT past its own right corner. Its rightmost
  // child sits a bare padding inside that corner, so a plane's mark pulled inwards
  // lands on the mark of the box nearest it - two "hand-added" pills, one on top of
  // the other. Outside the plane there is nothing but the parent's floor.
  //
  // And stacked by DEPTH once out there. Nesting lifts a plane by a level at the
  // same time as it insets it by a padding, and the two very nearly cancel: an
  // account's right corner and its VPC's land about three pixels apart on screen,
  // so their marks print through each other. The titles escape this because each
  // apex is centred on its own plane's axis; the marks have no axis of their own,
  // so they are stepped by containment instead - the same reading, one mark per
  // level, in containment order.
  const leaf = iso.leaves.has(node.id);
  const inset = leaf ? -BADGE_HEIGHT : BADGE_HEIGHT;
  const stack = leaf ? 0 : node.depth * (BADGE_HEIGHT + 4);
  return {
    right: corners.right[0] + inset * slope,
    top: corners.right[1] - BADGE_HEIGHT - stack,
    // The face's own SHORT span, not its widest chord. The row sits a badge height
    // off the right corner, by which point both edges of the rhombus have cut in;
    // the widest chord is the number that let a pill walk off the face and onto the
    // next box's name. Measured against the chord the row actually has (roughly
    // `(w + h) * kx * T - 2 * BADGE_HEIGHT * slope`) it is conservative by a chip or
    // so - the price is that "hand-added" reads "hand-…" on a narrow tile, with the
    // word itself on the pill's `<title>`, and no pill has left its own solid since.
    width: Math.min(corners.right[0] - corners.top[0], corners.right[0] - corners.bottom[0]),
  };
};

/**
 * Room left for one pill, walking leftwards from `right`.
 *
 * A badge annotates ONE node, so it may never be wider than that node's own
 * drawing: `../view/overlay-layer.ts` learned this the expensive way, where a pill
 * reached 394 px over a 120 px tile and buried its two neighbours. Same discipline
 * here, and in isometric it matters more, not less - a projected rhombus of a small
 * tile is narrow and its neighbours are diagonally adjacent, so an unclamped pill
 * lands squarely on the box next door.
 */
const chromeRoom = (anchor: ChromeAnchor, right: number): number =>
  Math.max(Math.min(right - (anchor.right - anchor.width), anchor.width), BADGE_HEIGHT);

/** Badge pills, packed right to left from the node's chrome anchor so two badges never overlap. */
const renderBadges = (node: SceneNode, anchor: ChromeAnchor): string => {
  // A drawn node keeps its top-right corner for the "hand-added" pill: the mark is
  // painted last and would otherwise sit on top of a badge, hiding a count or a
  // severity behind it.
  let right = anchor.right - 6 - (isDrawnNode(node) ? manualPillWidth(anchor) + 4 : 0);
  const badges = badgesOf(node).map((badge) => {
    const full = badge.count === undefined ? sanitizeLabel(badge.label ?? badge.kind, 16) : String(badge.count);
    const room = chromeRoom(anchor, right);
    // Real advance widths, the same table the labels are fitted with - a pill sized
    // by character count is how this went wrong the first time.
    const text = fitText(full, room - 10, BADGE_FONT, 'end');
    const width = Math.min(Math.max(measureText(text, BADGE_FONT) + 10, BADGE_HEIGHT), room);
    const x = right - width;
    const y = anchor.top + 4;
    right = x - 4;
    const title = text === full ? '' : `<title>${escapeXml(full)}</title>`;
    // A pill with room for nothing but the ellipsis is drawn MUTE - the dot still
    // says "there is a mark here" and the tooltip still says what it is, but a lone
    // "…" is not a word, and a lone "…" laid across a neighbour's name is the worst
    // of both: it tells the reader nothing and it costs them a name.
    const glyphs =
      text === ELLIPSIS || text === ''
        ? ''
        : `<text${attr('x', num(x + width / 2))}${attr('y', num(y + 11))} text-anchor="middle" font-family="${FONT_STACK}" font-size="${String(BADGE_FONT)}"${attr('fill', badgeTextToken(badge.severity))}>${escapeXml(text)}</text>`;
    return (
      `<g class="cm-badge"${attr('data-kind', escapeAttr(badge.kind))}${attr('data-severity', badge.severity === undefined ? undefined : escapeAttr(badge.severity))}>${title}` +
      `<rect${attr('x', num(x))}${attr('y', num(y))}${attr('width', num(width))} height="${String(BADGE_HEIGHT)}" rx="8"${attr('fill', badgeFillToken(badge.severity))}/>` +
      `${glyphs}</g>`
    );
  });
  return `<g class="cm-badges">${badges.join('')}</g>`;
};

/** Font size, baseline and left inset of a container's own title. */
const TITLE_FONT = 12;
const TITLE_BASELINE = 20;
const TITLE_X = 14;

/** Font size, baseline offset and left inset of a zone label inside its band. */
const BAND_FONT = 10;
const BAND_LABEL_BASELINE = 14;
const BAND_LABEL_X = 8;

/** The band rectangle only: drawn behind the children, its label comes later. */
const renderBand = (band: SceneBand): string =>
  `<g class="cm-band" role="group"${attr('aria-label', `Availability zone ${escapeLabel(band.zone, 64)}`)}${attr('data-zone', escapeAttr(band.zone))}>` +
  `<rect${rectAttrs(band.rect)} rx="6"${attr('fill', token('band'))}${attr('stroke', token('band-border'))} stroke-width="1" stroke-dasharray="4 4"/>` +
  `</g>`;

/** Ink row of a text run drawn at `baseline`, generously rounded. */
const inkRow = (baseline: number, fontSize: number): readonly [number, number] => [baseline - fontSize * 0.8, baseline + fontSize * 0.25];

const rowsOverlap = (a: readonly [number, number], b: readonly [number, number]): boolean => a[0] < b[1] && b[0] < a[1];

/**
 * Where a zone label starts, or `undefined` when it cannot be drawn legibly.
 *
 * A band whose top reaches into its container's title strip would print the zone
 * on the container's own name — the two share a baseline and both start at the
 * left edge. The label then moves to the right of the title; if that does not
 * fit inside the band, it is dropped rather than printed over the name, and the
 * zone stays available as the band group's `aria-label`.
 */
const bandLabelX = (band: SceneBand, container: SceneNode | undefined, baseline: number, width: number): number | undefined => {
  const left = band.rect.x + BAND_LABEL_X;
  if (container === undefined) return left;
  const title = fitDisplay(container.label, container.rect.w - TITLE_X, TITLE_FONT);
  const titleRight = container.rect.x + TITLE_X + measureText(title, TITLE_FONT);
  const clash =
    rowsOverlap(inkRow(baseline, BAND_FONT), inkRow(container.rect.y + TITLE_BASELINE, TITLE_FONT)) && left < titleRight + BAND_LABEL_X;
  if (!clash) return left;
  const shifted = titleRight + BAND_LABEL_X * 2;
  return shifted + width + 4 <= band.rect.x + band.rect.w ? shifted : undefined;
};

/**
 * The zone label, on a chip in the band's own fill. Emitted after the edge layer:
 * bands are decoration ELK never sees, so it routes edges straight through them
 * and every one of those edges used to paint over the zone name.
 */
const renderBandLabel = (band: SceneBand, container: SceneNode | undefined): string => {
  const text = fitDisplay(band.zone, band.rect.w - BAND_LABEL_X, BAND_FONT);
  const baseline = band.rect.y + BAND_LABEL_BASELINE;
  const x = bandLabelX(band, container, baseline, measureText(text, BAND_FONT));
  if (x === undefined) return '';
  const chip: Rect = { x: x - 4, y: baseline - 11, w: measureText(text, BAND_FONT) + 8, h: 14 };
  return (
    `<g class="cm-band-label"${attr('data-zone', escapeAttr(band.zone))}>` +
    `<rect class="cm-band-chip"${rectAttrs(chip)} rx="4"${attr('fill', token('band'))}/>` +
    `<text${attr('x', num(x))}${attr('y', num(baseline))} font-family="${FONT_STACK}" font-size="${String(BAND_FONT)}"${attr('fill', token('text-muted'))}>${escapeXml(text)}</text>` +
    `</g>`
  );
};

/** Stroke of a node's outline: hand-added, collapsed, or its status. */
const nodeStroke = (node: SceneNode): string =>
  isDrawnNode(node) ? manualStroke() : node.summary !== undefined && node.status === undefined ? token('summary') : statusToken(node.status);

/** The dash that goes with {@link nodeStroke}. */
const nodeDash = (node: SceneNode): string => (isDrawnNode(node) ? MANUAL_DASH : node.summary === undefined ? '' : SUMMARY_DASH);

const renderLeaf = (node: SceneNode, layers: Layers): string => {
  const { rect } = node;
  const icon = layers.iconSize;
  const drawn = isDrawnNode(node);
  return (
    `<g role="img" aria-label="${ariaLabelOf(node)}" class="${drawn ? 'cm-node cm-manual' : 'cm-node'}"${nodeDataAttrs(node)} tabindex="0">` +
    `<rect class="cm-tile"${rectAttrs(rect)} rx="8"${attr('fill', token('tile'))}` +
    `${attr('stroke', nodeStroke(node))} stroke-width="1"${nodeDash(node)}/>` +
    `<use${attr('href', `#ic-${escapeAttr(node.icon).replace(':', '-')}`)}${attr('x', num(rect.x + (rect.w - icon) / 2))}${attr('y', num(rect.y + 14))}${attr('width', num(icon))}${attr('height', num(icon))}${attr('color', token('text'))}/>` +
    `<text class="cm-label"${attr('x', num(rect.x + rect.w / 2))}${attr('y', num(rect.y + rect.h - 14))} text-anchor="middle" font-family="${FONT_STACK}" font-size="11"${attr('fill', token('text'))}>${fitLabel(node.label, rect.w, 11, 'middle')}</text>` +
    renderBadges(node, anchorOf(node, layers.iso)) +
    `</g>`
  );
};

/** Side of the icon square laid on a top face, as a share of the smaller side of the footprint. */
const ISO_ICON_SHARE = 0.55;

/**
 * The glyph on a box.
 *
 * Cloudmap's own artwork and the Kubernetes set are laid ONTO the top face with
 * one affine matrix; everything else is a billboard - the unmodified drawing,
 * upright, standing on the middle of the face. `../icons/iso/policy.ts` owns that
 * rule and says why it is a licence question before it is a drawing one.
 */
const renderIsoIcon = (node: SceneNode, z: number, size: number, iso: IsoContext): string => {
  const ref = node.icon === PLAIN_TILE_REF ? isoTileRef(node.kind) : node.icon;
  const href = `#ic-${escapeAttr(ref).replace(':', '-')}`;
  if (isoIconPlacement(ref) === 'billboard') {
    const centre = isoCorners(node.rect, z, iso.options);
    const x = (centre.left[0] + centre.right[0]) / 2 - size / 2;
    const y = (centre.top[1] + centre.bottom[1]) / 2 - size / 2;
    return `<use class="cm-icon" data-placement="billboard"${attr('href', href)}${attr('x', num(x))}${attr('y', num(y))}${attr('width', num(size))}${attr('height', num(size))}${attr('color', token('text'))}/>`;
  }
  // A square of the footprint, centred, so the decal stays square on the face
  // however oblong the box is.
  const side = Math.min(node.rect.w, node.rect.h) * ISO_ICON_SHARE;
  const square: Rect = { x: node.rect.x + (node.rect.w - side) / 2, y: node.rect.y + (node.rect.h - side) / 2, w: side, h: side };
  const glyph = 24;
  return (
    `<use class="cm-icon" data-placement="projected"${attr('href', href)} x="0" y="0" width="${String(glyph)}" height="${String(glyph)}"` +
    `${attr('transform', isoIconMatrix(square, z, glyph, iso.options))}${attr('color', token('text'))}/>`
  );
};

/** A leaf as a solid: two walls, a top face, its glyph and its badges. */
const renderIsoLeaf = (node: SceneNode, layers: Layers, iso: IsoContext): string => {
  const top = iso.topOf(node);
  const faces = tileFaces(node.depth);
  const drawn = isDrawnNode(node);
  return (
    `<g role="img" aria-label="${ariaLabelOf(node)}" class="${drawn ? 'cm-node cm-manual' : 'cm-node'}"${nodeDataAttrs(node)} tabindex="0">` +
    renderWalls(node.rect, top, ISO_BOX_HEIGHT, faces, 'cm-wall', iso.options) +
    renderTileTop(node.rect, top, faces, iso.options, nodeStroke(node), nodeDash(node)) +
    renderIsoIcon(node, top, layers.iconSize, iso) +
    renderBadges(node, anchorOf(node, iso)) +
    `</g>`
  );
};

const renderContainer = (node: SceneNode, layers: Layers, inner: string): string =>
  `<g role="group" aria-label="${ariaLabelOf(node)}" class="${isDrawnNode(node) ? 'cm-container cm-manual' : 'cm-container'}"${nodeDataAttrs(node)}>` +
  `<rect class="cm-plane"${rectAttrs(node.rect)} rx="10"${attr('fill', surfaceToken(node.depth))}` +
  `${attr('stroke', isDrawnNode(node) ? manualStroke() : statusToken(node.status))} stroke-width="1"${isDrawnNode(node) ? MANUAL_DASH : ''}/>` +
  `${(layers.bands.get(node.id) ?? []).map(renderBand).join('')}` +
  // After the bands: a band rectangle is opaque and starts at the top of its
  // container, so a title drawn first was painted out and the container lost
  // its name entirely.
  `<text class="cm-title"${attr('x', num(node.rect.x + TITLE_X))}${attr('y', num(node.rect.y + TITLE_BASELINE))} font-family="${FONT_STACK}" font-size="${String(TITLE_FONT)}"${attr('fill', token('text-muted'))}>${fitLabel(node.label, node.rect.w - TITLE_X, TITLE_FONT)}</text>` +
  `${inner}</g>`;

/**
 * A container as a slab: walls, floor, its zone bands, everything standing on it,
 * and then the connectors whose two ends live under this floor.
 *
 * WHY THE CONNECTORS COME LAST, measured rather than assumed. They were written
 * before the children first, which is what the painter's algorithm asks for - a
 * connector runs on a floor and the boxes on that floor are in front of it. The
 * rendered picture had almost no relationships left: an edge between two subnets
 * belongs to their VPC, so it was written before the subnet slabs, and those
 * slabs - which are drawn ON the VPC floor and cover most of it - painted it out.
 * A correct occlusion that deletes the information is worse than the flat
 * writer's compromise, so the connectors go on top here exactly as they do in 2D,
 * and the height they are drawn at still puts them on their own floor.
 */
const renderIsoContainer = (node: SceneNode, layers: Layers, iso: IsoContext, inner: string): string => {
  const z = isoElevation(node.depth);
  return (
    `<g role="group" aria-label="${ariaLabelOf(node)}" class="${isDrawnNode(node) ? 'cm-container cm-manual' : 'cm-container'}"${nodeDataAttrs(node)}>` +
    renderWalls(node.rect, z, ISO_LEVEL, containerFaces(node.depth), 'cm-wall', iso.options) +
    renderPlaneTop(node.rect, z, node.depth, iso.options, nodeStroke(node), isDrawnNode(node) ? MANUAL_DASH : '') +
    `${(layers.bands.get(node.id) ?? []).map((band) => renderBandPlane(band, z, iso.options)).join('')}` +
    `${inner}` +
    renderIsoEdgeLayer(node.id, layers, iso) +
    `</g>`
  );
};

const renderNode = (node: SceneNode, layers: Layers, seen: Set<string>): string => {
  if (seen.has(node.id)) return '';
  seen.add(node.id);
  const children = layers.children.get(node.id) ?? [];
  const bands = layers.bands.get(node.id) ?? [];
  const inner = (): string => children.map((child) => renderNode(child, layers, seen)).join('');
  if (layers.iso !== undefined) {
    return layers.iso.leaves.has(node.id) ? renderIsoLeaf(node, layers, layers.iso) : renderIsoContainer(node, layers, layers.iso, inner());
  }
  if (children.length === 0 && bands.length === 0) return renderLeaf(node, layers);
  return renderContainer(node, layers, inner());
};

/** Points of an edge, forced to right angles: a diagonal becomes a horizontal then a vertical run. */
const orthogonalPoints = (points: ReadonlyArray<readonly [number, number]>): ReadonlyArray<readonly [number, number]> =>
  points.reduce<Array<readonly [number, number]>>((acc, point) => {
    const previous = acc[acc.length - 1];
    if (previous === undefined) return [point];
    if (previous[0] !== point[0] && previous[1] !== point[1]) acc.push([point[0], previous[1]]);
    acc.push(point);
    return acc;
  }, []);

/** `<from> <kind> <to>`: the relationship as a screen reader hears it. */
const edgeAriaLabel = (edge: SceneEdge, byId: ReadonlyMap<string, SceneNode>): string =>
  `${escapeLabel(byId.get(edge.from)?.label ?? edge.from, 64)} ${escapeLabel(edge.kind, 32)} ${escapeLabel(byId.get(edge.to)?.label ?? edge.to, 64)}`;

const renderEdge = (edge: SceneEdge, byId: ReadonlyMap<string, SceneNode>, projected?: readonly ScreenPoint[]): string => {
  // A projected route is ALREADY orthogonal - in world space, which is the space
  // that matters. Squaring it again on screen would flatten the picture back out,
  // so `orthogonalPoints` is for the flat writer alone.
  const points = projected ?? orthogonalPoints(edge.points);
  const [head, ...tail] = points;
  if (head === undefined || tail.length === 0) return '';
  const confidence = confidenceOf(edge.confidence);
  const d = `M ${num(head[0])} ${num(head[1])}${tail.map((p) => ` L ${num(p[0])} ${num(p[1])}`).join('')}`;
  return (
    `<path class="cm-edge" role="graphics-symbol"${attr('aria-label', edgeAriaLabel(edge, byId))}` +
    `${attr('data-key', escapeAttr(edge.id))}${attr('data-kind', escapeAttr(edge.kind))}` +
    `${attr('data-confidence', confidence)}${attr('d', d)} fill="none"${attr('stroke', token(`edge-${confidence}`))} stroke-width="1.5"` +
    `${attr('marker-end', `url(#cm-arrow-${confidence})`)}/>`
  );
};

/**
 * The connectors that run on one floor: the container's own group in isometric,
 * or the ground layer (`''`) written before every root.
 *
 * Each route is projected between the floors of its two ends, so a link that
 * climbs from a region to a VPC climbs steadily along its own length instead of
 * jumping at a corner.
 */
const renderIsoEdgeLayer = (ownerId: string, layers: Layers, iso: IsoContext): string => {
  const edges = iso.edgesByOwner.get(ownerId) ?? [];
  if (edges.length === 0) return '';
  const floorOf = (id: string): number => isoGround(layers.byId.get(id)?.depth ?? 0);
  const drawn = edges
    .map((edge) => renderEdge(edge, layers.byId, isoEdgePoints(edge.points, floorOf(edge.from), floorOf(edge.to), iso.options)))
    .join('');
  return `<g class="cm-edges" role="group" aria-label="Relationships" pointer-events="none"${attr('data-floor', ownerId === '' ? 'ground' : escapeAttr(ownerId))}>${drawn}</g>`;
};

const renderMarkers = (): string =>
  CONFIDENCES.map(
    (confidence) =>
      `<marker id="cm-arrow-${confidence}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">` +
      `<path d="M 0 0 L 10 5 L 0 10 z"${attr('fill', token(`edge-${confidence}`))}/></marker>`,
  ).join('');

/**
 * The "hand-added" pill of one drawn node.
 *
 * Always the top-right corner: a container prints its own title on the left, and a
 * leaf packs its badges to the left of the pill ({@link renderBadges}), so the mark
 * never covers a badge and a badge never covers the mark.
 */
const renderManualPill = (node: SceneNode, anchor: ChromeAnchor): string => {
  const width = manualPillWidth(anchor);
  const x = anchor.right - 6 - width;
  const y = anchor.top + 4;
  const text = fitText(MANUAL_TEXT, width - 10, MANUAL_FONT, 'end');
  const title = text === MANUAL_TEXT ? '' : `<title>${MANUAL_TEXT}</title>`;
  return (
    `<g class="cm-manual-pill"${attr('data-node', escapeAttr(node.id))}>${title}` +
    `<rect${attr('x', num(x))}${attr('y', num(y))}${attr('width', num(width))} height="${String(MANUAL_PILL_HEIGHT)}" rx="7"${attr('fill', manualStroke())}/>` +
    `<text${attr('x', num(x + width / 2))}${attr('y', num(y + 10))} text-anchor="middle" font-family="${FONT_STACK}" font-size="${String(MANUAL_FONT)}"${attr('fill', token('text-on-signal'))}>${text}</text>` +
    `</g>`
  );
};

/**
 * The `cm-manual` layer: one pill per hand-added node, and nothing when a document
 * has none — an observed map renders exactly as it did before this layer existed.
 *
 * Emitted after the edges for the reason the band labels are: ELK routes straight
 * across a tile, and a connector painted over the pill would take the "someone drew
 * this" mark with it. `aria-hidden`, because {@link ariaLabelOf} already says it on
 * the node itself and a screen reader must not hear it twice.
 */
const renderManualLayer = (scene: SceneGraph, iso: IsoContext | undefined): string => {
  const drawn = [...scene.nodes].filter(isDrawnNode).sort((a, b) => byString(a.id, b.id));
  return drawn.length === 0
    ? ''
    : `<g class="cm-manual-layer" data-layer="manual" aria-hidden="true">${drawn.map((node) => renderManualPill(node, anchorOf(node, iso))).join('')}</g>`;
};

/**
 * Every label of an isometric document, written once after the geometry.
 *
 * Boxes are painted back to front, so a name emitted with its own box is painted
 * over by every nearer box. Names are the one thing a reader must never lose, so
 * they are collected here and written last - the same reason the flat writer
 * keeps its zone labels out of the node tree.
 */
const isoLabelsOf = (scene: SceneGraph, layers: Layers, iso: IsoContext): readonly IsoLabel[] => {
  const nodes = [...scene.nodes].sort((a, b) => byString(a.id, b.id));
  const labels = nodes.map((node) =>
    iso.leaves.has(node.id) ? leafLabel(node, isoGround(node.depth), iso.options) : containerTitle(node, isoElevation(node.depth), iso.options),
  );
  const bands = drawnBands(scene).map((band) => {
    const owner = layers.byId.get(band.containerId);
    return bandLabel(band, isoElevation(owner?.depth ?? 0), iso.options, owner?.rect);
  });
  return [...labels, ...bands];
};

/** Screen-space box of everything an isometric document draws, labels included. */
const isoBoundsOf = (scene: SceneGraph, layers: Layers, iso: IsoContext): Rect => {
  const nodes = scene.nodes.map((node) =>
    isoBoxBounds(node.rect, iso.topOf(node), iso.leaves.has(node.id) ? ISO_BOX_HEIGHT : ISO_LEVEL, iso.options),
  );
  const labels = isoLabelsOf(scene, layers, iso).map(isoLabelBounds);
  const edges = [...iso.edgesByOwner].flatMap(([owner, list]) =>
    list.flatMap((edge) => {
      const floorOf = (id: string): number => isoGround(layers.byId.get(id)?.depth ?? 0);
      return isoEdgePoints(edge.points, floorOf(edge.from), floorOf(edge.to), iso.options).map((point) => ({ x: point[0], y: point[1], w: 0, h: 0, owner }));
    }),
  );
  const boxes: readonly Rect[] = [...nodes, ...labels, ...edges];
  const [first, ...rest] = boxes;
  return first === undefined ? { x: 0, y: 0, w: 0, h: 0 } : rest.reduce(unionRect, first);
};

/** Font size, box height and margin of the blueprint watermark. */
const WATERMARK_FONT = 10;
const WATERMARK_HEIGHT = 18;
const WATERMARK_INSET = 8;

/**
 * The corner watermark of an authored document, drawn on a plate so it stays
 * legible over whatever the corner of the scene happens to hold.
 *
 * It is emitted OUTSIDE `#scene`, as the last child of the root: the scene layer
 * is what a viewer pans and zooms and what a host fills with overlays, so a
 * watermark inside it could be scrolled off the corner or painted over. An export
 * that can lose its mark is the defect this exists to prevent.
 */
const renderWatermark = (box: Rect): string => {
  const width = measureText(BLUEPRINT_WATERMARK, WATERMARK_FONT) + 16;
  const x = box.x + box.w - WATERMARK_INSET - width;
  const y = box.y + box.h - WATERMARK_INSET - WATERMARK_HEIGHT;
  return (
    `<g class="cm-watermark" data-layer="watermark" role="img"${attr('aria-label', BLUEPRINT_WATERMARK)}>` +
    `<rect${attr('x', num(x))}${attr('y', num(y))}${attr('width', num(width))} height="${String(WATERMARK_HEIGHT)}" rx="4"` +
    `${attr('fill', token('surface-0'))}${attr('stroke', manualStroke())} stroke-width="1"/>` +
    `<text${attr('x', num(x + width / 2))}${attr('y', num(y + 13))} text-anchor="middle" font-family="${FONT_STACK}" font-size="${String(WATERMARK_FONT)}"${attr('fill', manualStroke())}>${BLUEPRINT_WATERMARK}</text>` +
    `</g>`
  );
};

const viewBoxOf = (scene: SceneGraph, padding: number, layers: Layers): Rect => {
  // `scene.bounds` is the FLAT hull the layout produced; an isometric document
  // draws none of those coordinates, so fitting it to them would clip half the
  // picture and leave the other half in empty space.
  const raw =
    layers.iso === undefined
      ? scene.bounds.w > 0 || scene.bounds.h > 0
        ? scene.bounds
        : sceneBoundsOf(scene)
      : isoBoundsOf(scene, layers, layers.iso);
  return { x: raw.x - padding, y: raw.y - padding, w: Math.max(raw.w + padding * 2, 1), h: Math.max(raw.h + padding * 2, 1) };
};

/**
 * Intrinsic pixel size of the document {@link renderSvg} produces for `scene`:
 * the size a raster of it has to fit, before any cap is applied.
 *
 * @param scene - Layout output; never mutated.
 * @param options - The same options the document would be rendered with.
 * @returns The document `width` and `height` in layout units.
 */
export const svgDocumentSize = (scene: SceneGraph, options: SvgOptions = {}): { readonly width: number; readonly height: number } => {
  const iso = isoContextOf(scene, options);
  const box = viewBoxOf(scene, options.padding ?? DEFAULT_PADDING, layersOf(scene, options.iconSize ?? DEFAULT_ICON_SIZE, iso));
  return { width: box.w, height: box.h };
};

/**
 * The `iso:` refs an isometric document uses: the solids that stand in for a node
 * whose icon resolved to the plain tile. They are inlined next to the Tier-1
 * sheet rather than through the provider, so a flat document keeps exactly the
 * symbols it always had.
 */
const isoIconRefs = (scene: SceneGraph, iso: IsoContext): readonly IconRef[] =>
  [...new Set(scene.nodes.flatMap((node) => (iso.leaves.has(node.id) && node.icon === PLAIN_TILE_REF ? [isoTileRef(node.kind)] : [])))].sort(byString);

/** Counts a renderer without the graphics roles can still read out. */
const describeScene = (scene: SceneGraph): string =>
  `${String(scene.nodes.length)} resources, ${String(scene.edges.length)} relationships, ` +
  `${String(new Set(scene.bands.map((band) => band.zone)).size)} availability zones`;

/** Bands whose container is actually drawn, in the order their groups were emitted. */
const drawnBands = (scene: SceneGraph): readonly SceneBand[] => {
  const ids = new Set(scene.nodes.map((node) => node.id));
  return [...scene.bands].filter((band) => ids.has(band.containerId)).sort((a, b) => byString(bandKey(a), bandKey(b)));
};

/**
 * Serialises a scene as a standalone SVG document.
 *
 * @param scene - Layout output; never mutated.
 * @param options - Document metadata and rendering knobs.
 * @returns The document as one line of markup, byte-stable for equal inputs.
 */
export const renderSvg = (scene: SceneGraph, options: SvgOptions = {}): string => {
  const padding = options.padding ?? DEFAULT_PADDING;
  const iso = isoContextOf(scene, options);
  const layers = layersOf(scene, options.iconSize ?? DEFAULT_ICON_SIZE, iso);
  const box = viewBoxOf(scene, padding, layers);
  const title = escapeLabel(options.title ?? 'Cloud map', 128);
  const deterministic = options.deterministic ?? true;
  const generator = deterministic ? undefined : options.generator;
  const roots = (layers.children.get('') ?? []).map((node) => renderNode(node, layers, new Set())).join('');
  const blueprint = options.blueprint ?? false;
  // In isometric the connectors are NOT one layer: each one is written with the
  // floor it runs on, inside that container's group, at that floor's own height.
  // What is left here is the ground layer - the links whose ends share no
  // container at all.
  const groundEdges = iso === undefined ? '' : renderIsoEdgeLayer('', layers, iso);
  const flatEdges =
    iso !== undefined
      ? ''
      : `<g class="cm-edges" role="group" aria-label="Relationships" pointer-events="none">` +
        `${[...scene.edges].sort((a, b) => byString(a.id, b.id)).map((edge) => renderEdge(edge, layers.byId)).join('')}</g>`;
  const bandLabels = iso !== undefined ? '' : drawnBands(scene).map((band) => renderBandLabel(band, layers.byId.get(band.containerId))).join('');
  const isoLabels = iso === undefined ? '' : `<g class="cm-labels" data-layer="labels" aria-hidden="true">${renderIsoLabels(isoLabelsOf(scene, layers, iso))}</g>`;
  const isoDefs = iso === undefined ? '' : buildIsoSymbolDefs(isoIconRefs(scene, iso));
  return (
    `<svg xmlns="${SVG_NAMESPACE}"${attr('viewBox', `${num(box.x)} ${num(box.y)} ${num(box.w)} ${num(box.h)}`)}` +
    `${attr('width', num(box.w))}${attr('height', num(box.h))} role="graphics-document"${attr('aria-label', title)}` +
    `${attr('data-cloudmap', CLOUDMAP_SVG_VERSION)}${attr('data-projection', scene.projection === 'iso' ? 'iso' : undefined)}` +
    `${attr('data-snapshot', options.snapshotId === undefined ? undefined : escapeAttr(options.snapshotId))}` +
    `${attr('data-generator', generator === undefined ? undefined : escapeAttr(generator))}` +
    `${attr('data-blueprint', blueprint ? 'true' : undefined)}>` +
    `<title id="cm-doc-title">${title}</title><desc>${describeScene(scene)}</desc>` +
    // In isometric every leaf that fell through to the plain tile is drawn as one
    // of the solids instead, so its symbol would be inlined and never referenced.
    `<defs>${buildSymbolDefs(iso === undefined ? svgIconRefs(scene) : svgIconRefs(scene).filter((ref) => ref !== PLAIN_TILE_REF), options.provider)}${isoDefs}${renderMarkers()}</defs>` +
    `<g id="scene" class="cm-scene">${roots}${groundEdges}` +
    // `pointer-events="none"`: the edge layer is painted after the nodes, so an
    // orthogonal connector crossing a tile's centre would otherwise swallow the
    // click meant for that tile. Edges carry no interaction of their own.
    `${flatEdges}` +
    `<g class="cm-band-labels" aria-hidden="true">${bandLabels}</g>${isoLabels}` +
    `${renderManualLayer(scene, iso)}` +
    `<g class="cm-overlay" data-layer="overlay"></g></g>` +
    `${blueprint ? renderWatermark(box) : ''}` +
    `</svg>`
  );
};
