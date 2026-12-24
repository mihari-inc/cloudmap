// SPDX-License-Identifier: MIT

/**
 * Detects a provider's TYPE TABLE inside built browser artefacts.
 *
 * The Azure and Google Cloud tables are loaded on demand (see
 * `packages/cloudmap/src/registry/lazy.ts`): a browser that opens an AWS map must not
 * download 5.5 kB gzip of ARM and Google API rows it will never look at. That split is
 * invisible in the source — one stray `import` of the barrel re-attaches both tables to
 * the viewer's closure, and nothing about the build would say so. So the rule is stated
 * where it can be checked: over the emitted files, by the shape a table row has.
 *
 * The marker is NOT unique to the tables, and a reader must know that before trusting a
 * green run: `src/graph/containment.ts` carries 8 Azure and 7 Google provider-native type
 * strings of its own (`microsoft.containerservice/managedclusters`,
 * `container.googleapis.com/NodePool`, …) and its chunk matches both patterns. What makes
 * the check meaningful is therefore the COUNT and the chunk it lands in, not the mere
 * presence of a match — a re-attached table brings hundreds of rows, not fifteen
 * hand-written constants. Tighten this if containment's list ever grows towards a table's
 * size.
 *
 * The markers are the shape of a provider-native TYPE, not of a namespace: Azure rows
 * read `microsoft.compute/virtualmachines` and Google rows `compute.googleapis.com/Instance`.
 * The small category-fallback maps (`registry/service-categories.ts`) stay eager on
 * purpose — they are what makes an unloaded type degrade to its own provider's category
 * glyph instead of a neighbour's icon — and they key on the namespace alone, so they do
 * not match.
 */

/** Provider id -> the regex that only its type table matches. */
export const PROVIDER_TABLE_MARKERS = Object.freeze({
  azure: /microsoft\.[a-z0-9]+\//i,
  gcp: /[a-z0-9-]+\.googleapis\.com\//i,
});

/**
 * Which lazily-split provider tables a set of files still contains.
 *
 * @param {readonly string[]} files paths to read
 * @param {(file: string) => string} read file reader (injected so this stays testable without a build)
 * @returns {readonly {file: string, provider: string}[]} one row per (file, provider) hit, sorted
 */
export const providerTableHits = (files, read) =>
  Object.freeze(
    files
      .flatMap((file) => {
        const source = read(file);
        return Object.entries(PROVIDER_TABLE_MARKERS)
          .filter(([, marker]) => marker.test(source))
          .map(([provider]) => ({ file, provider }));
      })
      .sort((a, b) => a.file.localeCompare(b.file) || a.provider.localeCompare(b.provider)),
  );
