// SPDX-License-Identifier: MIT

/**
 * Raw Terraform SOURCE, read into blueprint rows — and NEVER into a snapshot (ADR-20).
 *
 * WHY THIS FILE RETURNS ROWS AND NOT A DOCUMENT. `terraform show -json <plan>` says what
 * WILL exist; a `terraform.tfstate` says what Terraform believes DOES exist. HCL source
 * says neither: `count`, `for_each`, variables, modules and data sources are unresolved
 * until Terraform runs, so the set of resources a `.tf` file describes is UNKNOWN at read
 * time. A snapshot asserts "this exists" and is stamped with `firstSeenAt` / `lastSeenAt`
 * the moment it reaches a server, so shaping source code into one would fabricate an
 * observation nobody made. What source code does support is the weaker, true statement
 * "someone wrote this down" — which is exactly a `cloudmap.blueprint/v1` document, an
 * authored artefact. So this module produces {@link HclRead}: rows plus the list of
 * things it could not resolve, and the caller seeds a blueprint from them.
 *
 * THE ENGINE STILL SHIPS NO HCL PARSER. The input here is the JSON an out-of-process
 * `hcl2json` (tmccombs, MIT — see `tools.manifest.json`) emits, so the engine reads JSON
 * only, exactly as it does for state and plan. Nothing in this file spawns a process,
 * touches the filesystem or reaches the network: the CLI locates the binary, verifies it
 * against the manifest and hands the parsed JSON over.
 *
 * THE HONEST REPRESENTATION OF AN UNRESOLVED BLOCK. A `count`/`for_each` block becomes
 * ONE node addressed `aws_instance.web`, plus one {@link HclUnresolved} record naming the
 * expression. It is never expanded into `web[0]`, `web[1]`, …: the real cardinality is a
 * variable, an expansion would invent identities no observation can ever match, and a
 * blueprint's ids are the author's stable handles. A module call is recorded, not
 * followed — its resources live in a directory this reader was not given. A `data` block
 * is recorded and never drawn as a resource: a data source is a query, not a thing that
 * exists. Unresolved interpolations stay verbatim in `raw` (the file says `${var.name}`,
 * so the document says `${var.name}`) but are kept out of `akas`, because an alias is an
 * identity claim and `${var.name}` identifies nothing.
 */
import { CloudmapError } from '../errors.js';
import type { Relationship } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import type { Redaction, ScrubOptions } from '../scrub/index.js';
import { isRecord } from './attributes.js';
import { UNKNOWN_ACCOUNT } from './build.js';
import { attributeEdges, buildAliasIndex, containmentOf, edgeOnlyEdges, referenceContainments, referenceEdges, resolveReference } from './edges.js';
import { isEdgeOnlyType } from './inframap-rules.js';
import { draftResource, finishResource } from './resource.js';
import type { BuildContext } from './resource.js';
import { E_HCL_INVALID } from './types.js';
import type { DeclaredReference, TfAttributes, TfInstance } from './types.js';

/** One file `hcl2json` converted: its path, and the JSON object it produced. */
export interface HclFile {
  readonly path: string;
  readonly document: unknown;
}

/** One `resource` (or `data`, or `module`) block, before anything is resolved. */
export interface HclBlock {
  /** `aws_instance.web`, `data.aws_ami.ubuntu`, `module.logging`. */
  readonly address: string;
  readonly type: string;
  readonly name: string;
  readonly file: string;
  readonly body: TfAttributes;
}

/** What kind of thing the reader could not resolve. */
export const HCL_UNRESOLVED_KINDS = Object.freeze(['count', 'for_each', 'module', 'data'] as const);
export type HclUnresolvedKind = (typeof HCL_UNRESOLVED_KINDS)[number];

/**
 * One thing the source leaves open. This is the whole point of the HCL path: the reader
 * says what it does NOT know, in the file's own words, instead of guessing.
 */
export interface HclUnresolved {
  readonly address: string;
  readonly kind: HclUnresolvedKind;
  /** The expression as written (`${var.web_count}`, `./modules/logging`), verbatim. */
  readonly expression: string;
  readonly file: string;
}

/** Rows a caller can seed a blueprint from, with everything the source left unresolved. */
export interface HclRead {
  readonly resources: readonly Resource[];
  readonly relationships: readonly Relationship[];
  readonly redactions: readonly Redaction[];
  readonly unresolved: readonly HclUnresolved[];
}

/** Everything the reader lets a caller decide. Nothing here reaches outside the process. */
export interface HclOptions {
  /** `provenance.observedAt`; defaults to now. Pass a fixed value for reproducible output. */
  readonly observedAt?: string;
  /** Account id for rows that name none; defaults to `tf:declared`, as the other declared importers do. */
  readonly account?: string;
  /** Region for rows that name none; a literal `provider "aws" { region = … }` is used when absent. */
  readonly region?: string;
  readonly scrub?: ScrubOptions;
}

/** Meta-arguments and namespaces that are never a reference to another block. */
const NOT_A_BLOCK: ReadonlySet<string> = new Set(['var', 'local', 'each', 'count', 'path', 'terraform', 'self', 'module', 'data', 'provider']);

