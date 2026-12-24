// SPDX-License-Identifier: MIT

/**
 * Containment, straight out of CAI's `ancestors[]`.
 *
 * Cloud Asset Inventory already knows where an asset sits: every asset carries
 * the chain `projects/… → folders/… → organizations/…`, innermost first. So
 * folder and project nesting costs one field read, and this package never
 * parses a resource name to guess a parent — a name tells you the project an
 * asset was created in, never which folder that project was later moved to.
 *
 * The organization, the folders and the projects themselves are rarely returned
 * by a resource search, so {@link scopeRows} synthesises one asset per distinct
 * ancestor, giving the tree its interior nodes and its root.
 */
import type { GcpAsset } from './cai-types.js';

/** Kinds of ancestor CAI names, innermost first. */
export const ANCESTOR_KINDS: readonly ['project', 'folder', 'organization'] = Object.freeze(['project', 'folder', 'organization'] as const);

/** One parsed ancestor of a CAI ancestry chain. */
export interface Ancestor {
  readonly kind: (typeof ANCESTOR_KINDS)[number];
  /** Project id or number, folder number, organization number — never the `kind/` prefix. */
  readonly id: string;
}

/** CAI asset type of each ancestor kind, and the only three scope types this package emits. */
export const SCOPE_ASSET_TYPES: Readonly<Record<Ancestor['kind'], string>> = Object.freeze({
  organization: 'cloudresourcemanager.googleapis.com/Organization',
  folder: 'cloudresourcemanager.googleapis.com/Folder',
  project: 'cloudresourcemanager.googleapis.com/Project',
});

const PREFIXES: Readonly<Record<string, Ancestor['kind']>> = Object.freeze({
  projects: 'project',
  folders: 'folder',
  organizations: 'organization',
});

/** Resource Manager host every synthesised scope row is named under. */
export const SCOPE_HOST = '//cloudresourcemanager.googleapis.com';

/**
 * Parses one `projects/x`, `folders/y` or `organizations/z` ancestor.
 *
 * @param ancestor - one entry of a CAI `ancestors[]` chain.
 * @returns the parsed ancestor, or `undefined` for anything else (a billing
 * account, say) — refused rather than guessed at.
 */
export const parseAncestor = (ancestor: string): Ancestor | undefined => {
  const slash = ancestor.indexOf('/');
  if (slash <= 0 || slash === ancestor.length - 1) return undefined;
  const kind = PREFIXES[ancestor.slice(0, slash)];
  return kind === undefined ? undefined : { kind, id: ancestor.slice(slash + 1) };
};

/** `true` when the asset *is* a scope (an organization, a folder or a project). */
export const isScopeAsset = (assetType: string): boolean =>
  Object.values(SCOPE_ASSET_TYPES).includes(assetType);

/**
 * The parsed ancestry of an asset, innermost first, unparseable entries dropped.
 *
 * @param asset - a discovered asset.
 * @returns the chain: the asset's own project first, its organization last.
 */
export const ancestorChain = (asset: GcpAsset): readonly Ancestor[] =>
  asset.ancestors.flatMap((entry) => {
    const parsed = parseAncestor(entry);
    return parsed === undefined ? [] : [parsed];
  });

/**
 * The ancestor that contains an asset.
 *
 * A scope asset's own ancestry starts with itself, so its parent is the next
 * entry up; every other asset is contained by the first entry, its project.
 *
 * @param asset - a discovered or synthesised asset.
 * @returns the containing ancestor, or `undefined` for the organization root.
 */
export const parentAncestor = (asset: GcpAsset): Ancestor | undefined => {
  const chain = ancestorChain(asset);
  return isScopeAsset(asset.assetType) ? chain[1] : chain[0];
};

/** Full resource name of a scope, as Resource Manager names it. */
export const scopeFullName = (ancestor: Ancestor): string => `${SCOPE_HOST}/${ancestor.kind}s/${ancestor.id}`;

/** Rank used to order synthesised rows outermost first, so a parent is always emitted before its child. */
const RANK: Readonly<Record<Ancestor['kind'], number>> = Object.freeze({ organization: 0, folder: 1, project: 2 });

/**
 * One synthesised asset per distinct ancestor of `assets`.
 *
 * Each row carries the ancestry tail it was seen under, so the containment pass
 * links folder to folder and project to folder with no extra lookup. Ancestors
 * already present as real assets in the input are left alone.
 *
 * @param assets - the discovered assets.
 * @returns the scope rows, organizations first, then folders, then projects,
 * each group ordered by id so a snapshot is byte-stable.
 */
export const scopeRows = (assets: readonly GcpAsset[]): readonly GcpAsset[] => {
  const seen = new Set(assets.map((asset) => asset.name));
  const rows = new Map<string, GcpAsset>();
  for (const asset of assets) {
    asset.ancestors.forEach((entry, index) => {
      const parsed = parseAncestor(entry);
      if (parsed === undefined) return;
      const name = scopeFullName(parsed);
      if (seen.has(name) || rows.has(name)) return;
      rows.set(name, {
        name,
        assetType: SCOPE_ASSET_TYPES[parsed.kind],
        ancestors: asset.ancestors.slice(index),
        displayName: parsed.id,
      });
    });
  }
  const parsedKind = (asset: GcpAsset): Ancestor['kind'] =>
    asset.assetType === SCOPE_ASSET_TYPES.organization ? 'organization' : asset.assetType === SCOPE_ASSET_TYPES.folder ? 'folder' : 'project';
  return Object.freeze(
    [...rows.values()].sort((a, b) => RANK[parsedKind(a)] - RANK[parsedKind(b)] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  );
};
