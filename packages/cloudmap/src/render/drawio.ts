// SPDX-License-Identifier: MIT

/**
 * The draw.io writer: one pure function from a {@link SceneGraph} to an
 * uncompressed `.drawio` mxfile that diagrams.net opens and edits natively.
 *
 * Every node is an `<object>` wrapping an `<mxCell>`: the object carries the engine
 * id, the label and the cloudmap facts (`cmKind`, `cmDepth`, `cmStatus`, …) as custom
 * properties diagrams.net shows under "Edit Data", the cell carries the style and a
 * geometry that is RELATIVE to its parent cell — draw.io nests, the scene does not.
 * Shapes come from the vendor stencil catalogue (`./drawio-stencils.ts`) and fall
 * back to the Tier-1 glyph inlined as a `data:` image; the file carries no colour
 * of ours at all (stencils paint themselves), no timestamp unless asked, and no host
 * string outside an escaped attribute. Validated against `fixtures/drawio/mxfile.xsd`,
 * the vendored `jgraph/drawio-mcp` `shared/mxfile.xsd`.
 */
import type { IconProvider } from '../icons/provider.js';
import { defaultIconProvider } from '../icons/provider.js';
import type { Confidence } from '../model/relationship.js';
import { stencilFamilyOf, stencilStyle } from './drawio-stencils.js';
import { escapeAttr, escapeLabel, escapeXml, sanitizeLabel } from './escape.js';
import type { Rect, SceneBand, SceneEdge, SceneGraph, SceneNode } from './scene.js';
import { sceneBoundsOf } from './scene.js';

/** Media type of an mxfile. */
export const DRAWIO_MEDIA_TYPE = 'application/vnd.jgraph.mxfile';
/** `host` attribute of every document. */
export const DRAWIO_HOST = 'cloudmap';
/** `agent` attribute of a deterministic document. */
export const DRAWIO_AGENT = '@mihari/cloudmap';
/** draw.io file-format version the writer targets. */
export const DRAWIO_FORMAT_VERSION = '24.7.17';
/** Cell id prefix of an edge (`e-<relationship key>`); node cells keep their engine id. */
export const DRAWIO_EDGE_PREFIX = 'e-';
/** Cell id prefix of an availability-zone band (`b-<container id>|<zone>`). */
export const DRAWIO_BAND_PREFIX = 'b-';

/** Options of {@link renderDrawio}. */
export interface DrawioOptions {
  /** `Snapshot.id`, used as the diagram id so a file identifies its input. */
  readonly snapshotId?: string | undefined;
  /** Diagram (page) name; a neutral default when omitted. */
  readonly title?: string | undefined;
  /** Provider of a node (`aws`, `azure`, `gcp`, `kubernetes`); the icon-ref prefix decides otherwise. */
  readonly providerOf?: ((node: SceneNode) => string | undefined) | undefined;
  /** Icon chain the glyph fallback reads symbols from; the bundled Tier-1 chain by default. */
  readonly provider?: IconProvider | undefined;
  /** Drops every host/time attribute (default `true`); set `false` to stamp `modified` and `agent`. */
  readonly deterministic?: boolean | undefined;
  /** Producer string, written as `agent` only when `deterministic` is `false`. */
  readonly generator?: string | undefined;
}

const CONFIDENCES: readonly Confidence[] = Object.freeze(['authoritative', 'inferred', 'declared'] as const);

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Two decimals at most, no `-0`, no exponent. */
const num = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

const attr = (name: string, value: string | undefined): string => (value === undefined ? '' : ` ${name}="${value}"`);

const CONTAINER_FLAGS = 'whiteSpace=wrap;container=1;collapsible=0;recursiveResize=0;pointerEvents=0;verticalAlign=top;align=left;fillColor=none;';
const LEAF_FLAGS = 'whiteSpace=wrap;verticalLabelPosition=bottom;verticalAlign=top;align=center;';
const BAND_STYLE = 'rounded=1;dashed=1;dashPattern=4 4;whiteSpace=wrap;verticalAlign=top;align=left;spacingLeft=8;fillColor=none;container=0;';
const EDGE_STYLE = 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;endArrow=block;endFill=1;';

