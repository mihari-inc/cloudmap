// SPDX-License-Identifier: MIT

/**
 * Hand-written Google Cloud registry keyed by the Cloud Asset Inventory asset
 * type, verbatim (`compute.googleapis.com/Instance`).
 *
 * CAI is the only discovery surface this product uses, so its spelling is the
 * canonical one: the rows below are the keys `searchAllResources` and
 * `listAssets` return, and `iac-aliases-azure-gcp.ts` already translates the
 * `google_*` Terraform names onto exactly these strings.
 *
 * The three Resource Manager rows carry the kinds Group By depends on:
 * a project is an `account` and a folder is a `folder`, which is what
 * `layout/group-keys.ts` walks the containment tree looking for when the
 * operator groups by `project` or by `folder`.
 *
 * No `icon` is set: the shipped tier-1 sprite has no Google vendor marks yet, so
 * the icon provider's kind fallback is the honest answer until it does.
 */
import type { TypeEntry } from './types.js';

const row = (type: string, kind: TypeEntry['kind'], category: TypeEntry['category'], service: string, global = false): TypeEntry =>
  Object.freeze({ provider: 'gcp', type, kind, category, service, ...(global ? { global: true } : {}) });

/** Google Cloud rows, keyed by CAI asset type. */
export const GCP_TYPES: readonly TypeEntry[] = Object.freeze([
  // Resource Manager — the scope tree itself.
  row('cloudresourcemanager.googleapis.com/Organization', 'organization', 'management', 'cloudresourcemanager', true),
  row('cloudresourcemanager.googleapis.com/Folder', 'folder', 'management', 'cloudresourcemanager', true),
  row('cloudresourcemanager.googleapis.com/Project', 'account', 'management', 'cloudresourcemanager', true),
  row('cloudresourcemanager.googleapis.com/TagKey', 'unknown', 'management', 'cloudresourcemanager', true),
  row('cloudresourcemanager.googleapis.com/TagValue', 'unknown', 'management', 'cloudresourcemanager', true),
  row('cloudbilling.googleapis.com/BillingAccount', 'unknown', 'management', 'cloudbilling', true),
  row('serviceusage.googleapis.com/Service', 'unknown', 'management', 'serviceusage'),
  row('orgpolicy.googleapis.com/Policy', 'iam_policy', 'management', 'orgpolicy', true),
  row('essentialcontacts.googleapis.com/Contact', 'unknown', 'management', 'essentialcontacts', true),

  // Compute Engine — network.
  row('compute.googleapis.com/Network', 'network', 'networking', 'compute', true),
  row('compute.googleapis.com/Subnetwork', 'subnet', 'networking', 'compute'),
  row('compute.googleapis.com/NetworkPeering', 'peering', 'networking', 'compute', true),
  row('compute.googleapis.com/Firewall', 'firewall_rule', 'security', 'compute', true),
  row('compute.googleapis.com/FirewallPolicy', 'firewall_rule', 'security', 'compute', true),
  row('compute.googleapis.com/NetworkFirewallPolicy', 'firewall_rule', 'security', 'compute', true),
  row('compute.googleapis.com/RegionNetworkFirewallPolicy', 'firewall_rule', 'security', 'compute'),
  row('compute.googleapis.com/SecurityPolicy', 'network_acl', 'security', 'compute', true),
  row('compute.googleapis.com/Route', 'route', 'networking', 'compute', true),
  row('compute.googleapis.com/Router', 'route_table', 'networking', 'compute'),
  row('compute.googleapis.com/RouterNat', 'nat_gateway', 'networking', 'compute'),
  row('compute.googleapis.com/Address', 'ip_address', 'networking', 'compute'),
  row('compute.googleapis.com/GlobalAddress', 'ip_address', 'networking', 'compute', true),
  row('compute.googleapis.com/ForwardingRule', 'load_balancer', 'networking', 'compute'),
  row('compute.googleapis.com/GlobalForwardingRule', 'load_balancer', 'networking', 'compute', true),
  row('compute.googleapis.com/BackendService', 'target_group', 'networking', 'compute', true),
  row('compute.googleapis.com/RegionBackendService', 'target_group', 'networking', 'compute'),
  row('compute.googleapis.com/BackendBucket', 'cdn', 'networking', 'compute', true),
  row('compute.googleapis.com/UrlMap', 'gateway', 'networking', 'compute', true),
  row('compute.googleapis.com/RegionUrlMap', 'gateway', 'networking', 'compute'),
  row('compute.googleapis.com/TargetHttpProxy', 'gateway', 'networking', 'compute', true),
  row('compute.googleapis.com/TargetHttpsProxy', 'gateway', 'networking', 'compute', true),
  row('compute.googleapis.com/TargetTcpProxy', 'gateway', 'networking', 'compute', true),
  row('compute.googleapis.com/TargetSslProxy', 'gateway', 'networking', 'compute', true),
  row('compute.googleapis.com/TargetPool', 'target_group', 'networking', 'compute'),
  row('compute.googleapis.com/TargetInstance', 'target_group', 'networking', 'compute'),
  row('compute.googleapis.com/HealthCheck', 'unknown', 'networking', 'compute', true),
  row('compute.googleapis.com/HttpHealthCheck', 'unknown', 'networking', 'compute', true),
  row('compute.googleapis.com/HttpsHealthCheck', 'unknown', 'networking', 'compute', true),
  row('compute.googleapis.com/RegionHealthCheck', 'unknown', 'networking', 'compute'),
  row('compute.googleapis.com/SslCertificate', 'certificate', 'security', 'compute', true),
  row('compute.googleapis.com/RegionSslCertificate', 'certificate', 'security', 'compute'),
  row('compute.googleapis.com/SslPolicy', 'unknown', 'security', 'compute', true),
  row('compute.googleapis.com/VpnGateway', 'vpn_gateway', 'networking', 'compute'),
  row('compute.googleapis.com/TargetVpnGateway', 'vpn_gateway', 'networking', 'compute'),
  row('compute.googleapis.com/ExternalVpnGateway', 'customer_gateway', 'networking', 'compute', true),
  row('compute.googleapis.com/VpnTunnel', 'unknown', 'networking', 'compute'),
  row('compute.googleapis.com/Interconnect', 'dx_connection', 'networking', 'compute', true),
  row('compute.googleapis.com/InterconnectAttachment', 'dx_connection', 'networking', 'compute'),
  row('compute.googleapis.com/NetworkEndpointGroup', 'target_group', 'networking', 'compute'),
  row('compute.googleapis.com/GlobalNetworkEndpointGroup', 'target_group', 'networking', 'compute', true),
  row('compute.googleapis.com/ServiceAttachment', 'gateway', 'networking', 'compute'),
  row('compute.googleapis.com/PacketMirroring', 'unknown', 'networking', 'compute'),

  // Compute Engine — compute and storage.
  row('compute.googleapis.com/Instance', 'instance', 'compute', 'compute'),
  row('compute.googleapis.com/InstanceTemplate', 'image', 'compute', 'compute', true),
  row('compute.googleapis.com/InstanceGroup', 'instance_group', 'compute', 'compute'),
  row('compute.googleapis.com/InstanceGroupManager', 'instance_group', 'compute', 'compute'),
  row('compute.googleapis.com/RegionInstanceGroup', 'instance_group', 'compute', 'compute'),
  row('compute.googleapis.com/RegionInstanceGroupManager', 'instance_group', 'compute', 'compute'),
  row('compute.googleapis.com/Autoscaler', 'unknown', 'compute', 'compute'),
  row('compute.googleapis.com/RegionAutoscaler', 'unknown', 'compute', 'compute'),
  row('compute.googleapis.com/Reservation', 'unknown', 'compute', 'compute'),
  row('compute.googleapis.com/NodeGroup', 'node_pool', 'compute', 'compute'),
  row('compute.googleapis.com/NodeTemplate', 'unknown', 'compute', 'compute'),
  row('compute.googleapis.com/Disk', 'volume', 'storage', 'compute'),
  row('compute.googleapis.com/RegionDisk', 'volume', 'storage', 'compute'),
  row('compute.googleapis.com/Snapshot', 'snapshot', 'storage', 'compute', true),
  row('compute.googleapis.com/Image', 'image', 'storage', 'compute', true),
  row('compute.googleapis.com/MachineImage', 'image', 'storage', 'compute', true),

  // Kubernetes Engine.
  row('container.googleapis.com/Cluster', 'container_cluster', 'compute', 'container'),
  row('container.googleapis.com/NodePool', 'node_pool', 'compute', 'container'),
  row('gkehub.googleapis.com/Membership', 'unknown', 'management', 'gkehub'),
  row('gkehub.googleapis.com/Feature', 'unknown', 'management', 'gkehub'),

  // Serverless compute.
  row('run.googleapis.com/Service', 'container', 'compute', 'run'),
  row('run.googleapis.com/Job', 'container', 'compute', 'run'),
  row('run.googleapis.com/Revision', 'container', 'compute', 'run'),
  row('run.googleapis.com/DomainMapping', 'dns_record', 'dns', 'run'),
  row('cloudfunctions.googleapis.com/CloudFunction', 'function', 'compute', 'cloudfunctions'),
  row('cloudfunctions.googleapis.com/Function', 'function', 'compute', 'cloudfunctions'),
  row('appengine.googleapis.com/Application', 'account', 'compute', 'appengine', true),
  row('appengine.googleapis.com/Service', 'api', 'compute', 'appengine'),
  row('appengine.googleapis.com/Version', 'container', 'compute', 'appengine'),
  row('appengine.googleapis.com/Instance', 'instance', 'compute', 'appengine'),
  row('cloudscheduler.googleapis.com/Job', 'unknown', 'compute', 'cloudscheduler'),
  row('cloudtasks.googleapis.com/Queue', 'queue', 'messaging', 'cloudtasks'),
  row('workflows.googleapis.com/Workflow', 'unknown', 'compute', 'workflows'),
  row('vpcaccess.googleapis.com/Connector', 'gateway', 'networking', 'vpcaccess'),
  row('tpu.googleapis.com/Node', 'instance', 'compute', 'tpu'),
  row('batch.googleapis.com/Job', 'unknown', 'compute', 'batch'),

  // Databases and caches.
  row('sqladmin.googleapis.com/Instance', 'database', 'database', 'sqladmin'),
  row('sqladmin.googleapis.com/Database', 'database', 'database', 'sqladmin'),
  row('sqladmin.googleapis.com/BackupRun', 'snapshot', 'database', 'sqladmin'),
  row('alloydb.googleapis.com/Cluster', 'database', 'database', 'alloydb'),
  row('alloydb.googleapis.com/Instance', 'database', 'database', 'alloydb'),
  row('spanner.googleapis.com/Instance', 'database', 'database', 'spanner'),
  row('spanner.googleapis.com/Database', 'database', 'database', 'spanner'),
  row('spanner.googleapis.com/Backup', 'snapshot', 'database', 'spanner'),
  row('bigtableadmin.googleapis.com/Instance', 'database', 'database', 'bigtableadmin'),
  row('bigtableadmin.googleapis.com/Table', 'database', 'database', 'bigtableadmin'),
  row('bigtableadmin.googleapis.com/Cluster', 'database', 'database', 'bigtableadmin'),
  row('firestore.googleapis.com/Database', 'database', 'database', 'firestore'),
  row('datastore.googleapis.com/Database', 'database', 'database', 'datastore'),
  row('bigquery.googleapis.com/Dataset', 'database', 'database', 'bigquery'),
  row('bigquery.googleapis.com/Table', 'database', 'database', 'bigquery'),
  row('bigquery.googleapis.com/Model', 'unknown', 'ai', 'bigquery'),
  row('bigquery.googleapis.com/Routine', 'unknown', 'database', 'bigquery'),
  row('bigqueryreservation.googleapis.com/Reservation', 'unknown', 'database', 'bigqueryreservation'),
  row('redis.googleapis.com/Instance', 'cache', 'database', 'redis'),
  row('redis.googleapis.com/Cluster', 'cache', 'database', 'redis'),
  row('memcache.googleapis.com/Instance', 'cache', 'database', 'memcache'),
  row('datafusion.googleapis.com/Instance', 'unknown', 'database', 'datafusion'),

  // Storage.
  row('storage.googleapis.com/Bucket', 'bucket', 'storage', 'storage', true),
  row('file.googleapis.com/Instance', 'volume', 'storage', 'file'),
  row('file.googleapis.com/Backup', 'snapshot', 'storage', 'file'),
  row('netapp.googleapis.com/Volume', 'volume', 'storage', 'netapp'),
  row('backupdr.googleapis.com/BackupVault', 'bucket', 'storage', 'backupdr'),

  // Messaging and streaming.
  row('pubsub.googleapis.com/Topic', 'topic', 'messaging', 'pubsub', true),
  row('pubsub.googleapis.com/Subscription', 'queue', 'messaging', 'pubsub', true),
  row('pubsub.googleapis.com/Snapshot', 'snapshot', 'messaging', 'pubsub', true),
  row('pubsublite.googleapis.com/Topic', 'topic', 'messaging', 'pubsublite'),
  row('pubsublite.googleapis.com/Subscription', 'queue', 'messaging', 'pubsublite'),
  row('eventarc.googleapis.com/Trigger', 'unknown', 'messaging', 'eventarc'),
  row('dataflow.googleapis.com/Job', 'stream', 'messaging', 'dataflow'),
  row('dataproc.googleapis.com/Cluster', 'container_cluster', 'compute', 'dataproc'),
  row('dataproc.googleapis.com/Job', 'unknown', 'compute', 'dataproc'),
  row('composer.googleapis.com/Environment', 'unknown', 'devops', 'composer'),
  row('dataplex.googleapis.com/Lake', 'unknown', 'database', 'dataplex'),
  row('datacatalog.googleapis.com/Entry', 'unknown', 'database', 'datacatalog'),

  // DNS and edge.
  row('dns.googleapis.com/ManagedZone', 'dns_zone', 'dns', 'dns', true),
  row('dns.googleapis.com/Policy', 'unknown', 'dns', 'dns', true),
  row('dns.googleapis.com/ResponsePolicy', 'unknown', 'dns', 'dns', true),
  row('domains.googleapis.com/Registration', 'dns_zone', 'dns', 'domains', true),
  row('servicedirectory.googleapis.com/Namespace', 'unknown', 'dns', 'servicedirectory'),
  row('servicedirectory.googleapis.com/Service', 'unknown', 'dns', 'servicedirectory'),
  row('certificatemanager.googleapis.com/Certificate', 'certificate', 'security', 'certificatemanager'),
  row('certificatemanager.googleapis.com/CertificateMap', 'unknown', 'security', 'certificatemanager'),
  row('networkservices.googleapis.com/Gateway', 'gateway', 'networking', 'networkservices'),
  row('networkservices.googleapis.com/Mesh', 'unknown', 'networking', 'networkservices'),
  row('networkservices.googleapis.com/HttpRoute', 'route', 'networking', 'networkservices'),
  row('networksecurity.googleapis.com/ServerTlsPolicy', 'unknown', 'security', 'networksecurity'),
  row('networksecurity.googleapis.com/FirewallEndpoint', 'firewall_rule', 'security', 'networksecurity'),
  row('networkconnectivity.googleapis.com/Hub', 'transit_gateway', 'networking', 'networkconnectivity', true),
  row('networkconnectivity.googleapis.com/Spoke', 'unknown', 'networking', 'networkconnectivity'),
  row('apigateway.googleapis.com/Gateway', 'api', 'networking', 'apigateway'),
  row('apigateway.googleapis.com/Api', 'api', 'networking', 'apigateway', true),
  row('apigee.googleapis.com/Organization', 'api', 'networking', 'apigee', true),
  row('apigee.googleapis.com/Environment', 'api', 'networking', 'apigee'),
  row('iap.googleapis.com/WebTypeConfig', 'unknown', 'security', 'iap'),

  // Identity, keys and secrets.
  row('iam.googleapis.com/ServiceAccount', 'iam_user', 'access_control', 'iam', true),
  row('iam.googleapis.com/ServiceAccountKey', 'key', 'access_control', 'iam', true),
  row('iam.googleapis.com/Role', 'iam_role', 'access_control', 'iam', true),
  row('iam.googleapis.com/WorkloadIdentityPool', 'iam_role', 'access_control', 'iam', true),
  row('iam.googleapis.com/WorkloadIdentityPoolProvider', 'iam_role', 'access_control', 'iam', true),
  row('cloudidentity.googleapis.com/Group', 'iam_user', 'access_control', 'cloudidentity', true),
  row('cloudkms.googleapis.com/KeyRing', 'unknown', 'security', 'cloudkms'),
  row('cloudkms.googleapis.com/CryptoKey', 'key', 'security', 'cloudkms'),
  row('cloudkms.googleapis.com/CryptoKeyVersion', 'key', 'security', 'cloudkms'),
  row('cloudkms.googleapis.com/ImportJob', 'unknown', 'security', 'cloudkms'),
  row('secretmanager.googleapis.com/Secret', 'secret', 'security', 'secretmanager', true),
  row('secretmanager.googleapis.com/SecretVersion', 'secret', 'security', 'secretmanager', true),
  row('privateca.googleapis.com/CaPool', 'unknown', 'security', 'privateca'),
  row('privateca.googleapis.com/CertificateAuthority', 'certificate', 'security', 'privateca'),
  row('accesscontextmanager.googleapis.com/AccessPolicy', 'iam_policy', 'security', 'accesscontextmanager', true),
  row('accesscontextmanager.googleapis.com/ServicePerimeter', 'network_acl', 'security', 'accesscontextmanager', true),
  row('accesscontextmanager.googleapis.com/AccessLevel', 'iam_policy', 'security', 'accesscontextmanager', true),
  row('binaryauthorization.googleapis.com/Policy', 'iam_policy', 'security', 'binaryauthorization', true),
  row('dlp.googleapis.com/InspectTemplate', 'unknown', 'security', 'dlp'),
  row('recaptchaenterprise.googleapis.com/Key', 'key', 'security', 'recaptchaenterprise', true),

  // Build, registry and delivery.
  row('artifactregistry.googleapis.com/Repository', 'registry', 'devops', 'artifactregistry'),
  row('artifactregistry.googleapis.com/DockerImage', 'image', 'devops', 'artifactregistry'),
  row('containerregistry.googleapis.com/Image', 'image', 'devops', 'containerregistry'),
  row('cloudbuild.googleapis.com/BuildTrigger', 'unknown', 'devops', 'cloudbuild'),
  row('cloudbuild.googleapis.com/WorkerPool', 'instance_group', 'devops', 'cloudbuild'),
  row('clouddeploy.googleapis.com/DeliveryPipeline', 'unknown', 'devops', 'clouddeploy'),
  row('clouddeploy.googleapis.com/Target', 'unknown', 'devops', 'clouddeploy'),
  row('sourcerepo.googleapis.com/Repository', 'registry', 'devops', 'sourcerepo', true),
  row('osconfig.googleapis.com/PatchDeployment', 'unknown', 'devops', 'osconfig'),

  // Observability.
  row('logging.googleapis.com/LogBucket', 'bucket', 'monitoring', 'logging'),
  row('logging.googleapis.com/LogSink', 'stream', 'monitoring', 'logging'),
  row('logging.googleapis.com/LogMetric', 'unknown', 'monitoring', 'logging'),
  row('monitoring.googleapis.com/AlertPolicy', 'unknown', 'monitoring', 'monitoring'),
  row('monitoring.googleapis.com/NotificationChannel', 'unknown', 'monitoring', 'monitoring'),
  row('monitoring.googleapis.com/Dashboard', 'unknown', 'monitoring', 'monitoring'),
  row('monitoring.googleapis.com/Service', 'unknown', 'monitoring', 'monitoring'),
  row('monitoring.googleapis.com/UptimeCheckConfig', 'unknown', 'monitoring', 'monitoring'),

  // AI and analytics.
  row('aiplatform.googleapis.com/Endpoint', 'api', 'ai', 'aiplatform'),
  row('aiplatform.googleapis.com/Model', 'unknown', 'ai', 'aiplatform'),
  row('aiplatform.googleapis.com/Dataset', 'unknown', 'ai', 'aiplatform'),
  row('aiplatform.googleapis.com/TrainingPipeline', 'unknown', 'ai', 'aiplatform'),
  row('aiplatform.googleapis.com/FeatureStore', 'database', 'ai', 'aiplatform'),
  row('notebooks.googleapis.com/Instance', 'instance', 'ai', 'notebooks'),
  row('notebooks.googleapis.com/Runtime', 'instance', 'ai', 'notebooks'),

  // Specialised workloads.
  row('healthcare.googleapis.com/Dataset', 'database', 'database', 'healthcare'),
  row('healthcare.googleapis.com/FhirStore', 'database', 'database', 'healthcare'),
  row('vmwareengine.googleapis.com/PrivateCloud', 'container_cluster', 'compute', 'vmwareengine'),
  row('vmwareengine.googleapis.com/Cluster', 'instance_group', 'compute', 'vmwareengine'),
  row('connectors.googleapis.com/Connection', 'unknown', 'messaging', 'connectors'),
]);
