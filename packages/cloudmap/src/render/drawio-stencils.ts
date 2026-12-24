// SPDX-License-Identifier: MIT

/**
 * The draw.io stencil catalogue: the built-in shape ids diagrams.net resolves for
 * the four provider libraries, keyed by cloudmap kind. Every value names a stencil
 * that ships inside draw.io itself, so an exported file needs no artwork of ours —
 * the vendor stencils draw their own glyphs (and their own colours: nothing here
 * is a colour, and the writer adds none).
 *
 * Families: `aws4` (`shape=mxgraph.aws4.*`), `azure2` (`img/lib/azure2/<category>/<Name>.svg`
 * images), `gcp2` (`shape=mxgraph.gcp2.*`) and `kubernetes` (`prIcon=<name>`). A kind a
 * family does not name falls back to the writer's inlined glyph.
 *
 * This table is hand-curated: the repository vendors neither the `@aws/pdk`
 * generated shape list nor the drawio-ai-kit catalogue JSON (06 P3-PKG-1), so the
 * catalogue test checks the naming grammar and kind coverage, not a third-party file.
 */

/** The four stencil libraries draw.io ships. */
export type StencilFamily = 'aws4' | 'azure2' | 'gcp2' | 'kubernetes';

/** Provider ids and vendor icon-ref prefixes -> stencil family. */
export const STENCIL_FAMILIES: Readonly<Record<string, StencilFamily>> = Object.freeze({
  aws: 'aws4',
  azure: 'azure2',
  gcp: 'gcp2',
  kubernetes: 'kubernetes',
  k8s: 'kubernetes',
});

/** aws4 group icons (`shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.<name>`), for containers. */
export const AWS4_GROUP_ICONS: Readonly<Record<string, string>> = Object.freeze({
  organization: 'group_aws_cloud',
  account: 'group_account',
  region: 'group_region',
  network: 'group_vpc',
  security_group: 'group_security_group',
  instance_group: 'group_auto_scaling_group',
});

/** aws4 containers drawn as a plain group (no icon). */
export const AWS4_PLAIN_GROUPS: readonly string[] = Object.freeze(['subnet', 'folder', 'resource_group']);

/** aws4 service icons (`shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.<name>`), for leaves. */
export const AWS4_RESOURCE_ICONS: Readonly<Record<string, string>> = Object.freeze({
  instance: 'ec2',
  function: 'lambda',
  database: 'rds',
  cache: 'elasticache',
  queue: 'sqs',
  topic: 'sns',
  stream: 'kinesis',
  load_balancer: 'elastic_load_balancing',
  target_group: 'elastic_load_balancing',
  container_cluster: 'eks',
  node_pool: 'eks',
  container: 'ecs',
  registry: 'elastic_container_registry',
  cdn: 'cloudfront',
  dns_zone: 'route_53',
  dns_record: 'route_53',
  api: 'api_gateway',
  certificate: 'certificate_manager',
  secret: 'secrets_manager',
  key: 'key_management_service',
  image: 'ec2',
  k8s_workload: 'eks',
  k8s_pod: 'eks',
  k8s_service: 'eks',
  k8s_ingress: 'eks',
  k8s_node: 'ec2',
  k8s_namespace: 'eks',
});

/** aws4 resource shapes drawn directly (`shape=mxgraph.aws4.<name>`), for network gadgets. */
export const AWS4_SHAPES: Readonly<Record<string, string>> = Object.freeze({
  internet_gateway: 'internet_gateway',
  nat_gateway: 'nat_gateway',
  vpn_gateway: 'vpn_gateway',
  customer_gateway: 'customer_gateway',
  transit_gateway: 'transit_gateway',
  dx_connection: 'direct_connect',
  gateway: 'endpoints',
  peering: 'peering_connection',
  network_acl: 'network_access_control_list',
  route_table: 'route_table',
  route: 'route_table',
  network_interface: 'elastic_network_interface',
  ip_address: 'elastic_ip_address',
  firewall_rule: 'network_access_control_list',
  volume: 'volume',
  snapshot: 'snapshot',
  bucket: 'bucket',
  iam_role: 'role',
  iam_user: 'user',
  iam_policy: 'permissions',
});

/** azure2 images (`img/lib/azure2/<path>`), for leaves. */
export const AZURE2_IMAGES: Readonly<Record<string, string>> = Object.freeze({
  instance: 'compute/Virtual_Machine.svg',
  instance_group: 'compute/VM_Scale_Sets.svg',
  function: 'compute/Function_Apps.svg',
  container_cluster: 'containers/Kubernetes_Services.svg',
  node_pool: 'containers/Kubernetes_Services.svg',
  container: 'containers/Container_Instances.svg',
  registry: 'containers/Container_Registries.svg',
  database: 'databases/SQL_Database.svg',
  cache: 'databases/Cache_Redis.svg',
  bucket: 'storage/Storage_Accounts.svg',
  volume: 'compute/Disks.svg',
  snapshot: 'compute/Disks_Snapshots.svg',
  image: 'compute/Images.svg',
  queue: 'integration/Service_Bus.svg',
  topic: 'integration/Service_Bus.svg',
  stream: 'analytics/Event_Hubs.svg',
  network_interface: 'networking/Network_Interfaces.svg',
  ip_address: 'networking/Public_IP_Addresses.svg',
  route_table: 'networking/Route_Tables.svg',
  route: 'networking/Route_Tables.svg',
  security_group: 'networking/Network_Security_Groups.svg',
  network_acl: 'networking/Network_Security_Groups.svg',
  firewall_rule: 'networking/Firewalls.svg',
  load_balancer: 'networking/Load_Balancers.svg',
  target_group: 'networking/Load_Balancers.svg',
  gateway: 'networking/Application_Gateways.svg',
  vpn_gateway: 'networking/Virtual_Network_Gateways.svg',
  customer_gateway: 'networking/Local_Network_Gateways.svg',
  nat_gateway: 'networking/NAT.svg',
  transit_gateway: 'networking/Virtual_WANs.svg',
  dx_connection: 'networking/ExpressRoute_Circuits.svg',
  peering: 'networking/Virtual_Networks.svg',
  cdn: 'networking/CDN_Profiles.svg',
  dns_zone: 'networking/DNS_Zones.svg',
  dns_record: 'networking/DNS_Zones.svg',
  api: 'app_services/API_Management_Services.svg',
  certificate: 'security/Key_Vaults.svg',
  secret: 'security/Key_Vaults.svg',
  key: 'security/Key_Vaults.svg',
  iam_role: 'identity/Managed_Identities.svg',
  iam_user: 'identity/Users.svg',
  iam_policy: 'identity/Azure_AD_Roles_and_Administrators.svg',
});

