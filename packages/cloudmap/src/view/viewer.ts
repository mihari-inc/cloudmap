// SPDX-License-Identifier: MIT

/**
 * The framework-agnostic viewer: it mounts the document the render module produces
 * into a DOM element and drives it — pan/zoom/fit, hover and select events carrying
 * resource ids, search-and-dim, Group By through a host re-layout and host overlays.
 *
 * There is no framework here and no component model: a Vue/React/Svelte wrapper is a
 * lifecycle shell around `createViewer` and `destroy`. Nothing in this module reads a
 * global — the document comes from the container — and nothing imports `./protocol`.
 */
import type { FilterContext } from '../filter/eval.js';
import type { Resource } from '../model/resource.js';
import type { GroupKey, OverlayCell } from '../model/view.js';
import type { SceneGraph } from '../render/scene.js';
import { emptyScene } from '../render/scene.js';
import type { SvgOptions } from '../render/svg.js';
import type { ViewNode } from './dom.js';
import type { GroupByResult, RelayoutFn } from './groupby.js';
import { createGroupByController } from './groupby.js';
import type { Minimap } from './minimap.js';
import { createMinimap } from './minimap.js';
import { compileSearch } from './search-dim.js';
import { REDUCED_MOTION_ATTRIBUTE, createStage } from './stage.js';
import type { Viewport } from './zoom.js';

export { REDUCED_MOTION_ATTRIBUTE } from './stage.js';

/** A hover or select notification. */
export interface ViewerNodeEvent {
  readonly type: 'hover' | 'select';
  /** The resource the node draws, `null` when the pointer left the scene or the selection was cleared. */
  readonly resourceId: string | null;
  /** The scene node id, which differs from `resourceId` for a multi-membership drawing. */
  readonly nodeId: string | null;
  readonly element: SVGGElement | null;
}

/** A hover or select listener. */
export type ViewerListener = (event: ViewerNodeEvent) => void;

/** What a search matched. */
export interface SearchResult {
  readonly query: string;
  /** Resource ids of the matching nodes, in document order and deduplicated. */
  readonly matched: readonly string[];
  /** Number of drawn nodes the query ran against. */
  readonly total: number;
}

