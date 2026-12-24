// SPDX-License-Identifier: MIT

/**
 * Hand-written Azure registry, keyed by the **lower-cased ARM type** exactly as
 * Azure Resource Graph returns it (`microsoft.network/virtualnetworks/subnets`).
 *
 * It is hand-written rather than generated because Azure publishes no single
 * machine-readable catalogue of ARM types with their semantics — the provider
 * manifests list type names and API versions, not what a type *is*. The AWS
 * rows come from `@aws-cdk/aws-service-spec` and are generated; these are
 * curated, and the registry spec asserts that every row here resolves to a
 * kind, a category and a bundled icon, so a typo cannot ship a blank tile.
 *
 * Child types are spelled in full (`.../virtualnetworks/subnets`), because that
 * is what ARG returns and what `arm-id.ts` reconstructs from an id path.
 *
 * `global: true` marks the types that live outside any region: Azure DNS,
 * Traffic Manager, Front Door and the CDN control plane all report
 * `location: global`.
 */
import type { TypeEntry } from './types.js';

const row = (type: string, kind: TypeEntry['kind'], category: TypeEntry['category'], icon: string, global = false): TypeEntry =>
  Object.freeze({
    provider: 'azure',
    type,
    kind,
    category,
    // The service short name is the ARM namespace without its vendor prefix,
    // which is also what the registry's fallback derives for an unknown type.
    service: (type.split('/')[0] ?? '').replace(/^microsoft\./, ''),
    icon,
    ...(global ? { global: true } : {}),
  });