/** `${…}` is Terraform's "not resolved yet" marker, and the one signal this reader has. */
const UNRESOLVED_PATTERN = /\$\{/;

/** `true` when a string still carries an interpolation, so it names nothing that exists. */
export const isUnresolvedExpression = (value: string): boolean => UNRESOLVED_PATTERN.test(value);

const invalid = (message: string): CloudmapError => new CloudmapError(E_HCL_INVALID, message);

/** hcl2json wraps every block body in an array (labels may repeat); later bodies win, as HCL merges them. */
const mergeBodies = (value: unknown): TfAttributes | undefined => {
  const bodies = (Array.isArray(value) ? value : [value]).filter(isRecord);
  return bodies.length === 0 ? undefined : bodies.reduce<Record<string, unknown>>((acc, body) => ({ ...acc, ...body }), {});
};

/** The `{ "<type>": { "<name>": [body] } }` shape hcl2json emits for `resource` and `data`. */
const labelledBlocks = (value: unknown, file: string, prefix: string): readonly HclBlock[] => {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([type, named]) => {
    if (!isRecord(named)) return [];
    return Object.entries(named).flatMap(([name, raw]) => {
      const body = mergeBodies(raw);
      return body === undefined ? [] : [{ address: `${prefix}${type}.${name}`, type, name, file, body }];
    });
  });
};

/** The `{ "<name>": [body] }` shape hcl2json emits for `module` and `provider`. */
const namedBlocks = (value: unknown, file: string, prefix: string): readonly HclBlock[] => {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([name, raw]) => {
    const body = mergeBodies(raw);
    return body === undefined ? [] : [{ address: `${prefix}${name}`, type: prefix.replace(/\.$/, ''), name, file, body }];
  });
};

/**
 * Every `resource` block of every file, keyed by its Terraform address. Two files of the
 * same directory are one graph, because a Terraform module is a directory, not a file.
 */
export const readHclBlocks = (files: readonly HclFile[]): readonly HclBlock[] =>
  files.flatMap(({ path, document }) => {
    if (!isRecord(document)) {
      throw invalid(`${path} is not an hcl2json document: expected the JSON object hcl2json writes for a .tf file, got ${typeof document}`);
    }
    return labelledBlocks(document['resource'], path, '');
  });

/** Every `data` block: read for its references, never drawn — a data source is a query, not a resource. */
export const readHclDataBlocks = (files: readonly HclFile[]): readonly HclBlock[] =>
  files.flatMap(({ path, document }) => (isRecord(document) ? labelledBlocks(document['data'], path, 'data.') : []));

/** Every `module` call: recorded, never followed — its resources live in another directory. */
export const readHclModuleBlocks = (files: readonly HclFile[]): readonly HclBlock[] =>
  files.flatMap(({ path, document }) => (isRecord(document) ? namedBlocks(document['module'], path, 'module.') : []));

/** The `${…}` bodies of one string, or nothing when it holds no interpolation. */
const interpolations = (value: string): readonly string[] => [...value.matchAll(/\$\{([^}]*)\}/g)].map((match) => match[1] ?? '');

const IDENTIFIER_CHAIN = /\b([a-zA-Z_][a-zA-Z0-9_-]*)\.([a-zA-Z_][a-zA-Z0-9_-]*)/g;

/** Addresses one expression names (`aws_vpc.main`), with `var.*`, `local.*` and friends left out. */
export const referencesInExpression = (expression: string): readonly string[] =>
  [...expression.matchAll(IDENTIFIER_CHAIN)]
    .filter((match) => !NOT_A_BLOCK.has(match[1] ?? ''))
    .map((match) => `${match[1] ?? ''}.${match[2] ?? ''}`);

/** Every string under `value`, at any depth. */
const strings = (value: unknown): readonly string[] => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (isRecord(value)) return Object.values(value).flatMap(strings);
  return [];
};

/**
 * The references one block declares, as `{ from, to, attribute }` — the same shape
 * `terraform show -json` puts in `configuration.*.expressions`, so the existing edge and
 * containment rules apply unchanged. `attribute` is the TOP-LEVEL key, because that is
 * what those rules are keyed by.
 */
export const declaredReferences = (block: HclBlock): readonly DeclaredReference[] =>
  Object.entries(block.body).flatMap(([attribute, value]) =>
    strings(value)
      .flatMap(interpolations)
      .flatMap(referencesInExpression)
      .filter((to) => to !== block.address)
      .map((to) => ({ from: block.address, to, attribute })),
  );

/** One block → the instance shape the shared builder reads. `indexKey` is ALWAYS null: see the file header. */
export const instanceOfBlock = (block: HclBlock): TfInstance => ({
  address: block.address,
  configAddress: block.address,
  module: '',
  type: block.type,
  name: block.name,
  indexKey: null,
  attributes: block.body,
  sensitivePaths: [],
  dependencies: [],
});

