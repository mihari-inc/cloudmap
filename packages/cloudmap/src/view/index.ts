// SPDX-License-Identifier: MIT

/**
 * `./view` — the framework-agnostic DOM viewer: it mounts the document the render
 * module produces and drives it (pan/zoom/fit, hover and select events by resource
 * id, search-and-dim, Group By through a host re-layout, host overlays).
 *
 * Browser only and ESM only: a host loads it with `await import('@mihari/cloudmap/view')`.
 * It reads no global — every document comes from the container element — and it never
 * imports `./protocol`.
 */
export { E_VIEW_MARKUP, E_VIEW_NO_DOM, NODE_SELECTOR, OVERLAY_LAYER_SELECTOR, SCENE_LAYER_ID, indexViewNodes, overlayLayerOf, parseSvgMarkup, safeHref, sceneLayerOf } from './dom.js';
export type { ViewNode } from './dom.js';
export { DEFAULT_FIT_PADDING, DEFAULT_SCALE_EXTENT, createZoomController, measureSurface } from './zoom.js';
export type { Surface, Viewport, ZoomController, ZoomOptions } from './zoom.js';
export { DIM_ATTRIBUTE, DIM_OPACITY, DIM_TRANSITION, compileSearch, dim, undim } from './search-dim.js';
export type { DimOptions, SearchInput, SearchOptions, SearchPredicate } from './search-dim.js';
export { E_VIEW_RELAYOUT_UNAVAILABLE, createGroupByController } from './groupby.js';
export type { GroupByController, GroupByControllerOptions, GroupByRequest, GroupByResult, RelayoutFn } from './groupby.js';
export {
  OVERLAY_ARC_CLASS,
  OVERLAY_BADGE_CLASS,
  OVERLAY_CELL_CLASS,
  OVERLAY_KIND_ATTRIBUTE,
  OVERLAY_LABEL_MAX,
  OVERLAY_PIN_CLASS,
  createOverlayLayer,
} from './overlay-layer.js';
export type { OverlayArc, OverlayLayer, RectsOf } from './overlay-layer.js';
export { ARC_ATTRIBUTE_MAX, paintArcs } from './overlay-arcs.js';
export { DEFAULT_MINIMAP_SIZE, MINIMAP_CLASS, MINIMAP_SCENE_CLASS, MINIMAP_VIEWPORT_CLASS, createMinimap } from './minimap.js';
export type { Minimap, MinimapOptions, ScenePoint, TransformLike } from './minimap.js';
export { REDUCED_MOTION_ATTRIBUTE, createStage } from './stage.js';
export type { Stage, StageOptions, TransformListener } from './stage.js';
export { createViewer, mountView } from './viewer.js';
export type { SearchResult, Viewer, ViewerListener, ViewerMinimapOptions, ViewerNodeEvent, ViewerOptions } from './viewer.js';
