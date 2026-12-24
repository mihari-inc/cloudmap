// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/render` — the SceneGraph types and the writers that turn a
 * scene into a document: SVG (canonical), PNG (optional resvg), JSON, draw.io,
 * D2 and Mermaid, behind one {@link Exporter} contract.
 */
export { EMPTY_RECT, childrenOf, emptyScene, isDrawnNode, resourceIdOf, sceneBounds, sceneBoundsOf, sceneNodeById, unionRect } from './scene.js';
export type { IconRef, NodeOrigin, Rect, SceneBand, SceneEdge, SceneGraph, SceneNode } from './scene.js';

export { MAX_LABEL_LENGTH, escapeAttr, escapeLabel, escapeXml, sanitizeLabel, stripUnsafe } from './escape.js';

export { ADVANCE_EM, DEFAULT_ADVANCE_EM, ELLIPSIS, advanceEm, fitText, measureText } from './metrics.js';
export type { TruncationMode } from './metrics.js';

export {
  BLUEPRINT_WATERMARK,
  CLOUDMAP_SVG_VERSION,
  COLOR_TOKENS,
  DEFAULT_ICON_SIZE,
  DEFAULT_PADDING,
  SVG_NAMESPACE,
  inlineVarFallbacks,
  renderSvg,
  svgDocumentSize,
  svgIconRefs,
} from './svg.js';
export type { SvgOptions } from './svg.js';

export { DEFAULT_TILE, ISO_RATIOS, isoBoxBounds, isoConstants, isoCorners, isoScreenBounds, project, unproject } from './iso/project.js';
export type { IsoConstants, IsoOptions, IsoPoint, IsoQuad, IsoRatio, ScreenPoint } from './iso/project.js';
export { PAIRWISE_CAP, isInFront, isoDepthKey, painterOrder } from './iso/painter.js';
export type { IsoBox } from './iso/painter.js';
export { ISO_BOX_HEIGHT, ISO_LEVEL, containerFaces, isoElevation, isoGround, tileFaces } from './iso/planes.js';
export type { IsoFaces } from './iso/planes.js';
export { isoEdgeOwners, isoEdgePoints } from './iso/connectors.js';
export { ISO_LABEL_FONT, ISO_TITLE_FONT, bandLabel, containerTitle, leafLabel } from './iso/labels.js';
export type { IsoLabel } from './iso/labels.js';

export { SCENE_JSON_SCHEMA, renderJson, sceneToJsonValue } from './json.js';
export type { JsonOptions } from './json.js';

export {
  E_PNG_FONT_MISSING,
  E_PNG_RENDER_FAILED,
  E_PNG_TOO_LARGE,
  E_PNG_UNAVAILABLE,
  PNG_DEFAULT_BACKGROUND,
  PNG_FONT_FAMILY,
  PNG_FONT_FILE,
  PNG_MAX_PIXELS,
  isPngAvailable,
  pngRasterPlan,
  renderPng,
  renderPngFromSvg,
  resvgFontFile,
  svgMarkupSize,
} from './png.js';
export type { PngFitTo, PngOptions, PngRasterPlan } from './png.js';

export {
  DRAWIO_AGENT,
  DRAWIO_BAND_PREFIX,
  DRAWIO_EDGE_PREFIX,
  DRAWIO_FORMAT_VERSION,
  DRAWIO_HOST,
  DRAWIO_MEDIA_TYPE,
  renderDrawio,
} from './drawio.js';
export type { DrawioOptions } from './drawio.js';
export {
  AWS4_GROUP_ICONS,
  AWS4_PLAIN_GROUPS,
  AWS4_RESOURCE_ICONS,
  AWS4_SHAPES,
  AZURE2_IMAGES,
  GCP2_SHAPES,
  KUBERNETES_ICONS,
  STENCIL_FAMILIES,
  stencilFamilyOf,
  stencilStyle,
} from './drawio-stencils.js';
export type { StencilFamily } from './drawio-stencils.js';

export { D2_MEDIA_TYPE, D2_RESERVED, D2_SHAPES, d2Identifiers, renderD2 } from './d2.js';
export type { D2Options } from './d2.js';

export { MERMAID_HEADER, MERMAID_ICONS, MERMAID_MEDIA_TYPE, MERMAID_RESERVED, mermaidIcon, renderMermaid } from './mermaid.js';
export type { MermaidIcon, MermaidOptions } from './mermaid.js';

export { TEXT_ID_PATTERN, textIdentifiers } from './identifiers.js';

export {
  E_FORMAT_UNKNOWN,
  EXPORT_FORMATS,
  createRegistry,
  defaultExporters,
  exportScene,
  getExporter,
  listExporters,
  withExporter,
} from './exporter.js';
export type { ExportFormat, ExportOptions, ExportResult, Exporter, ExporterRegistry } from './exporter.js';
