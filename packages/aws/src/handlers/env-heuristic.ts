// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * The environment-variable heuristic of 05-TECH-DOC.md §7.1, and its contract.
 *
 * `lambda:GetFunctionConfiguration` and `ecs:DescribeTaskDefinition` return
 * plaintext environment variables, which is the most common place customers keep
 * database passwords and API keys. This module is the only place a value is ever
 * read, and it does three things with it:
 *
 * 1. keeps the variable NAMES, which become the node's `envNames`;
 * 2. turns a value that *looks like* an ARN or an AWS endpoint into a pending
 *    edge, resolved later against the scan's alias index;
 * 3. discards everything else, immediately.
 *
 * A value never reaches a `Resource`, a `Relationship`, `raw`, `rawHash`,
 * `coverage` or a log line: the only thing that survives a match is the engine
 * id of the resource the value named. `--no-env-heuristic` skips the two calls
 * entirely, at the cost of these `depends_on` edges.
 */
import { isArn } from '../arn.js';
import type { PendingEdge } from './runtime.js';

/** What {@link envEdges} extracts from one environment map. */
export interface EnvExtract {
  /** Variable names, sorted; safe to store. */
  readonly names: readonly string[];
  /** Edges keyed by the value; the value is dropped as soon as they are resolved. */
  readonly pending: readonly PendingEdge[];
}

/** Hosts that make a value worth matching against the alias index. */
const ENDPOINT_PATTERN = /\.(amazonaws\.com|amazonaws\.com\.cn|cloudfront\.net)$/i;

const hostOf = (value: string): string | undefined => {
  const withoutScheme = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const host = (withoutScheme.split('/')[0] ?? '').split(':')[0] ?? '';
  return host === '' ? undefined : host;
};

/** `true` when a value can name an AWS resource, so it is worth one index lookup. */
export const isResourceReference = (value: string): boolean => {
  if (isArn(value)) return true;
  const host = hostOf(value);
  return host !== undefined && ENDPOINT_PATTERN.test(host);
};

/**
 * Reads one environment map.
 *
 * @param from - engine id of the function or service that declares the variables.
 * @param variables - name → value, as the API returned them.
 * @returns the names to store and the pending `depends_on` edges to resolve.
 */
export const envEdges = (from: string, variables: Readonly<Record<string, string>>): EnvExtract => {
  const entries = Object.entries(variables);
  const pending = entries.flatMap(([, value]) =>
    isResourceReference(value) ? [{ type: 'depends_on' as const, from, toAka: value, confidence: 'inferred' as const }] : [],
  );
  return { names: entries.map(([name]) => name).sort(), pending };
};

/** `[{ name, value }]` (ECS) → `{ name: value }`; entries without a name are skipped. */
export const envMapOf = (
  entries: readonly { readonly name?: string | undefined; readonly value?: string | undefined }[],
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    entries.flatMap((entry) => (entry.name === undefined || entry.name === '' ? [] : [[entry.name, entry.value ?? '']])),
  );
