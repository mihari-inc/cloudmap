// SPDX-License-Identifier: MIT

/**
 * The Mermaid writer: a scene as an `architecture-beta` diagram — `group` per
 * container, `service` per leaf, `in <parent>` for nesting, and one edge per
 * relationship with sides chosen from the layout geometry. Mermaid's icon set for
 * this diagram is `cloud`, `database`, `disk`, `internet`, `server`: category
 * glyphs only, no vendor artwork. Identifiers derive from engine ids; every label
 * is written in the grammar's quoted form `["…"]` — the bare form accepts `[\w ]+`
 * only, so `eu-west-1` needs the quotes — with `[`, `]`, `<`, `>`, `"`, `\`, `&`,
 * `{`, `}`, `%` and `#` as Mermaid entity codes, so a host string never closes a
 * label or reads as markup. An edge end that is a group is anchored on a member
 * service with the `{group}` modifier — Mermaid reaches a group only through a
 * node inside it (a group of groups descends into its first child) — and an
 * edge whose two ends resolve into one parent group is containment, never drawn.
 * Output is colour-free by construction — the grammar has no colours.
 */
import { SYMMETRIC_REL_TYPES } from '../model/relationship.js';
import { sanitizeLabel } from './escape.js';
import { textIdentifiers } from './identifiers.js';
import type { SceneEdge, SceneGraph, SceneNode } from './scene.js';

/** First line of every document. */
export const MERMAID_HEADER = 'architecture-beta';
/** Media type of a Mermaid document. */
export const MERMAID_MEDIA_TYPE = 'text/plain';
/** The built-in icons `architecture-beta` accepts. */
export const MERMAID_ICONS = Object.freeze(['cloud', 'database', 'disk', 'internet', 'server'] as const);
/** One of {@link MERMAID_ICONS}. */
export type MermaidIcon = (typeof MERMAID_ICONS)[number];

/** Options of {@link renderMermaid}. */
export interface MermaidOptions {
  /** `Snapshot.id`, recorded in a leading comment. */
  readonly snapshotId?: string | undefined;
  /** Title comment of the document; a neutral default when omitted. */
  readonly title?: string | undefined;
}

const ICON_BY_KIND: Readonly<Record<string, MermaidIcon>> = Object.freeze({
  database: 'database',
  cache: 'database',
  bucket: 'disk',
  volume: 'disk',
  snapshot: 'disk',
  image: 'disk',
  registry: 'disk',
  cdn: 'internet',
  dns_zone: 'internet',
  dns_record: 'internet',
  internet_gateway: 'internet',
  api: 'internet',
  organization: 'cloud',
  account: 'cloud',
  folder: 'cloud',
  resource_group: 'cloud',
  region: 'cloud',
  network: 'cloud',
  subnet: 'cloud',
  k8s_namespace: 'cloud',
  container_cluster: 'cloud',
});

/** The Mermaid icon of a kind; `server` for everything the table does not name. */
export const mermaidIcon = (kind: string): MermaidIcon => ICON_BY_KIND[kind] ?? 'server';

/** Mermaid keywords an identifier must never equal. */
export const MERMAID_RESERVED: ReadonlySet<string> = Object.freeze(new Set(['group', 'service', 'junction', 'in', 'architecture', 'l', 'r', 't', 'b']));

const ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  '#': '#35;',
  '[': '#91;',
  ']': '#93;',
  '<': '#60;',
  '>': '#62;',
  '"': '#34;',
  '\\': '#92;',
  '&': '#38;',
  '{': '#123;',
  '}': '#125;',
  '%': '#37;',
});

