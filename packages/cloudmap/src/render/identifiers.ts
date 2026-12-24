// SPDX-License-Identifier: MIT

/**
 * Identifier derivation shared by the text writers (D2, Mermaid). Their grammars
 * take bare words, so an engine id becomes `[a-z0-9]+` — a host string never does:
 * only ids go through here, labels are quoted by each writer. The mapping is
 * deterministic and collision-free for one scene: ids that are already clean keep
 * their spelling, the others are assigned in sorted order and suffixed on a clash.
 */

/** Shape of every identifier the text writers emit. */
export const TEXT_ID_PATTERN = /^[a-z0-9]+$/;

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const strip = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * A unique `[a-z0-9]+` identifier per engine id.
 *
 * @param ids - Engine ids of one document; duplicates are collapsed.
 * @param reserved - Words of the target grammar an identifier must never equal.
 * @returns Engine id -> identifier, every value unique and matching {@link TEXT_ID_PATTERN}.
 */
export const textIdentifiers = (ids: readonly string[], reserved: ReadonlySet<string> = new Set()): ReadonlyMap<string, string> => {
  const unique = [...new Set(ids)].sort(byString);
  const taken = new Set<string>(reserved);
  const assigned = new Map<string, string>();
  const claim = (id: string): void => {
    const base = strip(id) === '' ? 'n' : strip(id);
    let candidate = base;
    let suffix = 2;
    while (taken.has(candidate)) {
      candidate = `${base}${String(suffix)}`;
      suffix += 1;
    }
    taken.add(candidate);
    assigned.set(id, candidate);
  };
  for (const id of unique.filter((id) => TEXT_ID_PATTERN.test(id))) claim(id);
  for (const id of unique.filter((id) => !TEXT_ID_PATTERN.test(id))) claim(id);
  return assigned;
};
