// SPDX-License-Identifier: MIT

/**
 * Labels: the part of an isometric map that must NOT be isometric.
 *
 * WHY HORIZONTAL. It is tempting to lay a name onto the top face of its box - the
 * transform is right there, and text on the floor plane looks like a blueprint.
 * It is also unreadable: skewed type loses its vertical stems, the baseline runs
 * downhill, and at the sizes a map is actually read at the result is a smear.
 * Every isometric tool that got this right (Cloudcraft among them) draws the
 * geometry in projection and the type flat; naive implementations project the
 * type too. Nothing here emits a `transform`, and a test asserts that nothing
 * ever will.
 *
 * WHY THE WIDTH IS MEASURED, NOT GUESSED. A tile's screen width in isometric is
 * `(w + h) * kx * T` - wider than the flat rectangle it comes from, and different
 * for every footprint. Fitting against a character count instead of the real
 * advance widths is what put a name half outside its tile once already, so the
 * budget here is the projected rhombus and the fitting is `../metrics.ts`'s
 * {@link fitText}, the same table the PNG path rasterises with.
 *
 * WHY A LAYER OF ITS OWN. Boxes are painted back to front (`./painter.ts`), so a
 * label emitted with its own box is painted over by every nearer box. Names are
 * the one thing a reader must never lose, so they are collected and written once,
 * after the geometry - the same trick the 2D writer plays with zone labels, for
 * the same reason.
 */
import { escapeAttr, escapeXml, sanitizeLabel } from '../escape.js';
import { fitText, measureText } from '../metrics.js';
import type { Rect, SceneBand, SceneNode } from '../scene.js';
import { FONT_STACK, token } from '../tokens.js';
import type { IsoOptions, ScreenPoint } from './project.js';
import { isoConstants, isoNum, project } from './project.js';

/** Font size of a leaf label. */
export const ISO_LABEL_FONT = 11;

/** Font size of a container title. */
export const ISO_TITLE_FONT = 12;

/** Blank space kept on each side of a label inside its rhombus. */
export const ISO_LABEL_INSET = 8;

/** Height of the plate drawn behind a chipped label. */
const CHIP_HEIGHT = 15;

/** How far below the near corner a leaf label sits. */
export const ISO_LABEL_DROP = 13;

/** How far above the far corner a container title sits. */
export const ISO_TITLE_LIFT = 9;

/**
 * Code points of a name kept in the `<title>` that recovers it. 64 is the ceiling
 * `../../view/overlay-layer.ts` holds an overlay label to, and it stays under the
 * 70-character limit an accessible name is validated against.
 */
export const ISO_TITLE_MAX = 64;

/** One placed label: a horizontal text run and the space it has to fit in. */
export interface IsoLabel {
  /** Node or band the label names; emitted as `data-label-of` for a host to find. */
  readonly id: string;
  /** Already fitted and sanitised display text. */
  readonly text: string;
  /**
   * The untruncated, sanitised name - present ONLY when fitting actually shortened
   * it, so a reader can recover what the ellipsis ate. `../../view/overlay-layer.ts`
   * keeps a truncated pill's full label the same way, and for the same reason: a
   * name a box is too small to print is still the name of the thing.
   */
  readonly full?: string | undefined;
  /** Baseline anchor in screen units; the text is centred on it. */
  readonly anchor: ScreenPoint;
  /** Space the text was fitted to, in screen units. */
  readonly width: number;
  readonly font: number;
  readonly fill: string;
  /** Whether a plate is drawn behind the text, for a label that sits over a plane. */
  readonly chip: boolean;
  /** `middle` centres the run on the anchor, `start` runs it rightwards, `end` leftwards. */
  readonly align: 'middle' | 'start' | 'end';
}

/** Screen width of the rhombus a footprint projects to, minus its inset. */
const budgetOf = (rect: { readonly w: number; readonly h: number }, options: IsoOptions): number => {
  const { kx } = isoConstants(options);
  return Math.max((rect.w + rect.h) * kx * (options.tile ?? 1) - ISO_LABEL_INSET * 2, 0);
};

