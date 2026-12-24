// SPDX-License-Identifier: MIT

/**
 * The D2 writer: a scene as a D2 document with nested containers — one block per
 * container, children indented inside it, edges addressed by their full dotted
 * path after every node. Identifiers derive from engine ids (`[a-z0-9]` only);
 * every label is a quoted string with `\`, `"` and `${` escaped, so no host string
 * is ever a key, a shape or a style. Output carries no colour: shapes come from
 * the kind, a dash marks a non-authoritative edge, and the host's theme does the rest.
 */
import { SYMMETRIC_REL_TYPES } from '../model/relationship.js';
import { sanitizeLabel } from './escape.js';
import { textIdentifiers } from './identifiers.js';
import type { SceneEdge, SceneGraph, SceneNode } from './scene.js';

/** Media type of a D2 document. */
export const D2_MEDIA_TYPE = 'text/plain';

/** Options of {@link renderD2}. */
export interface D2Options {
  /** `Snapshot.id`, recorded in a leading comment. */
  readonly snapshotId?: string | undefined;
  /** Title comment of the document; a neutral default when omitted. */
  readonly title?: string | undefined;
  /**
   * A host-served icon URL for a node (`shape: image; icon: <url>`). Only `https://`
   * and root-relative `/…` answers are used; anything else keeps the kind shape.
   */
  readonly iconUrlOf?: ((node: SceneNode) => string | undefined) | undefined;
}

/** D2 shapes by kind; unlisted kinds are plain rectangles. */
export const D2_SHAPES: Readonly<Record<string, string>> = Object.freeze({
  database: 'cylinder',
  cache: 'cylinder',
  queue: 'queue',
  topic: 'queue',
  stream: 'queue',
  bucket: 'stored_data',
  volume: 'stored_data',
  snapshot: 'stored_data',
  image: 'stored_data',
  load_balancer: 'hexagon',
  target_group: 'hexagon',
  gateway: 'hexagon',
  function: 'oval',
  iam_user: 'person',
});

/** D2 keywords an identifier must never equal. */
export const D2_RESERVED: ReadonlySet<string> = Object.freeze(
  new Set([
    'label', 'shape', 'icon', 'style', 'direction', 'near', 'constraint', 'tooltip', 'link', 'width', 'height',
    'top', 'left', 'class', 'classes', 'vars', 'layers', 'scenarios', 'steps', 'desc', 'grid', 'null',
  ]),
);

/** Engine ids -> D2 identifiers (see `./identifiers.ts`). */
export const d2Identifiers = (ids: readonly string[]): ReadonlyMap<string, string> => textIdentifiers(ids, D2_RESERVED);

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A host string as a D2 double-quoted string: one line, escapes for `\`, `"` and `${`. */
const quote = (value: string, maxLength?: number): string =>
  `"${sanitizeLabel(value, maxLength).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$\{/g, '\\${')}"`;

const safeIconUrl = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim() ?? '';
  return /^(https:\/\/|\/(?!\/))[^\s"'<>{}]+$/.test(trimmed) ? trimmed : undefined;
};

interface Layers {
  readonly children: ReadonlyMap<string, readonly SceneNode[]>;
  readonly byId: ReadonlyMap<string, SceneNode>;
  readonly ids: ReadonlyMap<string, string>;
  readonly options: D2Options;
}

const layersOf = (scene: SceneGraph, options: D2Options): Layers => {
  const known = new Set(scene.nodes.map((node) => node.id));
  const children = new Map<string, SceneNode[]>();
  for (const node of [...scene.nodes].sort((a, b) => byString(a.id, b.id))) {
    const key = node.parentId !== null && known.has(node.parentId) ? node.parentId : '';
    children.set(key, [...(children.get(key) ?? []), node]);
  }
  return { children, byId: new Map(scene.nodes.map((node) => [node.id, node])), ids: d2Identifiers([...known]), options };
};

const indent = (depth: number): string => '  '.repeat(depth);

const leafBody = (node: SceneNode, layers: Layers, depth: number): string => {
  const icon = safeIconUrl(layers.options.iconUrlOf?.(node));
  if (icon !== undefined) return `${indent(depth + 1)}shape: image\n${indent(depth + 1)}icon: ${icon}\n`;
  const shape = D2_SHAPES[node.kind];
  return shape === undefined ? '' : `${indent(depth + 1)}shape: ${shape}\n`;
};

const renderNode = (node: SceneNode, layers: Layers, depth: number, seen: Set<string>): string => {
  if (seen.has(node.id)) return '';
  seen.add(node.id);
  const id = layers.ids.get(node.id) ?? 'n';
  const children = layers.children.get(node.id) ?? [];
  const inner = children.length === 0 ? leafBody(node, layers, depth) : children.map((child) => renderNode(child, layers, depth + 1, seen)).join('');
  return `${indent(depth)}${id}: {\n${indent(depth + 1)}label: ${quote(node.label)}\n${inner}${indent(depth)}}\n`;
};

/** Dotted path of a node from its outermost container. */
const pathOf = (id: string, layers: Layers): string => {
  const parts: string[] = [];
  const seen = new Set<string>();
  let current: SceneNode | undefined = layers.byId.get(id);
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    parts.unshift(layers.ids.get(current.id) ?? 'n');
    current = current.parentId === null ? undefined : layers.byId.get(current.parentId);
  }
  return parts.join('.');
};

const renderEdge = (edge: SceneEdge, layers: Layers): string => {
  if (!layers.byId.has(edge.from) || !layers.byId.has(edge.to)) return '';
  const arrow = SYMMETRIC_REL_TYPES.has(edge.kind) ? '<->' : '->';
  const line = `${pathOf(edge.from, layers)} ${arrow} ${pathOf(edge.to, layers)}: ${quote(edge.kind, 32)}`;
  return edge.confidence === 'authoritative' ? `${line}\n` : `${line} {\n  style.stroke-dash: 3\n}\n`;
};

/**
 * Serialises a scene as a D2 document.
 *
 * @param scene - Layout output; never mutated.
 * @param options - Document comments and the optional icon hook.
 * @returns The document text, byte-stable for equal inputs.
 */
export const renderD2 = (scene: SceneGraph, options: D2Options = {}): string => {
  const layers = layersOf(scene, options);
  const header =
    `# ${sanitizeLabel(options.title ?? 'Cloud map', 128)}\n` +
    (options.snapshotId === undefined ? '' : `# snapshot: ${sanitizeLabel(options.snapshotId, 128)}\n`) +
    'direction: right\n';
  const nodes = (layers.children.get('') ?? []).map((node) => renderNode(node, layers, 0, new Set())).join('');
  const edges = [...scene.edges].sort((a, b) => byString(a.id, b.id)).map((edge) => renderEdge(edge, layers)).join('');
  return `${header}${nodes}${edges}`;
};
