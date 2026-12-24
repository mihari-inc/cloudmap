// SPDX-License-Identifier: MIT

/**
 * Typed view over `gcp.yaml`, the least-privilege Google Cloud grant of the agent.
 *
 * As with the Kubernetes RBAC, the text is embedded here as {@link GCP_ROLES_YAML}
 * rather than read from disk — the package targets bundlers as well as Node, and
 * no bundler inlines a `.yaml` import. `gcp.yaml` stays in the tree so an
 * operator can read it on its own, and `gcp.test.ts` asserts the two are byte
 * for byte identical.
 *
 * The document is a list of two predefined roles. It is parsed by the tiny
 * scanner below rather than by a YAML library: the engine ships no YAML parser
 * in its production tree, and the grammar of a list of role names does not
 * justify adding one.
 */
import { CloudmapError } from '../errors.js';

/** Error code raised when the shipped Google Cloud grant fails its own guard rails. */
export const GCP_POLICY_INVALID = 'E_POLICY_INVALID';

/** Prefix of every predefined Google Cloud role. */
const ROLE_PREFIX = 'roles/';

/** The only roles the agent is ever granted, in the order the document lists them. */
export const GCP_ROLES: readonly string[] = Object.freeze(['roles/cloudasset.viewer', 'roles/browser']);

/**
 * Roles that would hand the agent a data plane. None of them may appear in the
 * shipped document: `viewer` alone reads object metadata, table data and log
 * entries across the whole scope, which is exactly what this product promises
 * never to do.
 */
export const GCP_FORBIDDEN_ROLES: readonly string[] = Object.freeze([
  'roles/viewer',
  'roles/editor',
  'roles/owner',
  'roles/storage.objectViewer',
  'roles/bigquery.dataViewer',
  'roles/logging.viewer',
  'roles/secretmanager.secretAccessor',
]);

/** The shipped grant, byte for byte identical to `gcp.yaml`. */
export const GCP_ROLES_YAML: string = "# Least-privilege read access for the cloudmap Google Cloud agent.\n#\n# Two predefined roles, granted to the agent's service account on the\n# organization (or the folder) it discovers:\n#\n#   roles/cloudasset.viewer  Read Cloud Asset Inventory: search and list the\n#                            asset metadata of the scope. It carries no read of\n#                            any resource body, object, row or log line.\n#   roles/browser            Read the resource hierarchy: the organization, its\n#                            folders and its projects, with their display names.\n#                            Without it the tree comes back as bare numbers.\n#\n# Neither role reaches a data plane. No storage.objects.get, no\n# bigquery.tables.getData, no logging.logEntries.list, no secretmanager\n# .versions.access. The agent reads the shape of the estate and nothing in it.\n#\n# A custom role is deliberately not shipped: the two predefined roles are\n# reviewed by Google, they change under review, and every permission they carry\n# is a read of inventory metadata.\n#\n# Grant with:\n#   gcloud organizations add-iam-policy-binding ORG_ID \\\n#     --member=\"serviceAccount:AGENT_SA\" --role=\"roles/cloudasset.viewer\"\n#   gcloud organizations add-iam-policy-binding ORG_ID \\\n#     --member=\"serviceAccount:AGENT_SA\" --role=\"roles/browser\"\nroles:\n  - roles/cloudasset.viewer\n  - roles/browser\n";

const LIST_ITEM = '- ';

/** Reads the `roles:` list of the shipped document; comments and blank lines are ignored. */
const parseRoles = (yaml: string): readonly string[] => {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => line.trim() === 'roles:');
  if (start < 0) throw new CloudmapError(GCP_POLICY_INVALID, `${GCP_POLICY_INVALID}: the shipped Google Cloud grant has no \`roles:\` list`);
  const roles: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (!trimmed.startsWith(LIST_ITEM)) break;
    roles.push(trimmed.slice(LIST_ITEM.length).trim());
  }
  return Object.freeze(roles);
};

const roles = parseRoles(GCP_ROLES_YAML);

/**
 * The shipped grant text.
 *
 * @returns the contents of `gcp.yaml`, newline-terminated.
 */
export const gcpRolesYaml = (): string => GCP_ROLES_YAML;

/**
 * The roles the shipped grant contains.
 *
 * @returns the role names, in document order.
 */
export const gcpRoles = (): readonly string[] => roles;

/**
 * Guard rails over the shipped grant.
 *
 * @returns one human-readable message per violation; empty for a grant that passes.
 */
export const validateGcpRoles = (granted: readonly string[] = roles): readonly string[] => {
  const violations: string[] = [];
  if (granted.length === 0) violations.push('the grant lists no role');
  for (const role of granted) {
    if (!role.startsWith(ROLE_PREFIX)) violations.push(`"${role}" is not a role name`);
    if (GCP_FORBIDDEN_ROLES.includes(role)) violations.push(`"${role}" reaches a data plane and is never granted`);
  }
  for (const expected of GCP_ROLES) {
    if (!granted.includes(expected)) violations.push(`the grant lost "${expected}"`);
  }
  return Object.freeze(violations);
};