/** Screen x of the middle of a footprint: both kinds of label hang off this axis. */
const axisOf = (rect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }, z: number, options: IsoOptions): number =>
  project({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, z }, options)[0];

/** The display text of a host string, plus the full name when fitting shortened it. */
const fitted = (value: string, width: number, font: number, mode: 'end' | 'middle'): { readonly text: string; readonly full?: string } => {
  const full = sanitizeLabel(value);
  const text = fitText(full, width, font, mode);
  return text === full ? { text } : { text, full };
};

/**
 * The label of a leaf box: centred under the near corner of the floor it stands
 * on, where nothing else is drawn.
 *
 * @param node - The scene node; never mutated.
 * @param z - Elevation of the floor the box stands on.
 * @param options - Projection options.
 */
export const leafLabel = (node: SceneNode, z: number, options: IsoOptions): IsoLabel => {
  const width = budgetOf(node.rect, options);
  const near = project({ x: node.rect.x + node.rect.w, y: node.rect.y + node.rect.h, z }, options);
  return {
    id: node.id,
    ...fitted(node.label, width, ISO_LABEL_FONT, 'middle'),
    anchor: [axisOf(node.rect, z, options), near[1] + ISO_LABEL_DROP],
    width,
    font: ISO_LABEL_FONT,
    fill: token('text'),
    chip: false,
    align: 'middle',
  };
};

/**
 * The title of a container: centred above the FAR corner of its plane, on a chip
 * so the plane behind it cannot swallow it.
 *
 * The far corner is the apex of the rhombus, and a nested plane's apex lands
 * lower on screen than its parent's by the padding between them less the level
 * they were lifted by - so an account, its region and its VPC come out as a short
 * vertical list, in containment order, each label over its own plane. A name
 * plate on the left corner was tried instead and rendered worse: nested left
 * corners sit a bare 28 px apart horizontally, which a 12 px name overruns
 * several times over, and the titles printed through each other.
 */
export const containerTitle = (node: SceneNode, z: number, options: IsoOptions): IsoLabel => {
  const width = budgetOf(node.rect, options);
  const far = project({ x: node.rect.x, y: node.rect.y, z }, options);
  return {
    id: node.id,
    ...fitted(node.label, width, ISO_TITLE_FONT, 'end'),
    anchor: [axisOf(node.rect, z, options), far[1] - ISO_TITLE_LIFT],
    width,
    font: ISO_TITLE_FONT,
    fill: token('text-muted'),
    chip: true,
    align: 'middle',
  };
};

/**
 * The label of a zone band: on its own chip, running right from the band's RIGHT
 * corner.
 *
 * Not the far corner: a band starts at the top of its container, so its apex is a
 * few pixels from the container's own and the two labels print through each
 * other. The right corner is the one corner of a band that nothing else claims.
 *
 * WHY THE BUDGET IS THE ROOM TO THE RIGHT. This is the asymmetry the file was
 * opened to fix. The run was fitted to the band's OWN rhombus - room the band has
 * to its left - and then drawn to the right, where the plane has none, so
 * `javascript:alert(document.cookie)` measured as "fits" and printed 170 px clear
 * of the container it names. A budget has to be measured where the text is drawn:
 * here that is the gap between the band's right corner and its container's, i.e.
 * the padding the layout left around the band.
 *
 * WHY THAT BUDGET HAS A FLOOR. That padding is often a dozen pixels, and a zone
 * label cut to "e…" tells a reader nothing at all - worse than one that overhangs.
 * The floor is the band's own short-side run (`h * kx * T`, the screen length of
 * the edge the label sits on), so a name may lean past the plane by the width of
 * the very edge it is attached to, and no further.
 *
 * WHY THE DROP IS NOT STEPPED BY DEPTH. Nesting insets a band by a padding and lifts
 * it by a level at the same time, and on screen the two nearly cancel: an account's
 * eu-west-1b corner and its VPC's land 61 px apart horizontally and under a pixel
 * apart vertically, so two identical zone names clip each other's chip by about a
 * tenth. Three ways of stepping the drop by depth were measured, and every one of
 * them traded that tenth for something worse - stepping DOWN printed a zone name
 * through a leaf's, stepping UP climbed into the row the container titles occupy and
 * printed "us-east-1a" through "dr[1]" on the seeded estate, and alternating did
 * both at different depths. The margin here is a crowded one; a tenth of a chip
 * between two copies of the same word is the cheapest thing in it, and
 * `./collisions.test.ts` states that as the number this renderer is held to.
 *
 * @param plane - Footprint of the container the band is painted on, which bounds the
 *   run. The band's own when a caller has none, which leaves only the floor.
 */
