// SPDX-License-Identifier: MIT

/** Types of the per-type raw allowlist (kept in their own file so the tables need no logic import). */

/** Keep everything under the type (after the sensitive-path, key and pattern passes). */
export const KEEP_ALL = '*';

/**
 * What survives in `raw` for one type. `keep` lists dotted paths; `[]` steps
 * into every element of an array (`containerDefinitions[].image`). A path
 * keeps the whole subtree under it. Segments are matched case- and
 * separator-insensitively. `keysOnly` names kept maps whose values are
 * replaced by the redaction marker; `keyPrefixes` restricts a kept map to keys
 * starting with one of the prefixes.
 */
export interface RawAllowlistRule {
  readonly keep: readonly string[];
  readonly keysOnly?: readonly string[];
  readonly keyPrefixes?: Readonly<Record<string, readonly string[]>>;
}

/** Rules keyed by type: CloudFormation name for AWS, version-less `group/Kind` for Kubernetes, `cm::` for synthetic types. */
export type RawAllowlist = Readonly<Record<string, RawAllowlistRule>>;
