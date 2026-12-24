// SPDX-License-Identifier: MIT

/**
 * The shared builder behind every Terraform / OpenTofu importer: a list of
 * normalised instances in, one `declared` {@link Snapshot} out.
 *
 * The scrub runs here, before anything else touches an attribute: the paths the
 * document marked sensitive are stripped first, so neither the derived edges nor
 * the returned `raw` can carry them, and each resource body then goes through
 * `scrubRaw()` (per-type allowlist, sensitive key names, secret patterns, 32 KB
 * cap) and `scrubTags()`.
 */
import { contentHash } from '../model/ids.js';
import type { Relationship } from '../model/relationship.js';
import type { Resource, ScopeRef } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';
import { SNAPSHOT_SCHEMA, computeStats, validateSnapshot } from '../model/snapshot.js';
import type { Redaction } from '../scrub/index.js';
import { stripSensitivePaths } from '../scrub/sensitive-paths.js';
import { parseArn, readString } from './attributes.js';
import {
  addressEdges,
  attributeEdges,
  buildAliasIndex,
  containmentOf,
  edgeOnlyEdges,
  referenceContainments,
  referenceEdges,
  resolveReference,
} from './edges.js';
import type { AliasIndex, ReferenceTarget } from './edges.js';
import { isEdgeOnlyType } from './inframap-rules.js';
import { draftResource, finishResource } from './resource.js';
import type { BuildContext, FinishedResource, ResourceDraft } from './resource.js';
import type { BuildInput, ImportOptions, TerraformImport, TfAttributes, TfInstance } from './types.js';

/** Account used when no ARN in the document reveals one. */
export const UNKNOWN_ACCOUNT = 'tf:declared';

interface SafeInstance {
  readonly instance: TfInstance;
  readonly attributes: TfAttributes;
  /** What pass 0 removed, before the resource id is known. */
  readonly redactions: readonly Redaction[];
}

/** Pass 0: remove every path the document marked sensitive, before any read. */
const desensitise = (instance: TfInstance): SafeInstance => {
  const step = stripSensitivePaths(instance.attributes, instance.sensitivePaths);
  return { instance, attributes: step.value as TfAttributes, redactions: step.redactions };
};

