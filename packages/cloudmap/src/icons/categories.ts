// SPDX-License-Identifier: MIT

/**
 * Tier-1 glyph tables: the fallback icon of every documented kind and category
 * (taxonomy tables of the architecture notes). Refs point at symbols of
 * `tier1.generated.ts`; a test asserts every entry resolves.
 */
import type { Category, Kind, KnownCategory, KnownKind } from '../model/kinds.js';
import { isKnownCategory, isKnownKind } from '../model/kinds.js';
import type { IconRef } from './symbol.js';

/** Glyph of every documented category (used when the kind has no glyph). */
export const CATEGORY_GLYPH: Readonly<Record<KnownCategory, IconRef>> = Object.freeze({
  compute: 'lu:cpu',
  storage: 'lu:hard-drive',
  networking: 'lu:network',
  database: 'lu:database',
  messaging: 'lu:mail',
  security: 'lu:shield',
  access_control: 'lu:key-round',
  dns: 'cb:dns-services',
  management: 'lu:building',
  monitoring: 'lu:activity',
  devops: 'lu:git-branch',
  ai: 'lu:brain',
  unknown: 'lu:box',
});

/** Glyph of every documented kind. */
export const KIND_GLYPH: Readonly<Record<KnownKind, IconRef>> = Object.freeze({
  organization: 'lu:building-2',
  account: 'lu:building',
  folder: 'lu:folder',
  resource_group: 'lu:folder',
  region: 'lu:globe',
  availability_zone: 'lu:map-pin',
  network: 'cb:virtual-private-cloud',
  subnet: 'lu:network',
  network_interface: 'lu:plug',
  ip_address: 'lu:globe',
  route_table: 'lu:route',
  route: 'lu:route',
  internet_gateway: 'cb:gateway',
  nat_gateway: 'cb:gateway',
  vpn_gateway: 'cb:vpn',
  customer_gateway: 'cb:vpn-connection',
  transit_gateway: 'lu:waypoints',
  dx_connection: 'cb:direct-link',
  gateway: 'cb:gateway',
  peering: 'lu:waypoints',
  security_group: 'lu:shield',
  network_acl: 'cb:subnet-acl-rules',
  firewall_rule: 'cb:firewall',
  load_balancer: 'cb:load-balancer-vpc',
  target_group: 'lu:target',
  cdn: 'cb:content-delivery-network',
  api: 'cb:api-1',
  dns_zone: 'cb:dns-services',
  dns_record: 'cb:dns-services',
  certificate: 'cb:certificate',
  instance: 'cb:virtual-machine',
  instance_group: 'lu:layers',
  container_cluster: 'k8s:control-plane',
  node_pool: 'cb:autoscaling',
  k8s_node: 'k8s:node',
  k8s_namespace: 'k8s:ns',
  k8s_workload: 'k8s:deploy',
  k8s_pod: 'k8s:pod',
  k8s_service: 'k8s:svc',
  k8s_ingress: 'k8s:ing',
  container: 'lu:box',
  function: 'cb:function',
  database: 'cb:data-base',
  cache: 'lu:memory-stick',
  queue: 'cb:queued',
  topic: 'lu:mail',
  stream: 'cb:flow-data',
  bucket: 'cb:object-storage',
  volume: 'cb:block-storage',
  snapshot: 'lu:camera',
  image: 'lu:disc',
  registry: 'cb:container-registry',
  secret: 'lu:lock',
  key: 'lu:key',
  iam_role: 'lu:key-round',
  iam_user: 'lu:user',
  iam_policy: 'lu:scroll-text',
  unknown: 'lu:box',
});

/** Glyph of a kind; `undefined` for undocumented kinds (callers fall back to the category). */
export const glyphForKind = (kind: Kind): IconRef | undefined => (isKnownKind(kind) ? KIND_GLYPH[kind] : undefined);

/** Glyph of a category; the `unknown` glyph for undocumented categories. Never `undefined`. */
export const glyphForCategory = (category: Category): IconRef =>
  isKnownCategory(category) ? CATEGORY_GLYPH[category] : CATEGORY_GLYPH.unknown;