/** gcp2 shapes (`shape=mxgraph.gcp2.<name>`), for leaves. */
export const GCP2_SHAPES: Readonly<Record<string, string>> = Object.freeze({
  instance: 'compute_engine',
  instance_group: 'compute_engine',
  image: 'compute_engine',
  function: 'cloud_functions',
  container_cluster: 'kubernetes_engine',
  node_pool: 'kubernetes_engine',
  container: 'cloud_run',
  registry: 'container_registry',
  database: 'cloud_sql',
  cache: 'cloud_memorystore',
  bucket: 'cloud_storage',
  volume: 'persistent_disk',
  snapshot: 'persistent_disk',
  queue: 'cloud_tasks',
  topic: 'cloud_pubsub',
  stream: 'cloud_dataflow',
  load_balancer: 'cloud_load_balancing',
  target_group: 'cloud_load_balancing',
  cdn: 'cloud_cdn',
  dns_zone: 'cloud_dns',
  dns_record: 'cloud_dns',
  api: 'cloud_endpoints',
  nat_gateway: 'cloud_nat',
  vpn_gateway: 'cloud_vpn',
  route_table: 'cloud_router',
  route: 'cloud_router',
  dx_connection: 'cloud_interconnect',
  firewall_rule: 'cloud_armor',
  security_group: 'cloud_armor',
  iam_role: 'cloud_iam',
  iam_user: 'cloud_iam',
  iam_policy: 'cloud_iam',
  key: 'key_management_service',
  secret: 'key_management_service',
});

/** Kubernetes icons (`shape=mxgraph.kubernetes.icon;prIcon=<name>`), for leaves. */
export const KUBERNETES_ICONS: Readonly<Record<string, string>> = Object.freeze({
  container_cluster: 'master',
  k8s_node: 'node',
  node_pool: 'node',
  k8s_namespace: 'ns',
  k8s_workload: 'deploy',
  k8s_pod: 'pod',
  container: 'pod',
  k8s_service: 'svc',
  k8s_ingress: 'ing',
  secret: 'secret',
  volume: 'pv',
  iam_role: 'role',
  iam_user: 'sa',
  network_acl: 'netpol',
  firewall_rule: 'netpol',
});

/**
 * The stencil family of a node: the provider when the host knows it, otherwise
 * the vendor prefix of its icon ref (`aws:`, `azure:`, `gcp:`, `k8s:`).
 */
export const stencilFamilyOf = (provider: string | undefined, icon: string): StencilFamily | undefined => {
  const byProvider = provider === undefined ? undefined : STENCIL_FAMILIES[provider];
  if (byProvider !== undefined) return byProvider;
  return STENCIL_FAMILIES[icon.split(':')[0] ?? ''];
};

const containerStyle = (family: StencilFamily, kind: string): string | undefined => {
  if (family !== 'aws4') return undefined;
  const icon = AWS4_GROUP_ICONS[kind];
  if (icon !== undefined) return `shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.${icon};`;
  return AWS4_PLAIN_GROUPS.includes(kind) ? 'shape=mxgraph.aws4.group;' : undefined;
};

const leafStyle = (family: StencilFamily, kind: string): string | undefined => {
  switch (family) {
    case 'aws4': {
      const resource = AWS4_RESOURCE_ICONS[kind];
      if (resource !== undefined) return `shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.${resource};`;
      const shape = AWS4_SHAPES[kind];
      return shape === undefined ? undefined : `shape=mxgraph.aws4.${shape};`;
    }
    case 'azure2': {
      const image = AZURE2_IMAGES[kind];
      return image === undefined ? undefined : `shape=image;aspect=fixed;image=img/lib/azure2/${image};`;
    }
    case 'gcp2': {
      const shape = GCP2_SHAPES[kind];
      return shape === undefined ? undefined : `shape=mxgraph.gcp2.${shape};`;
    }
    case 'kubernetes': {
      const icon = KUBERNETES_ICONS[kind];
      return icon === undefined ? undefined : `shape=mxgraph.kubernetes.icon;prIcon=${icon};`;
    }
  }
};

/**
 * The stencil part of a cell style, or `undefined` when the family has no shape
 * for that kind and the writer should fall back to its own glyph.
 *
 * @param family - Stencil library.
 * @param kind - Cloudmap kind of the node.
 * @param container - Whether the node is drawn as a group.
 */
export const stencilStyle = (family: StencilFamily, kind: string, container: boolean): string | undefined =>
  container ? containerStyle(family, kind) : leafStyle(family, kind);