/** Azure rows: ARM type -> cloudmap taxonomy. */
export const AZURE_TYPES: readonly TypeEntry[] = Object.freeze([
  // -- Management hierarchy ------------------------------------------------
  row('microsoft.management/managementgroups', 'folder', 'management', 'lu:building-2', true),
  row('microsoft.resources/subscriptions', 'account', 'management', 'lu:building', true),
  row('microsoft.resources/subscriptions/resourcegroups', 'resource_group', 'management', 'lu:folder'),
  row('microsoft.resources/deployments', 'unknown', 'management', 'cb:deploy'),
  row('microsoft.resources/templatespecs', 'unknown', 'management', 'lu:file-text'),
  row('microsoft.portal/dashboards', 'unknown', 'management', 'lu:gauge'),
  row('microsoft.maintenance/maintenanceconfigurations', 'unknown', 'management', 'lu:wrench'),
  row('microsoft.migrate/migrateprojects', 'unknown', 'management', 'lu:send'),

  // -- Networking ----------------------------------------------------------
  row('microsoft.network/virtualnetworks', 'network', 'networking', 'cb:virtual-private-cloud'),
  row('microsoft.network/virtualnetworks/subnets', 'subnet', 'networking', 'cb:subnet-acl-rules'),
  row('microsoft.network/virtualnetworks/virtualnetworkpeerings', 'peering', 'networking', 'lu:arrow-right-left'),
  row('microsoft.network/networkinterfaces', 'network_interface', 'networking', 'cb:flow-data'),
  row('microsoft.network/publicipaddresses', 'ip_address', 'networking', 'cb:ip'),
  row('microsoft.network/publicipprefixes', 'ip_address', 'networking', 'cb:ip'),
  row('microsoft.network/ipgroups', 'unknown', 'networking', 'cb:ip'),
  row('microsoft.network/networksecuritygroups', 'security_group', 'security', 'cb:firewall'),
  row('microsoft.network/networksecuritygroups/securityrules', 'firewall_rule', 'security', 'cb:firewall'),
  row('microsoft.network/applicationsecuritygroups', 'security_group', 'security', 'cb:firewall'),
  row('microsoft.network/routetables', 'route_table', 'networking', 'cb:router'),
  row('microsoft.network/routetables/routes', 'route', 'networking', 'lu:route'),
  row('microsoft.network/natgateways', 'nat_gateway', 'networking', 'cb:gateway'),
  row('microsoft.network/virtualnetworkgateways', 'vpn_gateway', 'networking', 'cb:vpn'),
  row('microsoft.network/localnetworkgateways', 'customer_gateway', 'networking', 'cb:vpn'),
  row('microsoft.network/connections', 'unknown', 'networking', 'cb:vpn-connection'),
  row('microsoft.network/azurefirewalls', 'firewall_rule', 'security', 'cb:firewall'),
  row('microsoft.network/firewallpolicies', 'firewall_rule', 'security', 'cb:firewall'),
  row('microsoft.network/privateendpoints', 'gateway', 'networking', 'cb:gateway'),
  row('microsoft.network/privatelinkservices', 'gateway', 'networking', 'cb:gateway'),
  row('microsoft.network/loadbalancers', 'load_balancer', 'networking', 'cb:load-balancer-network'),
  row('microsoft.network/loadbalancers/backendaddresspools', 'target_group', 'networking', 'cb:load-balancer-vpc'),
  row('microsoft.network/applicationgateways', 'load_balancer', 'networking', 'cb:load-balancer-application'),
  row('microsoft.network/webapplicationfirewallpolicies', 'firewall_rule', 'security', 'cb:firewall'),
  row('microsoft.network/frontdoors', 'cdn', 'networking', 'cb:load-balancer-global', true),
  row('microsoft.network/trafficmanagerprofiles', 'dns_record', 'dns', 'cb:load-balancer-global', true),
  row('microsoft.network/dnszones', 'dns_zone', 'dns', 'cb:dns-services', true),
  row('microsoft.network/dnszones/a', 'dns_record', 'dns', 'cb:server-dns', true),
  row('microsoft.network/dnszones/cname', 'dns_record', 'dns', 'cb:server-dns', true),
  row('microsoft.network/privatednszones', 'dns_zone', 'dns', 'cb:dns-services'),
  row('microsoft.network/privatednszones/virtualnetworklinks', 'unknown', 'dns', 'lu:link'),
  row('microsoft.network/bastionhosts', 'gateway', 'networking', 'cb:bastion-host'),
  row('microsoft.network/expressroutecircuits', 'dx_connection', 'networking', 'cb:direct-link'),
  row('microsoft.network/expressroutegateways', 'gateway', 'networking', 'cb:direct-link'),
  row('microsoft.network/virtualwans', 'network', 'networking', 'cb:virtual-private-cloud'),
  row('microsoft.network/virtualhubs', 'transit_gateway', 'networking', 'cb:router'),
  row('microsoft.network/networkwatchers', 'unknown', 'monitoring', 'lu:eye'),
  row('microsoft.network/ddosprotectionplans', 'unknown', 'security', 'lu:shield'),
  row('microsoft.network/networkprofiles', 'unknown', 'networking', 'cb:flow-data'),
  row('microsoft.network/networkmanagers', 'unknown', 'networking', 'lu:network'),

  // -- Compute -------------------------------------------------------------
  row('microsoft.compute/virtualmachines', 'instance', 'compute', 'cb:virtual-machine'),
  row('microsoft.compute/virtualmachines/extensions', 'unknown', 'compute', 'lu:plug'),
  row('microsoft.compute/virtualmachinescalesets', 'instance_group', 'compute', 'cb:autoscaling'),
  row('microsoft.compute/virtualmachinescalesets/virtualmachines', 'instance', 'compute', 'cb:virtual-machine'),
  row('microsoft.compute/availabilitysets', 'instance_group', 'compute', 'cb:autoscaling'),
  row('microsoft.compute/proximityplacementgroups', 'unknown', 'compute', 'lu:map-pin'),
  row('microsoft.compute/capacityreservationgroups', 'unknown', 'compute', 'lu:calendar'),
  row('microsoft.compute/hostgroups', 'unknown', 'compute', 'cb:bare-metal-server'),
  row('microsoft.compute/hostgroups/hosts', 'unknown', 'compute', 'cb:bare-metal-server'),
  row('microsoft.compute/disks', 'volume', 'storage', 'cb:block-storage'),
  row('microsoft.compute/snapshots', 'snapshot', 'storage', 'lu:camera'),
  row('microsoft.compute/restorepointcollections', 'snapshot', 'storage', 'lu:camera'),
  row('microsoft.compute/images', 'image', 'compute', 'lu:image'),
  row('microsoft.compute/galleries', 'registry', 'compute', 'lu:layers'),
  row('microsoft.compute/galleries/images', 'image', 'compute', 'lu:image'),
  row('microsoft.compute/galleries/images/versions', 'image', 'compute', 'lu:image'),
  row('microsoft.compute/sshpublickeys', 'key', 'security', 'lu:key'),
  row('microsoft.compute/diskencryptionsets', 'key', 'security', 'cb:encryption'),
  row('microsoft.hybridcompute/machines', 'instance', 'compute', 'cb:edge-node'),
  row('microsoft.batch/batchaccounts', 'instance_group', 'compute', 'cb:autoscaling'),
  row('microsoft.desktopvirtualization/hostpools', 'instance_group', 'compute', 'cb:virtual-machine'),

  // -- Containers ----------------------------------------------------------
  row('microsoft.containerservice/managedclusters', 'container_cluster', 'compute', 'cb:kubernetes'),
  row('microsoft.containerservice/managedclusters/agentpools', 'node_pool', 'compute', 'cb:kubernetes'),
  row('microsoft.containerservice/fleets', 'container_cluster', 'compute', 'cb:kubernetes'),
  row('microsoft.kubernetes/connectedclusters', 'container_cluster', 'compute', 'cb:kubernetes'),
  row('microsoft.containerregistry/registries', 'registry', 'devops', 'cb:container-registry'),
  row('microsoft.containerregistry/registries/replications', 'unknown', 'devops', 'lu:repeat'),
  row('microsoft.containerinstance/containergroups', 'container', 'compute', 'lu:container'),
  row('microsoft.app/containerapps', 'container', 'compute', 'cb:container-services'),
  row('microsoft.app/managedenvironments', 'container_cluster', 'compute', 'cb:container-services'),
  row('microsoft.app/jobs', 'function', 'compute', 'cb:event-schedule'),

  // -- App platform --------------------------------------------------------
  row('microsoft.web/sites', 'container', 'compute', 'cb:cloud-app'),
  row('microsoft.web/sites/slots', 'container', 'compute', 'cb:cloud-app'),
  row('microsoft.web/serverfarms', 'instance_group', 'compute', 'cb:autoscaling'),
  row('microsoft.web/hostingenvironments', 'container_cluster', 'compute', 'cb:cloud-app'),
  row('microsoft.web/staticsites', 'cdn', 'networking', 'cb:content-delivery-network'),
  row('microsoft.web/certificates', 'certificate', 'security', 'cb:certificate'),
  row('microsoft.web/connections', 'unknown', 'management', 'lu:link'),
  row('microsoft.logic/workflows', 'function', 'compute', 'lu:workflow'),
  row('microsoft.automation/automationaccounts', 'function', 'devops', 'cb:event-schedule'),
  row('microsoft.devtestlab/labs', 'unknown', 'devops', 'cb:build-tool'),

  // -- Storage -------------------------------------------------------------
  row('microsoft.storage/storageaccounts', 'bucket', 'storage', 'cb:object-storage'),
  row('microsoft.storage/storageaccounts/blobservices', 'bucket', 'storage', 'cb:object-storage'),
  row('microsoft.storage/storageaccounts/blobservices/containers', 'bucket', 'storage', 'cb:object-storage'),
  row('microsoft.storage/storageaccounts/fileservices', 'volume', 'storage', 'cb:file-storage'),
  row('microsoft.storage/storageaccounts/fileservices/shares', 'volume', 'storage', 'cb:file-storage'),
  row('microsoft.storage/storageaccounts/queueservices/queues', 'queue', 'messaging', 'cb:queued'),
  row('microsoft.storage/storageaccounts/tableservices/tables', 'database', 'database', 'cb:data-table'),
  row('microsoft.netapp/netappaccounts', 'volume', 'storage', 'cb:file-storage'),
  row('microsoft.netapp/netappaccounts/capacitypools', 'volume', 'storage', 'cb:file-storage'),
  row('microsoft.netapp/netappaccounts/capacitypools/volumes', 'volume', 'storage', 'cb:file-storage'),
  row('microsoft.recoveryservices/vaults', 'snapshot', 'storage', 'lu:archive'),
  row('microsoft.dataprotection/backupvaults', 'snapshot', 'storage', 'lu:archive'),
  row('microsoft.storagesync/storagesyncservices', 'unknown', 'storage', 'lu:repeat'),

  // -- Databases -----------------------------------------------------------
  row('microsoft.sql/servers', 'database', 'database', 'cb:data-base'),
  row('microsoft.sql/servers/databases', 'database', 'database', 'cb:data-base'),
  row('microsoft.sql/servers/elasticpools', 'database', 'database', 'cb:data-base'),
  row('microsoft.sql/servers/firewallrules', 'firewall_rule', 'security', 'cb:firewall'),
  row('microsoft.sql/managedinstances', 'database', 'database', 'cb:data-base'),
  row('microsoft.sql/managedinstances/databases', 'database', 'database', 'cb:data-base'),
  row('microsoft.sqlvirtualmachine/sqlvirtualmachines', 'database', 'database', 'cb:data-base'),
  row('microsoft.dbforpostgresql/servers', 'database', 'database', 'cb:data-base'),
  row('microsoft.dbforpostgresql/flexibleservers', 'database', 'database', 'cb:data-base'),
  row('microsoft.dbforpostgresql/flexibleservers/databases', 'database', 'database', 'cb:data-base'),
  row('microsoft.dbformysql/servers', 'database', 'database', 'cb:data-base'),
  row('microsoft.dbformysql/flexibleservers', 'database', 'database', 'cb:data-base'),
  row('microsoft.dbformariadb/servers', 'database', 'database', 'cb:data-base'),
  row('microsoft.documentdb/databaseaccounts', 'database', 'database', 'cb:data-base'),
  row('microsoft.documentdb/databaseaccounts/sqldatabases', 'database', 'database', 'cb:data-base'),
  row('microsoft.documentdb/databaseaccounts/mongodbdatabases', 'database', 'database', 'cb:data-base'),
  row('microsoft.cache/redis', 'cache', 'database', 'lu:memory-stick'),
  row('microsoft.cache/redisenterprise', 'cache', 'database', 'lu:memory-stick'),
  row('microsoft.synapse/workspaces', 'database', 'database', 'cb:data-base'),
  row('microsoft.kusto/clusters', 'database', 'database', 'cb:data-base'),
  row('microsoft.kusto/clusters/databases', 'database', 'database', 'cb:data-base'),
  row('microsoft.databricks/workspaces', 'container_cluster', 'compute', 'lu:layers'),
  row('microsoft.datafactory/factories', 'unknown', 'devops', 'lu:workflow'),

  // -- Messaging -----------------------------------------------------------
  row('microsoft.servicebus/namespaces', 'topic', 'messaging', 'cb:notification'),
  row('microsoft.servicebus/namespaces/queues', 'queue', 'messaging', 'cb:queued'),
  row('microsoft.servicebus/namespaces/topics', 'topic', 'messaging', 'cb:notification'),
  row('microsoft.servicebus/namespaces/topics/subscriptions', 'topic', 'messaging', 'cb:notification'),
  row('microsoft.eventhub/namespaces', 'stream', 'messaging', 'cb:events'),
  row('microsoft.eventhub/namespaces/eventhubs', 'stream', 'messaging', 'cb:events'),
  row('microsoft.eventhub/clusters', 'stream', 'messaging', 'cb:events'),
  row('microsoft.eventgrid/topics', 'topic', 'messaging', 'cb:events'),
  row('microsoft.eventgrid/systemtopics', 'topic', 'messaging', 'cb:events'),
  row('microsoft.eventgrid/domains', 'topic', 'messaging', 'cb:events'),
  row('microsoft.relay/namespaces', 'unknown', 'messaging', 'lu:cable'),
  row('microsoft.notificationhubs/namespaces', 'topic', 'messaging', 'cb:notification'),
  row('microsoft.signalrservice/signalr', 'unknown', 'messaging', 'lu:wifi'),
  row('microsoft.signalrservice/webpubsub', 'unknown', 'messaging', 'lu:wifi'),

  // -- Security and identity ----------------------------------------------
  row('microsoft.keyvault/vaults', 'secret', 'security', 'cb:encryption'),
  row('microsoft.keyvault/vaults/secrets', 'secret', 'security', 'cb:password'),
  row('microsoft.keyvault/vaults/keys', 'key', 'security', 'lu:key-round'),
  row('microsoft.keyvault/vaults/certificates', 'certificate', 'security', 'cb:certificate'),
  row('microsoft.keyvault/managedhsms', 'key', 'security', 'lu:key-round'),
  row('microsoft.managedidentity/userassignedidentities', 'iam_role', 'access_control', 'cb:user-role'),
  row('microsoft.authorization/roleassignments', 'iam_policy', 'access_control', 'cb:user-role'),
  row('microsoft.authorization/roledefinitions', 'iam_policy', 'access_control', 'cb:user-role'),
  row('microsoft.authorization/policyassignments', 'iam_policy', 'access_control', 'lu:scroll-text'),
  row('microsoft.authorization/policydefinitions', 'iam_policy', 'access_control', 'lu:scroll-text'),
  row('microsoft.security/pricings', 'unknown', 'security', 'lu:shield-check'),
  row('microsoft.security/assessments', 'unknown', 'security', 'lu:shield-check'),

  // -- Observability -------------------------------------------------------
  row('microsoft.operationalinsights/workspaces', 'unknown', 'monitoring', 'lu:chart-line'),
  row('microsoft.insights/components', 'unknown', 'monitoring', 'lu:activity'),
  row('microsoft.insights/actiongroups', 'topic', 'monitoring', 'cb:notification'),
  row('microsoft.insights/metricalerts', 'unknown', 'monitoring', 'lu:bell'),
  row('microsoft.insights/scheduledqueryrules', 'unknown', 'monitoring', 'lu:bell'),
  row('microsoft.insights/activitylogalerts', 'unknown', 'monitoring', 'lu:bell'),
  row('microsoft.insights/datacollectionrules', 'unknown', 'monitoring', 'lu:activity'),
  row('microsoft.insights/autoscalesettings', 'unknown', 'compute', 'cb:autoscaling'),
  row('microsoft.alertsmanagement/smartdetectoralertrules', 'unknown', 'monitoring', 'lu:bell'),
  row('microsoft.dashboard/grafana', 'unknown', 'monitoring', 'lu:gauge'),
  row('microsoft.monitor/accounts', 'unknown', 'monitoring', 'lu:chart-line'),

  // -- API, CDN and edge ---------------------------------------------------
  row('microsoft.apimanagement/service', 'api', 'networking', 'cb:api-1'),
  row('microsoft.apimanagement/service/apis', 'api', 'networking', 'cb:api-1'),
  row('microsoft.cdn/profiles', 'cdn', 'networking', 'cb:content-delivery-network', true),
  row('microsoft.cdn/profiles/endpoints', 'cdn', 'networking', 'cb:content-delivery-network', true),
  row('microsoft.cdn/profiles/afdendpoints', 'cdn', 'networking', 'cb:content-delivery-network', true),

  // -- AI and search -------------------------------------------------------
  row('microsoft.cognitiveservices/accounts', 'unknown', 'ai', 'lu:brain'),
  row('microsoft.machinelearningservices/workspaces', 'unknown', 'ai', 'cb:machine-learning-model'),
  row('microsoft.search/searchservices', 'unknown', 'ai', 'lu:search'),
  row('microsoft.botservice/botservices', 'unknown', 'ai', 'lu:bot'),
]);
