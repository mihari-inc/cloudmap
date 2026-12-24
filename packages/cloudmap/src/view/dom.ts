// SPDX-License-Identifier: MIT

/**
 * DOM plumbing shared by the viewer modules: parsing a document the render module
 * produced (or a host produced), removing everything that could execute, indexing
 * the drawn nodes and reading their geometry back from the markup.
 *
 * Nothing here ever evaluates a host string: elements are built with
 * `createElementNS` and text is written with `textContent`, never `innerHTML`.
 */
import { CloudmapError } from '../errors.js';
import type { Rect } from '../render/scene.js';
import { SVG_NAMESPACE } from '../render/svg.js';

/** The markup handed to the viewer is not an SVG document. */
export const E_VIEW_MARKUP = 'E_VIEW_MARKUP';
/** The container element belongs to a document without a window (no `DOMParser`). */
export const E_VIEW_NO_DOM = 'E_VIEW_NO_DOM';

/** Groups the SVG serializer draws one scene node into. */
export const NODE_SELECTOR = '.cm-node, .cm-container';
/** Id of the group every zoom transform is applied to. */
export const SCENE_LAYER_ID = 'scene';
/** The empty group a host overlay is painted into. */
export const OVERLAY_LAYER_SELECTOR = '[data-layer="overlay"]';

/** Elements dropped from any mounted markup: they execute, fetch or style. */
const FORBIDDEN_ELEMENTS: ReadonlySet<string> = new Set(['script', 'foreignobject', 'iframe', 'image', 'style', 'animate', 'set', 'handler']);

/**
 * The links the viewer accepts: same-origin absolute paths and fragments.
 * `javascript:`, `data:` and protocol-relative URLs resolve to `undefined`.
 */
export const safeHref = (value: string): string | undefined => {
  const trimmed = value.trim();
  if (/^#[^\s<>"']*$/.test(trimmed)) return trimmed;
  return /^\/(?!\/)[^\s<>"']*$/.test(trimmed) ? trimmed : undefined;
};

const sanitizeAttributes = (element: Element): void => {
  for (const attribute of [...element.attributes]) {
    const name = attribute.name.toLowerCase();
    if (name.startsWith('on')) {
      element.removeAttribute(attribute.name);
      continue;
    }
    if (name === 'href' || name.endsWith(':href')) {
      if (safeHref(attribute.value) === undefined) element.removeAttribute(attribute.name);
    }
  }
};

const sanitizeTree = (element: Element): void => {
  sanitizeAttributes(element);
  for (const child of [...element.children]) {
    if (FORBIDDEN_ELEMENTS.has(child.localName.toLowerCase())) child.remove();
    else sanitizeTree(child);
  }
};

/**
 * Parses SVG markup into a detached element of `doc`, with every script,
 * event handler and external reference removed.
 *
 * @param markup - A standalone SVG document, typically from `renderSvg`.
 * @param doc - Document the element is created in.
 * @returns The sanitised root element; never attached to the document.
 */
export const parseSvgMarkup = (markup: string, doc: Document): SVGSVGElement => {
  const view = doc.defaultView;
  if (view === null) throw new CloudmapError(E_VIEW_NO_DOM, 'The container document has no window: the viewer needs a DOM to mount into.');
  const parsed = new view.DOMParser().parseFromString(markup, 'image/svg+xml');
  const root = parsed.documentElement;
  if (parsed.querySelector('parsererror') !== null || root.namespaceURI !== SVG_NAMESPACE || root.localName !== 'svg') {
    throw new CloudmapError(E_VIEW_MARKUP, 'The markup handed to the viewer is not a well-formed SVG document.');
  }
  const imported = doc.importNode(root, true);
  if (!(imported instanceof view.SVGSVGElement)) throw new CloudmapError(E_VIEW_MARKUP, 'The imported root is not an <svg> element.');
  sanitizeTree(imported);
  return imported;
};

const numberAttr = (element: Element, name: string): number => {
  const value = Number(element.getAttribute(name));
  return Number.isFinite(value) ? value : 0;
};

const isNodeGroup = (element: Element): boolean => element.classList.contains('cm-node') || element.classList.contains('cm-container');

/** Rectangle of the first `<rect>` drawn directly by a node group. */
const ownRect = (group: Element): Rect | undefined => {
  const rect = [...group.children].find((child) => child.localName === 'rect');
  return rect === undefined ? undefined : { x: numberAttr(rect, 'x'), y: numberAttr(rect, 'y'), w: numberAttr(rect, 'width'), h: numberAttr(rect, 'height') };
};

/** One drawn node as the viewer sees it: its element, ids, geometry and dim targets. */
export interface ViewNode {
  readonly element: SVGGElement;
  /** `data-id`: the scene node id. */
  readonly nodeId: string;
  /** `data-instance-of` when present, the node id otherwise. */
  readonly resourceId: string;
  readonly container: boolean;
  readonly rect: Rect | undefined;
  /**
   * Elements a dim is applied to. A container dims its own chrome only, so a
   * matching descendant is never dimmed by its ancestor's opacity.
   */
  readonly dimTargets: readonly SVGElement[];
  /** Lower-cased haystack for the text fallback of the search. */
  readonly text: string;
}

const dimTargetsOf = (group: SVGGElement, container: boolean): readonly SVGElement[] =>
  container ? [...group.querySelectorAll<SVGElement>(':scope > *')].filter((child) => !isNodeGroup(child)) : [group];

const viewNode = (group: SVGGElement): ViewNode => {
  const nodeId = group.getAttribute('data-id') ?? '';
  const container = group.classList.contains('cm-container');
  return {
    element: group,
    nodeId,
    resourceId: group.getAttribute('data-instance-of') ?? nodeId,
    container,
    rect: ownRect(group),
    dimTargets: dimTargetsOf(group, container),
    text: [nodeId, group.getAttribute('data-kind') ?? '', group.getAttribute('aria-label') ?? ''].join(' ').toLowerCase(),
  };
};

/** Every drawn node of a mounted document, in document order. */
export const indexViewNodes = (root: SVGSVGElement): readonly ViewNode[] =>
  [...root.querySelectorAll<SVGGElement>(NODE_SELECTOR)].filter((group) => group.hasAttribute('data-id')).map(viewNode);

/** The group every zoom transform is applied to; the whole document when the id is absent. */
export const sceneLayerOf = (root: SVGSVGElement): SVGGElement => {
  const existing = root.querySelector<SVGGElement>(`#${SCENE_LAYER_ID}`);
  if (existing !== null) return existing;
  const layer = root.ownerDocument.createElementNS(SVG_NAMESPACE, 'g');
  layer.id = SCENE_LAYER_ID;
  layer.append(...root.childNodes);
  root.append(layer);
  return layer;
};

/** The overlay group of a mounted document, created inside the scene layer when missing. */
export const overlayLayerOf = (root: SVGSVGElement): SVGGElement => {
  const existing = root.querySelector<SVGGElement>(OVERLAY_LAYER_SELECTOR);
  if (existing !== null) return existing;
  const layer = root.ownerDocument.createElementNS(SVG_NAMESPACE, 'g');
  layer.setAttribute('class', 'cm-overlay');
  layer.setAttribute('data-layer', 'overlay');
  sceneLayerOf(root).append(layer);
  return layer;
};