/** What a block leaves unresolved, in the file's own words. */
export const unresolvedOfBlock = (block: HclBlock): readonly HclUnresolved[] => {
  const record = (kind: HclUnresolvedKind, expression: unknown): readonly HclUnresolved[] =>
    expression === undefined ? [] : [{ address: block.address, kind, expression: String(expression), file: block.file }];
  return [...record('count', block.body['count']), ...record('for_each', block.body['for_each'])];
};

/** A literal `region` of a `provider` block; an interpolated one resolves to nothing and is skipped. */
export const literalProviderRegion = (files: readonly HclFile[]): string | undefined => {
  for (const block of files.flatMap(({ path, document }) => (isRecord(document) ? namedBlocks(document['provider'], path, 'provider.') : []))) {
    const region = block.body['region'];
    if (typeof region === 'string' && region !== '' && !isUnresolvedExpression(region)) return region;
  }
  return undefined;
};

/** An alias that still holds an interpolation is not an identity; it is a promise to compute one. */
const withResolvedAkas = <T extends { readonly akas: readonly string[] }>(draft: T): T => ({
  ...draft,
  akas: draft.akas.filter((aka) => !isUnresolvedExpression(aka)),
});

const byId = (a: Resource, b: Resource): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const dedupe = (relationships: readonly Relationship[]): readonly Relationship[] => {
  const seen = new Map<string, Relationship>();
  for (const relationship of relationships) if (!seen.has(relationship.key)) seen.set(relationship.key, relationship);
  return [...seen.values()];
};

/**
 * Reads the JSON of one Terraform module's files into blueprint rows.
 *
 * NOTHING HERE BUILDS A SNAPSHOT, and `hcl-boundary.test.ts` fails the build if that ever
 * changes: the return type is rows, the caller is `seedBlueprint`, and the one-way door
 * of ADR-15 stays shut from this side too.
 */
export const importHcl = async (files: readonly HclFile[], options: HclOptions = {}): Promise<HclRead> => {
  const blocks = readHclBlocks(files);
  const data = readHclDataBlocks(files);
  const modules = readHclModuleBlocks(files);
  const region = options.region ?? literalProviderRegion(files);
  const ctx: BuildContext = {
    // `manual` is the only honest value the model offers: source code is an assertion,
    // not an observation, and there is no `terraform-source` source because such a row
    // must never reach the ingest path. The real provenance is the blueprint's
    // `seededFrom.from = 'hcl'`, which the caller stamps.
    source: 'manual',
    format: 'terraform',
    observedAt: options.observedAt ?? new Date().toISOString(),
    defaultAccount: options.account ?? UNKNOWN_ACCOUNT,
    ...(region === undefined ? {} : { defaultRegion: region }),
    ...(options.scrub === undefined ? {} : { scrub: options.scrub }),
  };

  const nodes = blocks.filter((block) => !isEdgeOnlyType(block.type));
  const drafts = (await Promise.all(nodes.map((block) => draftResource(instanceOfBlock(block), block.body, ctx)))).map(withResolvedAkas);
  const index = buildAliasIndex(drafts);

  // Data blocks contribute references only: something that points AT a data source points
  // at a query, so the edge is dropped, but a resource reached THROUGH one still resolves.
  const references = [...blocks, ...data]
    .flatMap(declaredReferences)
    .flatMap((reference) => {
      const fromId = index.byAddress.get(reference.from);
      if (fromId === undefined) return [];
      const target = resolveReference(fromId, null, reference, index);
      return target === undefined ? [] : [target];
    });
  const hints = referenceContainments(references);
  const containments = new Map(drafts.map((draft) => [draft.id, containmentOf(draft, index, hints.get(draft.id))] as const));

  const structural = [
    ...drafts.flatMap((draft) => attributeEdges(draft, index, ctx)),
    ...blocks.filter((block) => isEdgeOnlyType(block.type)).flatMap((block) => edgeOnlyEdges(instanceOfBlock(block), block.body, index, ctx)),
  ];
  const referenced = references.flatMap((target) => referenceEdges(target, ctx));
  const parents = new Set(Array.from(containments.values(), (containment) => containment.parentId));
  const finished = await Promise.all(drafts.map((draft) => finishResource(draft, ctx, containments.get(draft.id) ?? { parentId: null })));

  return {
    resources: finished.map((f) => f.resource).sort(byId),
    // A parent is already drawn as containment; a second `depends_on` edge over the same
    // pair would draw the same fact twice.
    relationships: dedupe([...structural, ...referenced]).filter(
      (edge) => !(edge.type === 'depends_on' && parents.has(edge.to) && containments.get(edge.from)?.parentId === edge.to),
    ),
    redactions: finished.flatMap((f) => f.redactions),
    unresolved: [
      ...blocks.flatMap(unresolvedOfBlock),
      ...modules.map((block) => ({ address: block.address, kind: 'module' as const, expression: String(block.body['source'] ?? ''), file: block.file })),
      ...data.map((block) => ({ address: block.address, kind: 'data' as const, expression: block.address, file: block.file })),
    ],
  };
};