/** The account most ARNs in the document belong to; ties resolve to the smallest string. */
const inferAccount = (safe: readonly SafeInstance[]): string | undefined => {
  const counts = new Map<string, number>();
  for (const { attributes } of safe) {
    const arn = readString(attributes, 'arn');
    const account = arn === undefined ? undefined : parseArn(arn)?.account;
    if (account !== undefined && account !== '') counts.set(account, (counts.get(account) ?? 0) + 1);
  }
  return Array.from(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
};

const scopesOf = (resources: readonly Resource[]): readonly ScopeRef[] => {
  const seen = new Map<string, ScopeRef>();
  for (const resource of resources) {
    const key = `${resource.scope.provider}|${resource.scope.account}`;
    if (!seen.has(key)) seen.set(key, { provider: resource.scope.provider, externalId: resource.scope.account });
  }
  return Array.from(seen.values()).sort((a, b) => (a.provider + a.externalId < b.provider + b.externalId ? -1 : 1));
};

const pairKeys = (a: string, b: string): readonly string[] => [`${a}|${b}`, `${b}|${a}`];

/** Structural pairs (containment and attribute edges) that make a `depends_on` edge redundant. */
const coveredPairs = (drafts: readonly ResourceDraft[], parents: ReadonlyMap<string, string | null>, edges: readonly Relationship[]): ReadonlySet<string> => {
  const covered = new Set<string>();
  for (const draft of drafts) {
    const parent = parents.get(draft.id);
    if (parent !== undefined && parent !== null) for (const key of pairKeys(draft.id, parent)) covered.add(key);
  }
  for (const edge of edges) for (const key of pairKeys(edge.from, edge.to)) covered.add(key);
  return covered;
};

const dedupe = (relationships: readonly Relationship[]): readonly Relationship[] => {
  const seen = new Map<string, Relationship>();
  for (const rel of relationships) if (!seen.has(rel.key)) seen.set(rel.key, rel);
  return Array.from(seen.values()).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
};

/** `depends_on` edges every instance lists explicitly; these carry no attribute and stay generic. */
const dependencyEdges = (safe: readonly SafeInstance[], index: AliasIndex, ctx: BuildContext): readonly Relationship[] =>
  safe.flatMap(({ instance }) => {
    const fromId = index.byAddress.get(instance.address);
    return fromId === undefined ? [] : addressEdges(fromId, instance.indexKey, instance.dependencies, index, ctx);
  });

/**
 * Every `configuration` reference of the document resolved onto engine ids, one
 * per referring instance: a reference is written against a configuration
 * address, so a `count`ed resource contributes one target per instance.
 */
const resolvedReferences = (input: BuildInput, safe: readonly SafeInstance[], index: AliasIndex): readonly ReferenceTarget[] => {
  const byConfigAddress = new Map<string, TfInstance[]>();
  for (const { instance } of safe) {
    for (const key of new Set([instance.configAddress, instance.address])) {
      byConfigAddress.set(key, [...(byConfigAddress.get(key) ?? []), instance]);
    }
  }
  return (input.references ?? []).flatMap((reference) =>
    (byConfigAddress.get(reference.from) ?? []).flatMap((instance) => {
      const fromId = index.byAddress.get(instance.address);
      return fromId === undefined ? [] : (resolveReference(fromId, instance.indexKey, reference, index) ?? []);
    }),
  );
};

/** Pass-0 removals (stamped with the resource id once known) followed by the per-resource scrub removals. */
const collectRedactions = (
  safe: readonly SafeInstance[],
  drafts: readonly ResourceDraft[],
  finished: readonly FinishedResource[],
): readonly Redaction[] => {
  const idByAddress = new Map(drafts.map((draft) => [draft.instance.address, draft.id] as const));
  const stripped = safe.flatMap(({ instance, redactions }) => {
    const resourceId = idByAddress.get(instance.address);
    return redactions.map((r) => ({ ...r, field: 'raw' as const, ...(resourceId === undefined ? {} : { resourceId }) }));
  });
  return [...stripped, ...finished.flatMap((f) => f.redactions)];
};

/** Builds the `declared` snapshot of one parsed document. */
export const buildSnapshot = async (input: BuildInput, options: ImportOptions = {}): Promise<TerraformImport> => {
  const takenAt = options.takenAt ?? new Date().toISOString();
  const safe = input.instances.map(desensitise);
  const ctx: BuildContext = {
    source: input.source,
    ...(input.format === undefined ? {} : { format: input.format }),
    observedAt: options.observedAt ?? takenAt,
    defaultAccount: options.account ?? inferAccount(safe) ?? (input.lineage === undefined ? UNKNOWN_ACCOUNT : `tf:${input.lineage}`),
    ...(options.region === undefined ? {} : { defaultRegion: options.region }),
    ...(options.scrub === undefined ? {} : { scrub: options.scrub }),
  };
  const nodes = safe.filter(({ instance }) => !isEdgeOnlyType(instance.type));
  const drafts = await Promise.all(nodes.map(({ instance, attributes }) => draftResource(instance, attributes, ctx)));
  const index = buildAliasIndex(drafts);
  const references = resolvedReferences(input, safe, index);
  const hints = referenceContainments(references);

  const containments = new Map(drafts.map((draft) => [draft.id, containmentOf(draft, index, hints.get(draft.id))] as const));
  const structural = [
    ...drafts.flatMap((draft) => attributeEdges(draft, index, ctx)),
    ...safe
      .filter(({ instance }) => isEdgeOnlyType(instance.type))
      .flatMap(({ instance, attributes }) => edgeOnlyEdges(instance, attributes, index, ctx)),
  ];
  const parents = new Map(Array.from(containments, ([id, c]) => [id, c.parentId] as const));
  const referenced = references.flatMap((target) => referenceEdges(target, ctx));
  // A typed reference edge covers its pair exactly as an attribute edge does: on a plan taken
  // against an empty state no attribute is computed, so the reference is the only thing that
  // types the pair and an explicit `depends_on` naming it must still be swallowed.
  const covered = coveredPairs(drafts, parents, [...structural, ...referenced.filter((edge) => edge.type !== 'depends_on')]);
  const declared = [...dependencyEdges(safe, index, ctx), ...referenced].filter(
    (edge) => edge.type !== 'depends_on' || !covered.has(`${edge.from}|${edge.to}`),
  );

  const finished = await Promise.all(
    drafts.map((draft) => finishResource(draft, ctx, containments.get(draft.id) ?? { parentId: null })),
  );
  const resources = finished.map((f) => f.resource).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const relationships = dedupe([...structural, ...declared]);
  const redactions = collectRedactions(safe, drafts, finished);
  const ref = options.ref ?? input.ref;
  const snapshot: Snapshot = {
    schema: SNAPSHOT_SCHEMA,
    id: await contentHash({ resources, relationships }),
    takenAt,
    kind: 'declared',
    ...(ref === undefined ? {} : { ref }),
    scopes: [...scopesOf(resources)],
    coverage: [],
    resources,
    relationships: [...relationships],
    stats: computeStats(resources, relationships),
  };
  validateSnapshot(snapshot);
  return { snapshot, redactions };
};
