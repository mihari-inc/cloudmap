// SPDX-License-Identifier: MIT

/**
 * A deliberately tiny reader for the RBAC YAML this package ships.
 *
 * It is **not** a YAML parser: the package has no YAML dependency and does not
 * want one. It understands exactly the subset used by `k8s.yaml` — whole-line
 * comments, `---` document separators, `key: value` scalars, a `metadata:`
 * block and a `rules:` sequence whose members use flow sequences
 * (`verbs: ["get", "list"]`). Anything outside that subset raises
 * {@link CloudmapError} `E_POLICY_INVALID` rather than being silently ignored,
 * so a hand edit of the YAML that this reader cannot express fails the tests.
 */
import { CloudmapError } from '../errors.js';
import type { RbacDocument, RbacRule } from './types.js';

/** Error code raised when a shipped policy document cannot be read. */
export const POLICY_INVALID = 'E_POLICY_INVALID';

const RBAC_KINDS = new Set(['ClusterRole', 'Role']);
const FLOW_KEYS = new Set(['apiGroups', 'resources', 'verbs', 'resourceNames']);

const invalid: (message: string) => never = (message) => {
  throw new CloudmapError(POLICY_INVALID, `${POLICY_INVALID}: ${message}`);
};

/** Splits `"a: b"` into its key and its trimmed value; `null` when there is no colon. */
const splitEntry = (line: string): { readonly key: string; readonly value: string } | null => {
  const colon = line.indexOf(':');
  if (colon < 0) return null;
  return { key: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() };
};

/** Unquotes one scalar of a flow sequence: `"get"` → `get`, `""` → the empty string. */
const unquote = (item: string): string => {
  const trimmed = item.trim();
  const quoted = trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2;
  return quoted ? trimmed.slice(1, -1) : trimmed;
};

/** Reads a flow sequence such as `["get", "list"]` into its scalars. */
const readFlowSequence = (value: string, key: string): readonly string[] => {
  if (!value.startsWith('[') || !value.endsWith(']')) {
    invalid(`\`${key}\` must be a flow sequence such as ["get", "list"], got \`${value}\``);
  }
  const body = value.slice(1, -1).trim();
  return body === '' ? [] : body.split(',').map(unquote);
};

/** Strips whole-line comments and blank lines; a `#` inside a value is not a comment here. */
const significantLines = (text: string): readonly string[] =>
  text.split('\n').filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));

/** Returns a copy of `rule` with the flow sequence `key` replaced by `values`. */
const withField = (rule: RbacRule, key: string, values: readonly string[]): RbacRule =>
  key === 'resources'
    ? { ...rule, resources: values }
    : key === 'verbs'
      ? { ...rule, verbs: values }
      : key === 'resourceNames'
        ? { ...rule, resourceNames: values }
        : { ...rule, apiGroups: values };

/** Reads the `rules:` sequence; every member must start with `- apiGroups:`. */
const readRules = (lines: readonly string[]): readonly RbacRule[] =>
  lines.reduce<RbacRule[]>((rules, line) => {
    const isItem = line.trim().startsWith('- ');
    const entry = splitEntry(line.trim().replace(/^- /, ''));
    if (entry === null || !FLOW_KEYS.has(entry.key)) {
      return invalid(`unexpected line in \`rules:\` — \`${line.trim()}\``);
    }
    const values = readFlowSequence(entry.value, entry.key);
    if (isItem) {
      if (entry.key !== 'apiGroups') invalid('every rule must start with `apiGroups`');
      return [...rules, { apiGroups: values, resources: [], verbs: [], resourceNames: [] }];
    }
    const current = rules.at(-1);
    if (current === undefined) return invalid('a rule field appeared before any rule');
    return [...rules.slice(0, -1), withField(current, entry.key, values)];
  }, []);

/** Reads one document: its header scalars, its `metadata:` block and its `rules:` sequence. */
const readDocument = (lines: readonly string[]): RbacDocument => {
  const rulesAt = lines.findIndex((line) => line.trim() === 'rules:');
  const header = rulesAt < 0 ? lines : lines.slice(0, rulesAt);
  const scalars = new Map(
    header.map(splitEntry).flatMap((entry) => (entry === null ? [] : [[entry.key, entry.value]])),
  );
  const kind = scalars.get('kind') ?? '';
  if (!RBAC_KINDS.has(kind)) invalid(`unsupported kind \`${kind}\` — expected ClusterRole or Role`);
  const name = scalars.get('name');
  if (name === undefined || name === '') invalid(`document \`${kind}\` has no metadata.name`);
  return {
    apiVersion: scalars.get('apiVersion') ?? '',
    kind: kind as RbacDocument['kind'],
    name: name ?? '',
    namespace: scalars.get('namespace') ?? null,
    rules: rulesAt < 0 ? [] : readRules(lines.slice(rulesAt + 1)),
  };
};

/**
 * Parses the shipped RBAC YAML into typed documents.
 *
 * @param text - the contents of a `ClusterRole`/`Role` YAML file.
 * @returns one {@link RbacDocument} per `---`-separated document, in file order.
 * @throws CloudmapError `E_POLICY_INVALID` when the text leaves the supported subset.
 */
export const parseRbacDocuments = (text: string): readonly RbacDocument[] =>
  text
    .split(/^---\s*$/m)
    .map(significantLines)
    .filter((lines) => lines.length > 0)
    .map(readDocument);