interface Layers {
  readonly children: ReadonlyMap<string, readonly SceneNode[]>;
  readonly bands: ReadonlyMap<string, readonly SceneBand[]>;
  readonly byId: ReadonlyMap<string, SceneNode>;
  readonly options: DrawioOptions;
  readonly provider: IconProvider;
}

const groupBy = <T>(items: readonly T[], key: (item: T) => string): ReadonlyMap<string, readonly T[]> => {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(key(item), [...(map.get(key(item)) ?? []), item]);
  return map;
};

const bandKey = (band: SceneBand): string => `${band.containerId}|${band.zone}`;

const layersOf = (scene: SceneGraph, options: DrawioOptions): Layers => {
  const ids = new Set(scene.nodes.map((node) => node.id));
  const parentKey = (node: SceneNode): string => (node.parentId !== null && ids.has(node.parentId) ? node.parentId : '');
  return {
    children: groupBy([...scene.nodes].sort((a, b) => byString(a.id, b.id)), parentKey),
    bands: groupBy([...scene.bands].sort((a, b) => byString(bandKey(a), bandKey(b))), (band) => band.containerId),
    byId: new Map(scene.nodes.map((node) => [node.id, node])),
    options,
    provider: options.provider ?? defaultIconProvider,
  };
};

/** The Tier-1 glyph of a node as a `data:` SVG image, or `undefined` when its ref is unknown. */
const glyphImage = (icon: string, provider: IconProvider): string | undefined => {
  const symbol = provider.symbol(icon);
  if (symbol === undefined) return undefined;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${symbol.viewBox}">${symbol.body}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

const leafShape = (node: SceneNode, layers: Layers): string => {
  const family = stencilFamilyOf(layers.options.providerOf?.(node), node.icon);
  const stencil = family === undefined ? undefined : stencilStyle(family, node.kind, false);
  if (stencil !== undefined) return stencil;
  const image = glyphImage(node.icon, layers.provider);
  return image === undefined ? 'rounded=1;' : `shape=image;aspect=fixed;image=${image};`;
};

const containerShape = (node: SceneNode, layers: Layers): string => {
  const family = stencilFamilyOf(layers.options.providerOf?.(node), node.icon);
  const stencil = family === undefined ? undefined : stencilStyle(family, node.kind, true);
  return stencil === undefined ? 'rounded=1;spacingLeft=8;' : `${stencil}spacingLeft=30;`;
};

const geometry = (rect: Rect, parent: Rect | undefined): string =>
  `<mxGeometry${attr('x', num(rect.x - (parent?.x ?? 0)))}${attr('y', num(rect.y - (parent?.y ?? 0)))}` +
  `${attr('width', num(Math.max(rect.w, 0)))}${attr('height', num(Math.max(rect.h, 0)))} as="geometry"/>`;

/** The cloudmap facts of a node, as custom properties of its `<object>`. */
const nodeProperties = (node: SceneNode): string =>
  `${attr('cmKind', escapeAttr(node.kind))}${attr('cmDepth', String(node.depth))}${attr('cmIcon', escapeAttr(node.icon))}` +
  `${attr('cmStatus', node.status === undefined ? undefined : escapeAttr(node.status))}` +
  `${attr('cmSummaryOf', node.summary === undefined ? undefined : escapeAttr(node.summary.of))}` +
  `${attr('cmSummaryCount', node.summary === undefined ? undefined : String(node.summary.count))}` +
  `${attr('cmInstanceOf', node.instanceOf === undefined ? undefined : escapeAttr(node.instanceOf))}`;

const vertex = (id: string, label: string, properties: string, style: string, parentId: string, rect: Rect, parentRect: Rect | undefined): string =>
  `<object${attr('id', escapeAttr(id))}${attr('label', label)}${properties}>` +
  `<mxCell${attr('style', escapeXml(style))} vertex="1"${attr('parent', escapeAttr(parentId))}>${geometry(rect, parentRect)}</mxCell></object>`;

const renderBand = (band: SceneBand, container: SceneNode): string =>
  vertex(
    `${DRAWIO_BAND_PREFIX}${bandKey(band)}`,
    escapeLabel(band.zone, 64),
    `${attr('cmZone', escapeAttr(band.zone))}`,
    BAND_STYLE,
    container.id,
    band.rect,
    container.rect,
  );

const renderNode = (node: SceneNode, layers: Layers, seen: Set<string>): string => {
  if (seen.has(node.id)) return '';
  seen.add(node.id);
  const parent = node.parentId === null ? undefined : layers.byId.get(node.parentId);
  const parentId = parent === undefined ? '1' : parent.id;
  const children = layers.children.get(node.id) ?? [];
  const bands = layers.bands.get(node.id) ?? [];
  const label = escapeLabel(node.label);
  const dashed = node.summary === undefined ? '' : 'dashed=1;';
  if (children.length === 0 && bands.length === 0) {
    return vertex(node.id, label, nodeProperties(node), `${leafShape(node, layers)}${LEAF_FLAGS}${dashed}`, parentId, node.rect, parent?.rect);
  }
  return (
    vertex(node.id, label, nodeProperties(node), `${containerShape(node, layers)}${CONTAINER_FLAGS}${dashed}`, parentId, node.rect, parent?.rect) +
    bands.map((band) => renderBand(band, node)).join('') +
    children.map((child) => renderNode(child, layers, seen)).join('')
  );
};

const confidenceOf = (value: string): Confidence => ((CONFIDENCES as readonly string[]).includes(value) ? (value as Confidence) : 'inferred');

const edgeDash = (confidence: Confidence): string => {
  if (confidence === 'authoritative') return '';
  return confidence === 'declared' ? 'dashed=1;dashPattern=1 2;' : 'dashed=1;';
};

const renderEdge = (edge: SceneEdge, layers: Layers): string => {
  if (!layers.byId.has(edge.from) || !layers.byId.has(edge.to)) return '';
  const confidence = confidenceOf(edge.confidence);
  return (
    `<object${attr('id', escapeAttr(`${DRAWIO_EDGE_PREFIX}${edge.id}`))}${attr('label', escapeLabel(edge.kind, 32))}` +
    `${attr('cmKind', escapeAttr(edge.kind))}${attr('cmConfidence', confidence)}>` +
    `<mxCell${attr('style', escapeXml(`${EDGE_STYLE}${edgeDash(confidence)}`))} edge="1"` +
    `${attr('source', escapeAttr(edge.from))}${attr('target', escapeAttr(edge.to))} parent="1"><mxGeometry relative="1" as="geometry"/></mxCell></object>`
  );
};

const fileAttrs = (options: DrawioOptions): string => {
  const deterministic = options.deterministic ?? true;
  const agent = deterministic || options.generator === undefined ? DRAWIO_AGENT : sanitizeLabel(options.generator, 128);
  return (
    `${attr('host', DRAWIO_HOST)}${attr('modified', deterministic ? undefined : new Date().toISOString())}` +
    `${attr('agent', escapeXml(agent))}${attr('version', DRAWIO_FORMAT_VERSION)}`
  );
};

/**
 * Serialises a scene as an uncompressed draw.io mxfile.
 *
 * @param scene - Layout output; never mutated.
 * @param options - Diagram metadata, stencil family hook and the glyph provider.
 * @returns The document as one line of XML, byte-stable for equal inputs.
 */
export const renderDrawio = (scene: SceneGraph, options: DrawioOptions = {}): string => {
  const layers = layersOf(scene, options);
  const bounds = sceneBoundsOf(scene);
  const roots = (layers.children.get('') ?? []).map((node) => renderNode(node, layers, new Set())).join('');
  const edges = [...scene.edges].sort((a, b) => byString(a.id, b.id)).map((edge) => renderEdge(edge, layers)).join('');
  const diagramId = options.snapshotId === undefined || options.snapshotId === '' ? 'd1' : escapeAttr(options.snapshotId);
  return (
    `<?xml version="1.0" encoding="UTF-8"?><mxfile${fileAttrs(options)}>` +
    `<diagram${attr('id', diagramId)}${attr('name', escapeLabel(options.title ?? 'Cloud map', 128))}>` +
    `<mxGraphModel dx="0" dy="0" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1"` +
    `${attr('pageWidth', String(Math.max(Math.ceil(bounds.x + bounds.w), 1)))}${attr('pageHeight', String(Math.max(Math.ceil(bounds.y + bounds.h), 1)))} math="0" shadow="0">` +
    `<root><mxCell id="0"/><mxCell id="1" parent="0"/>${roots}${edges}</root></mxGraphModel></diagram></mxfile>`
  );
};