/** Size of a minimap attached through {@link Viewer.attachMinimap}. */
export interface ViewerMinimapOptions {
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

/** Options of {@link createViewer}. */
export interface ViewerOptions {
  /** Forwarded to the SVG serializer when the viewer is given a scene. */
  readonly svg?: SvgOptions | undefined;
  /** Forces (or forbids) reduced motion; detected from the DOM and the media query otherwise. */
  readonly reducedMotion?: boolean | undefined;
  /** Scale bounds of the zoom behaviour. */
  readonly scaleExtent?: readonly [number, number] | undefined;
  /** Blank space kept around the scene by `fitToView`. */
  readonly fitPadding?: number | undefined;
  /** Overrides the measured surface; required where layout boxes are always zero. */
  readonly viewport?: (() => Viewport) | undefined;
  /** Host re-layout, required by {@link Viewer.groupBy}. */
  readonly relayout?: RelayoutFn | undefined;
  /** The resource a drawn node stands for; without it a search is a substring match. */
  readonly resolveResource?: ((resourceId: string) => Resource | undefined) | undefined;
  /** Host field hooks for the filter grammar. */
  readonly filterContext?: FilterContext | undefined;
  readonly onHover?: ViewerListener | undefined;
  readonly onSelect?: ViewerListener | undefined;
}

/** Imperative handle over one mounted viewer. */
export interface Viewer {
  /** The mounted `<svg>`; stable across scene swaps. */
  readonly element: SVGSVGElement;
  /** Whether transitions are disabled. */
  readonly reducedMotion: boolean;
  /** The scene drawn, `undefined` when the viewer was mounted from markup. */
  scene(): SceneGraph | undefined;
  /** Draws another scene, keeping the zoom, the search and the overlays. */
  setScene(scene: SceneGraph): void;
  /** Scales and centres the whole scene. */
  fitToView(): void;
  /** Multiplies the current scale. */
  zoomBy(factor: number): void;
  /** Back to the identity transform. */
  resetZoom(): void;
  /** Pans so the scene point (`x`, `y`) sits at the centre of the surface, keeping the scale. */
  centerOn(x: number, y: number): void;
  /**
   * Mounts a minimap of this viewer into `container` (same document): it follows the
   * zoom and every scene swap, a click on it centres the view, and it is destroyed
   * with the viewer.
   */
  attachMinimap(container: HTMLElement, options?: ViewerMinimapOptions): Minimap;
  /** Dims every node the query does not match, without moving anything. */
  searchAndDim(query: string): SearchResult;
  /** Undims everything. */
  clearSearch(): void;
  /** The query currently applied. */
  query(): string;
  /** Asks the host to lay the scene out under another grouping. */
  groupBy(key: GroupKey | null): Promise<GroupByResult>;
  /** The grouping currently drawn. */
  groupKey(): GroupKey | null;
  /** Paints a host overlay by resource id, without touching layout. */
  setOverlay(kind: string, cells: Readonly<Record<string, OverlayCell>>): void;
  /** Removes one overlay. */
  clearOverlay(kind: string): void;
  /** The overlay kinds currently painted. */
  overlayKinds(): readonly string[];
  /** Selects a resource, or clears the selection with `null`. */
  select(resourceId: string | null): void;
  /** The selected resource id. */
  selected(): string | null;
  /** Subscribes to an event; the returned function unsubscribes. */
  on(type: ViewerNodeEvent['type'], listener: ViewerListener): () => void;
  /** Unmounts the document and removes every listener; the handle is then inert. */
  destroy(): void;
}

const EVENT_TYPES = ['mouseover', 'mouseout', 'click', 'keydown'] as const;

/** `data-reduced-motion` on the container or an ancestor wins; the media query decides otherwise. */
const detectReducedMotion = (container: Element): boolean => {
  const flagged = container.closest(`[${REDUCED_MOTION_ATTRIBUTE}]`);
  const raw = flagged?.getAttribute(REDUCED_MOTION_ATTRIBUTE);
  if (raw !== null && raw !== undefined) return raw !== 'false';
  const view = container.ownerDocument.defaultView;
  return view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
};

/**
 * Mounts a scene (or a document the render module already produced) into `container`.
 *
 * @param container - The element the `<svg>` is appended to; it is clipped, never scrolled.
 * @param source - A `SceneGraph`, or SVG markup to mount verbatim.
 * @param options - Motion, zoom, search, Group By and event hooks.
 * @returns The imperative handle; call `destroy()` when the host unmounts.
 */
export const createViewer = (container: HTMLElement, source: SceneGraph | string, options: ViewerOptions = {}): Viewer => {
  const reducedMotion = options.reducedMotion ?? detectReducedMotion(container);
  const stage = createStage(container, source, {
    svg: options.svg,
    reducedMotion,
    scaleExtent: options.scaleExtent,
    fitPadding: options.fitPadding,
    viewport: options.viewport,
  });
  const listeners: Readonly<Record<ViewerNodeEvent['type'], Set<ViewerListener>>> = { hover: new Set(), select: new Set() };
  const view = container.ownerDocument.defaultView;
  const minimaps = new Set<Minimap>();
  let query = '';
  let destroyed = false;

  const attachMinimap = (target: HTMLElement, minimapOptions: ViewerMinimapOptions = {}): Minimap => {
    const minimap = createMinimap(target, {
      bounds: stage.bounds(),
      surface: stage.surface,
      width: minimapOptions.width,
      height: minimapOptions.height,
      onNavigate: (point) => stage.centerOn(point.x, point.y),
    });
    const off = stage.onTransform(minimap.update);
    minimaps.add(minimap);
    return {
      ...minimap,
      destroy: () => {
        off();
        minimaps.delete(minimap);
        minimap.destroy();
      },
    };
  };

  const emit = (type: ViewerNodeEvent['type'], node: ViewNode | undefined): void => {
    const event: ViewerNodeEvent = {
      type,
      resourceId: node?.resourceId ?? null,
      nodeId: node?.nodeId ?? null,
      element: node?.element ?? null,
    };
    (type === 'hover' ? options.onHover : options.onSelect)?.(event);
    for (const listener of [...listeners[type]]) listener(event);
  };

  const selectNode = (node: ViewNode | undefined): void => {
    stage.select(node?.resourceId ?? null);
    emit('select', node);
  };

  const handleEvent = (event: Event): void => {
    if (destroyed) return;
    if (event.type === 'mouseover') emit('hover', stage.nodeAt(event.target));
    else if (event.type === 'mouseout') emit('hover', undefined);
    else if (event.type === 'click') selectNode(stage.nodeAt(event.target));
    else if (view !== null && event instanceof view.KeyboardEvent && (event.key === 'Enter' || event.key === ' ')) {
      const node = stage.nodeAt(event.target);
      if (node === undefined) return;
      event.preventDefault();
      selectNode(node);
    }
  };

  for (const type of EVENT_TYPES) stage.element.addEventListener(type, handleEvent);

  const groups = createGroupByController({
    scene: () => stage.scene() ?? emptyScene(),
    apply: (next) => {
      stage.setScene(next);
    },
    relayout: options.relayout,
  });

  const search = (next: string): SearchResult => {
    query = next.trim();
    const matches = query === '' ? undefined : compileSearch(query, { resolveResource: options.resolveResource, context: options.filterContext });
    return { query, matched: stage.paint(matches), total: stage.nodes().length };
  };

  return {
    element: stage.element,
    reducedMotion,
    scene: stage.scene,
    setScene: (next) => {
      if (destroyed) return;
      stage.setScene(next);
      for (const minimap of minimaps) minimap.setBounds(stage.bounds());
    },
    fitToView: stage.fit,
    zoomBy: stage.zoomBy,
    resetZoom: stage.resetZoom,
    centerOn: stage.centerOn,
    attachMinimap: (target, minimapOptions) => {
      if (destroyed) throw new Error('attachMinimap: the viewer is destroyed');
      return attachMinimap(target, minimapOptions);
    },
    searchAndDim: (next) => (destroyed ? { query: next.trim(), matched: [], total: 0 } : search(next)),
    clearSearch: () => {
      search('');
    },
    query: () => query,
    groupBy: (key) => groups.run(key),
    groupKey: () => groups.key(),
    setOverlay: (kind, cells) => {
      if (!destroyed) stage.setOverlay(kind, cells);
    },
    clearOverlay: stage.clearOverlay,
    overlayKinds: stage.overlayKinds,
    select: (resourceId) => {
      selectNode(resourceId === null ? undefined : stage.nodes().find((node) => node.resourceId === resourceId));
    },
    selected: stage.selected,
    on: (type, listener) => {
      listeners[type].add(listener);
      return () => listeners[type].delete(listener);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const type of EVENT_TYPES) stage.element.removeEventListener(type, handleEvent);
      for (const minimap of minimaps) minimap.destroy();
      minimaps.clear();
      groups.destroy();
      stage.destroy();
      listeners.hover.clear();
      listeners.select.clear();
    },
  };
};

/** Alias of {@link createViewer} for hosts that read the architecture note. */
export const mountView = createViewer;