export const bandLabel = (band: SceneBand, z: number, options: IsoOptions, plane: SceneBand['rect'] = band.rect): IsoLabel => {
  const { kx } = isoConstants(options);
  const tile = options.tile ?? 1;
  const right = project({ x: band.rect.x + band.rect.w, y: band.rect.y, z }, options);
  const planeRight = project({ x: plane.x + plane.w, y: plane.y, z }, options);
  const room = Math.max(planeRight[0] - right[0] - ISO_TITLE_LIFT, band.rect.h * kx * tile);
  const width = Math.max(Math.min(room, budgetOf(band.rect, options)), 0);
  return {
    id: `${band.containerId}|${band.zone}`,
    ...fitted(band.zone, width, ISO_LABEL_FONT, 'end'),
    anchor: [right[0] + ISO_TITLE_LIFT, right[1] + ISO_LABEL_DROP],
    width,
    font: ISO_LABEL_FONT,
    fill: token('text-muted'),
    chip: true,
    align: 'start',
  };
};

/** Left edge of the chip behind a run, for each of the three ways a run hangs off its anchor. */
const chipLeft = (align: IsoLabel['align'], x: number, width: number): number =>
  align === 'middle' ? x - width / 2 - 5 : align === 'end' ? x - width - 5 : x - 5;

/**
 * Screen box a placed label actually occupies, chip included.
 *
 * ONE model of where a run lands, used by the writer to size the viewBox and by
 * {@link renderOne} to draw it. They disagreed once - the viewBox assumed every
 * label was centred on its anchor, so the band label, which runs rightwards from
 * its corner, was cut off 7 px short of its own last glyph.
 */
export const isoLabelBounds = (label: IsoLabel): Rect => {
  const text = measureText(label.text, label.font);
  const pad = label.chip ? 5 : 0;
  return {
    x: chipLeft(label.align, label.anchor[0], text) + (label.chip ? 0 : 5),
    y: label.anchor[1] - label.font,
    w: text + pad * 2,
    h: label.font * 1.5,
  };
};

const renderOne = (label: IsoLabel): string => {
  const width = measureText(label.text, label.font);
  const [x, y] = label.anchor;
  const chipX = chipLeft(label.align, x, width);
  const chip = label.chip
    ? `<rect class="cm-label-chip" x="${isoNum(chipX)}" y="${isoNum(y - CHIP_HEIGHT + 4)}" width="${isoNum(width + 10)}" ` +
      `height="${String(CHIP_HEIGHT)}" rx="4" fill="${token('surface-0')}"/>`
    : '';
  // The ellipsis ate part of a host's name: keep the whole of it where a reader can
  // still get at it, exactly as `../../view/overlay-layer.ts` does for a cut pill.
  // Only when it actually was cut - an empty `<title>` on every label would make a
  // screen reader read the map twice.
  const title = label.full === undefined ? '' : `<title>${escapeXml(sanitizeLabel(label.full, ISO_TITLE_MAX))}</title>`;
  return (
    `<g class="cm-label" data-label-of="${escapeAttr(label.id)}">${chip}${title}` +
    `<text x="${isoNum(x)}" y="${isoNum(y)}" text-anchor="${label.align}" font-family="${FONT_STACK}" font-size="${String(label.font)}" fill="${label.fill}">` +
    `${escapeXml(label.text)}</text></g>`
  );
};

/**
 * The whole label layer. Empty names are dropped rather than emitted as empty
 * elements, and the layer itself disappears when a scene has no labels at all.
 */
export const renderIsoLabels = (labels: readonly IsoLabel[]): string => labels.filter((label) => label.text.length > 0).map(renderOne).join('');