/** A host string as label text: one line, delimiters, quotes and markup as entity codes. */
const label = (value: string, maxLength?: number): string =>
  sanitizeLabel(value, maxLength).replace(/[#[\]<>"\\&{}%]/g, (char) => ENTITIES[char] ?? char);

/** The quoted `ARCH_TITLE` form: `"…"` may carry anything but a raw `"` or `\`, which {@link label} has encoded. */
const quotedLabel = (value: string): string => `"${label(value)}"`;

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Layers {
  readonly children: ReadonlyMap<string, readonly SceneNode[]>;
  readonly byId: ReadonlyMap<string, SceneNode>;
  readonly ids: ReadonlyMap<string, string>;
  readonly groups: ReadonlySet<string>;
}

const layersOf = (scene: SceneGraph): Layers => {
  const known = new Set(scene.nodes.map((node) => node.id));
  const children = new Map<string, SceneNode[]>();
  for (const node of [...scene.nodes].sort((a, b) => byString(a.id, b.id))) {
    const key = node.parentId !== null && known.has(node.parentId) ? node.parentId : '';
    children.set(key, [...(children.get(key) ?? []), node]);
  }
  const groups = new Set([...children.keys()].filter((key) => key !== ''));
  return { children, byId: new Map(scene.nodes.map((node) => [node.id, node])), ids: textIdentifiers([...known], MERMAID_RESERVED), groups };
};

const idOf = (id: string, layers: Layers): string => layers.ids.get(id) ?? 'n';

const renderNode = (node: SceneNode, layers: Layers, seen: Set<string>): string => {
  if (seen.has(node.id)) return '';
  seen.add(node.id);
  const keyword = layers.groups.has(node.id) ? 'group' : 'service';
  const parent = node.parentId !== null && layers.byId.has(node.parentId) ? ` in ${idOf(node.parentId, layers)}` : '';
  const line = `    ${keyword} ${idOf(node.id, layers)}(${mermaidIcon(node.kind)})[${quotedLabel(node.label)}]${parent}\n`;
  return line + (layers.children.get(node.id) ?? []).map((child) => renderNode(child, layers, seen)).join('');
};

/** Sides of an edge from the relative position of its endpoints. */
const sidesOf = (from: SceneNode, to: SceneNode): readonly [string, string] => {
  const dx = to.rect.x + to.rect.w / 2 - (from.rect.x + from.rect.w / 2);
  const dy = to.rect.y + to.rect.h / 2 - (from.rect.y + from.rect.h / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? ['R', 'L'] : ['L', 'R'];
  return dy >= 0 ? ['B', 'T'] : ['T', 'B'];
};

/** One end of an edge: a node id, and whether the edge crosses that node's group boundary. */
interface EdgeEnd {
  readonly id: string;
  readonly traverses: boolean;
}

/** First sorted direct service of a group; a group holding only groups descends into its first child. */
const memberOf = (groupId: string, layers: Layers): string => {
  const children = layers.children.get(groupId) ?? [];
  const service = children.find((child) => !layers.groups.has(child.id));
  const first = children[0];
  if (service !== undefined) return service.id;
  return first === undefined ? groupId : memberOf(first.id, layers);
};

const endOf = (id: string, layers: Layers): EdgeEnd => (layers.groups.has(id) ? { id: memberOf(id, layers), traverses: true } : { id, traverses: false });

const parentOf = (id: string, layers: Layers): string | null => {
  const parent = layers.byId.get(id)?.parentId ?? null;
  return parent !== null && layers.byId.has(parent) ? parent : null;
};

/** Mermaid throws when a `{group}` end shares its parent group with the other end; a self-anchored edge is the same case. */
const isContainment = (a: EdgeEnd, b: EdgeEnd, layers: Layers): boolean =>
  a.id === b.id || ((a.traverses || b.traverses) && parentOf(a.id, layers) === parentOf(b.id, layers));

const endpoint = (end: EdgeEnd, layers: Layers): string => `${idOf(end.id, layers)}${end.traverses ? '{group}' : ''}`;

const renderEdge = (edge: SceneEdge, layers: Layers): string => {
  const from = layers.byId.get(edge.from);
  const to = layers.byId.get(edge.to);
  if (from === undefined || to === undefined) return '';
  const ends = [endOf(edge.from, layers), endOf(edge.to, layers)] as const;
  if (isContainment(ends[0], ends[1], layers)) return '';
  const [a, b] = sidesOf(from, to);
  const arrow = SYMMETRIC_REL_TYPES.has(edge.kind) ? '--' : '-->';
  return `    ${endpoint(ends[0], layers)}:${a} ${arrow} ${b}:${endpoint(ends[1], layers)}\n`;
};

/**
 * Serialises a scene as a Mermaid `architecture-beta` document.
 *
 * @param scene - Layout output; never mutated.
 * @param options - Document comments.
 * @returns The document text, byte-stable for equal inputs.
 */
export const renderMermaid = (scene: SceneGraph, options: MermaidOptions = {}): string => {
  const layers = layersOf(scene);
  const header =
    `${MERMAID_HEADER}\n    %% ${label(options.title ?? 'Cloud map', 128)}\n` +
    (options.snapshotId === undefined ? '' : `    %% snapshot: ${label(options.snapshotId, 128)}\n`);
  const nodes = (layers.children.get('') ?? []).map((node) => renderNode(node, layers, new Set())).join('');
  const edges = [...scene.edges].sort((a, b) => byString(a.id, b.id)).map((edge) => renderEdge(edge, layers)).join('');
  return `${header}${nodes}${edges}`;
};
