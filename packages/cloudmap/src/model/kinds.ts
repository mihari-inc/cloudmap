// SPDX-License-Identifier: MIT

/**
 * Cloudmap-owned taxonomy: every provider-native `type` is mapped by the
 * registry onto one `kind` and one `category`. Both are open unions (§ docs/model.md):
 * the lists below are the documented values, additions within a major are
 * non-breaking and consumers treat unlisted values as `unknown`.
 */

/** Documented kinds (open union — see {@link Kind}). */
export const KNOWN_KINDS = Object.freeze([
  'organization',
  'account',
  'folder',
  'resource_group',
  'region',
  'availability_zone',
  'network',
  'subnet',
  'network_interface',
  'ip_address',
  'route_table',
  'route',
  'internet_gateway',
  'nat_gateway',
  'vpn_gateway',
  'customer_gateway',
  'transit_gateway',
  'dx_connection',
  'gateway',
  'peering',
  'security_group',
  'network_acl',
  'firewall_rule',
  'load_balancer',
  'target_group',
  'cdn',
  'api',
  'dns_zone',
  'dns_record',
  'certificate',
  'instance',
  'instance_group',
  'container_cluster',
  'node_pool',
  'k8s_node',
  'k8s_namespace',
  'k8s_workload',
  'k8s_pod',
  'k8s_service',
  'k8s_ingress',
  'container',
  'function',
  'database',
  'cache',
  'queue',
  'topic',
  'stream',
  'bucket',
  'volume',
  'snapshot',
  'image',
  'registry',
  'secret',
  'key',
  'iam_role',
  'iam_user',
  'iam_policy',
  'unknown',
] as const);

/** One of the documented kinds. */
export type KnownKind = (typeof KNOWN_KINDS)[number];

/** Open union: a documented kind or any future value (treated as `unknown` by consumers). */
export type Kind = KnownKind | (string & {});

/** The kind assigned to every unregistered type. */
export const UNKNOWN_KIND: KnownKind = 'unknown';

/** The 13 documented categories (open union — see {@link Category}). */
export const KNOWN_CATEGORIES = Object.freeze([
  'compute',
  'storage',
  'networking',
  'database',
  'messaging',
  'security',
  'access_control',
  'dns',
  'management',
  'monitoring',
  'devops',
  'ai',
  'unknown',
] as const);

/** One of the documented categories. */
export type KnownCategory = (typeof KNOWN_CATEGORIES)[number];

/** Open union: a documented category or any future value. */
export type Category = KnownCategory | (string & {});

/** The category assigned when neither the kind nor the service gives one. */
export const UNKNOWN_CATEGORY: KnownCategory = 'unknown';

/** Category of every documented kind. */
export const KIND_CATEGORY: Readonly<Record<KnownKind, KnownCategory>> = Object.freeze({
  organization: 'management',
  account: 'management',
  folder: 'management',
  resource_group: 'management',
  region: 'management',
  availability_zone: 'networking',
  network: 'networking',
  subnet: 'networking',
  network_interface: 'networking',
  ip_address: 'networking',
  route_table: 'networking',
  route: 'networking',
  internet_gateway: 'networking',
  nat_gateway: 'networking',
  vpn_gateway: 'networking',
  customer_gateway: 'networking',
  transit_gateway: 'networking',
  dx_connection: 'networking',
  gateway: 'networking',
  peering: 'networking',
  security_group: 'security',
  network_acl: 'security',
  firewall_rule: 'security',
  load_balancer: 'networking',
  target_group: 'networking',
  cdn: 'networking',
  api: 'networking',
  dns_zone: 'dns',
  dns_record: 'dns',
  certificate: 'security',
  instance: 'compute',
  instance_group: 'compute',
  container_cluster: 'compute',
  node_pool: 'compute',
  k8s_node: 'compute',
  k8s_namespace: 'management',
  k8s_workload: 'compute',
  k8s_pod: 'compute',
  k8s_service: 'networking',
  k8s_ingress: 'networking',
  container: 'compute',
  function: 'compute',
  database: 'database',
  cache: 'database',
  queue: 'messaging',
  topic: 'messaging',
  stream: 'messaging',
  bucket: 'storage',
  volume: 'storage',
  snapshot: 'storage',
  image: 'storage',
  registry: 'devops',
  secret: 'security',
  key: 'security',
  iam_role: 'access_control',
  iam_user: 'access_control',
  iam_policy: 'access_control',
  unknown: 'unknown',
});

const KIND_SET: ReadonlySet<string> = new Set(KNOWN_KINDS);
const CATEGORY_SET: ReadonlySet<string> = new Set(KNOWN_CATEGORIES);

/** Type guard for documented kinds. */
export const isKnownKind = (value: string): value is KnownKind => KIND_SET.has(value);

/** Type guard for documented categories. */
export const isKnownCategory = (value: string): value is KnownCategory => CATEGORY_SET.has(value);

/** Category of a kind; `unknown` for any undocumented kind. */
export const categoryOf = (kind: Kind): KnownCategory => (isKnownKind(kind) ? KIND_CATEGORY[kind] : UNKNOWN_CATEGORY);
