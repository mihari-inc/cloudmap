// SPDX-License-Identifier: MIT

/**
 * Terraform provider rules ported from cycloidio/inframap (MIT — see
 * `THIRD_PARTY_LICENSES.md`). inframap splits Terraform types into *nodes* it
 * draws and *edges* it collapses into a line between two nodes, and keeps a
 * short list of the attributes it must not prune because they carry the
 * topology. The Go maps of `provider/{aws,azurerm,google}/graph.go` and the
 * `usedAttributes` / `ResourceInOutNodes` rules of each `provider/<name>` package are
 * transcribed below as data; cloudmap adds the containment and routing
 * attributes of its own import rules, which inframap has no equivalent for.
 *
 * Everything here is data: no lookup in this file throws, and unknown types
 * simply match nothing.
 */
import type { RelType } from '../model/relationship.js';

/** Types inframap draws as nodes (`provider/aws/graph.go`, `nodeTypes`). */
export const INFRAMAP_AWS_NODE_TYPES: readonly string[] = Object.freeze([
  'aws_alb', 'aws_api_gateway_resource', 'aws_athena_database', 'aws_autoscaling_group', 'aws_batch_job_definition',
  'aws_cloudfront_distribution', 'aws_dax_cluster', 'aws_db_instance', 'aws_directory_service_directory',
  'aws_dms_replication_instance', 'aws_dx_gateway', 'aws_dynamodb_table', 'aws_ebs_volume', 'aws_ecs_cluster',
  'aws_ecs_service', 'aws_efs_file_system', 'aws_eip', 'aws_eks_cluster', 'aws_elastic_beanstalk_application',
  'aws_elasticache_cluster', 'aws_elasticache_replication_group', 'aws_elasticsearch_domain', 'aws_elb',
  'aws_emr_cluster', 'aws_iam_user', 'aws_instance', 'aws_internet_gateway', 'aws_kinesis_stream', 'aws_lambda_function',
  'aws_launch_template', 'aws_lb', 'aws_lightsail_instance', 'aws_media_store_container', 'aws_mq_broker',
  'aws_nat_gateway', 'aws_neptune_cluster', 'aws_rds_cluster', 'aws_rds_cluster_instance', 'aws_redshift_cluster',
  'aws_s3_bucket', 'aws_sqs_queue', 'aws_storagegateway_gateway', 'aws_vpn_gateway',
]);

/** Types inframap collapses into an edge (`provider/aws/graph.go`, `edgeTypes`). */
export const INFRAMAP_AWS_EDGE_TYPES: readonly string[] = Object.freeze(['aws_security_group', 'aws_security_group_rule']);

/** `provider/azurerm/graph.go`, `edgeTypes`. */
export const INFRAMAP_AZURERM_EDGE_TYPES: readonly string[] = Object.freeze(['azurerm_virtual_network_peering']);

/** `provider/google/graph.go`, `edgeTypes`. */
export const INFRAMAP_GOOGLE_EDGE_TYPES: readonly string[] = Object.freeze(['google_compute_firewall']);

/**
 * Attributes inframap keeps when it prunes state (`usedAttributes` of the aws,
 * azurerm and google providers), plus the ones cloudmap reads for containment.
 */
export const INFRAMAP_USED_ATTRIBUTES: readonly string[] = Object.freeze([
  'id', 'name', 'egress', 'ingress', 'source_security_group_id', 'security_group_id',
  'remote_virtual_network_id', 'virtual_network_name', 'direction', 'target_tags', 'source_tags', 'tags',
]);

/**
 * Types cloudmap never draws as a node: they exist only to connect two other
 * resources. inframap's `edgeTypes` minus `aws_security_group` (cloudmap has a
 * `security_group` kind and draws it), plus the association and attachment
 * types cloudmap collapses into an edge.
 */
export const EDGE_ONLY_TYPES: readonly string[] = Object.freeze([
  'aws_security_group_rule',
  'aws_route',
  'aws_route_table_association',
  'aws_main_route_table_association',
  'aws_lb_target_group_attachment',
  'aws_alb_target_group_attachment',
  'aws_volume_attachment',
  'aws_network_interface_attachment',
  'aws_eip_association',
  'aws_internet_gateway_attachment',
  'aws_vpn_gateway_attachment',
  'aws_iam_role_policy_attachment',
  'aws_iam_user_policy_attachment',
  'aws_iam_group_policy_attachment',
  'aws_iam_policy_attachment',
  'aws_autoscaling_attachment',
  'aws_elb_attachment',
  'azurerm_virtual_network_peering',
  'azurerm_network_interface_security_group_association',
  'azurerm_subnet_network_security_group_association',
  'google_compute_firewall',
]);

const EDGE_ONLY_SET: ReadonlySet<string> = new Set(EDGE_ONLY_TYPES);

/** `true` when the type must become a relationship rather than a node. */
export const isEdgeOnlyType = (type: string): boolean => EDGE_ONLY_SET.has(type);

/** How one attribute of an edge-only type maps onto a relationship. */
export interface EdgeOnlyRule {
  /** Attribute paths naming the source of the edge. */
  readonly from: readonly string[];
  /** Attribute paths naming the target of the edge. */
  readonly to: readonly string[];
  readonly relType: RelType;
}

/**
 * Edge-only types → the pair of attributes that name both ends.
 * `aws_security_group_rule` follows inframap's `ResourceInOutNodes`
 * (`source_security_group_id` in, `security_group_id` out).
 */
export const EDGE_ONLY_RULES: Readonly<Record<string, EdgeOnlyRule>> = Object.freeze({
  aws_security_group_rule: { from: ['security_group_id'], to: ['source_security_group_id'], relType: 'secured_by' },
  aws_route: { from: ['route_table_id'], to: ['gateway_id', 'nat_gateway_id', 'transit_gateway_id', 'vpc_peering_connection_id', 'network_interface_id', 'vpc_endpoint_id'], relType: 'routes_to' },
  aws_route_table_association: { from: ['subnet_id', 'gateway_id'], to: ['route_table_id'], relType: 'attached_to' },
  aws_main_route_table_association: { from: ['vpc_id'], to: ['route_table_id'], relType: 'attached_to' },
  aws_lb_target_group_attachment: { from: ['target_group_arn'], to: ['target_id'], relType: 'routes_to' },
  aws_alb_target_group_attachment: { from: ['target_group_arn'], to: ['target_id'], relType: 'routes_to' },
  aws_volume_attachment: { from: ['volume_id'], to: ['instance_id'], relType: 'attached_to' },
  aws_network_interface_attachment: { from: ['network_interface_id'], to: ['instance_id'], relType: 'attached_to' },
  aws_eip_association: { from: ['allocation_id', 'public_ip'], to: ['instance_id', 'network_interface_id'], relType: 'attached_to' },
  aws_internet_gateway_attachment: { from: ['vpc_id'], to: ['internet_gateway_id'], relType: 'attached_to' },
  aws_vpn_gateway_attachment: { from: ['vpc_id'], to: ['vpn_gateway_id'], relType: 'attached_to' },
  aws_iam_role_policy_attachment: { from: ['role'], to: ['policy_arn'], relType: 'attached_to' },
  aws_iam_user_policy_attachment: { from: ['user'], to: ['policy_arn'], relType: 'attached_to' },
  aws_iam_group_policy_attachment: { from: ['group'], to: ['policy_arn'], relType: 'attached_to' },
  aws_autoscaling_attachment: { from: ['autoscaling_group_name'], to: ['lb_target_group_arn', 'elb'], relType: 'routes_to' },
  aws_elb_attachment: { from: ['elb'], to: ['instance'], relType: 'routes_to' },
  azurerm_virtual_network_peering: { from: ['virtual_network_name'], to: ['remote_virtual_network_id'], relType: 'peers_with' },
  azurerm_network_interface_security_group_association: { from: ['network_interface_id'], to: ['network_security_group_id'], relType: 'secured_by' },
  azurerm_subnet_network_security_group_association: { from: ['subnet_id'], to: ['network_security_group_id'], relType: 'secured_by' },
});

/**
 * Attribute paths that make the owning resource a child of what they name, in
 * priority order: the first path that resolves to a known resource wins
 * (`vpc_id`, `subnet_id`, then `subnet_ids[]`, name the containment parent).
 */
export const CONTAINMENT_PATHS: readonly string[] = Object.freeze([
  'cluster_arn',
  'cluster_identifier',
  'cluster_name',
  'subnet_id',
  'vpc_config[].vpc_id',
  'vpc_id',
  'virtual_network_name',
  'network',
  'subnetwork',
]);

/** Attribute path whose value names the network a resource sits in. */
export const NETWORK_PATHS: readonly string[] = Object.freeze(['vpc_id', 'vpc_config[].vpc_id', 'network']);
/** Attribute path whose value names the subnet a resource sits in. */
export const SUBNET_PATHS: readonly string[] = Object.freeze(['subnet_id', 'subnetwork']);

/** One `attribute path → relationship` rule of a normal (node) resource. */
export interface AttributeEdgeRule {
  readonly path: string;
  readonly relType: RelType;
  /** `true` when the named resource is the source and this resource the target (`load_balancer_arn`). */
  readonly reverse?: boolean;
}

/**
 * Attributes of a node resource that name another resource. Values may
 * be a single string or a list of strings; both are read.
 */
export const ATTRIBUTE_EDGE_RULES: readonly AttributeEdgeRule[] = Object.freeze([
  Object.freeze({ path: 'security_groups', relType: 'secured_by' }),
  Object.freeze({ path: 'vpc_security_group_ids', relType: 'secured_by' }),
  Object.freeze({ path: 'security_group_ids', relType: 'secured_by' }),
  Object.freeze({ path: 'vpc_config[].security_group_ids', relType: 'secured_by' }),
  Object.freeze({ path: 'source_security_group_id', relType: 'secured_by' }),
  Object.freeze({ path: 'load_balancer_arn', relType: 'routes_to', reverse: true }),
  Object.freeze({ path: 'listener_arn', relType: 'routes_to', reverse: true }),
  Object.freeze({ path: 'target_group_arn', relType: 'routes_to' }),
  Object.freeze({ path: 'default_action[].target_group_arn', relType: 'routes_to' }),
  Object.freeze({ path: 'target_group_arns', relType: 'routes_to' }),
  Object.freeze({ path: 'target_id', relType: 'routes_to' }),
  Object.freeze({ path: 'role_arn', relType: 'attached_to' }),
  Object.freeze({ path: 'execution_role_arn', relType: 'attached_to' }),
  Object.freeze({ path: 'task_role_arn', relType: 'attached_to' }),
  Object.freeze({ path: 'iam_instance_profile', relType: 'attached_to' }),
  Object.freeze({ path: 'certificate_arn', relType: 'attached_to' }),
  Object.freeze({ path: 'instance_id', relType: 'attached_to' }),
  Object.freeze({ path: 'volume_id', relType: 'attached_to' }),
  Object.freeze({ path: 'network_interface_id', relType: 'attached_to' }),
  Object.freeze({ path: 'kms_key_id', relType: 'depends_on' }),
  Object.freeze({ path: 'kms_key_arn', relType: 'depends_on' }),
  Object.freeze({ path: 'launch_template[].id', relType: 'depends_on' }),
  Object.freeze({ path: 'task_definition', relType: 'depends_on' }),
]);

/** Attribute paths whose values become `akas` of the resource itself. */
export const AKA_PATHS: readonly string[] = Object.freeze([
  'arn',
  'id',
  'self_link',
  'unique_id',
  'dns_name',
  'arn_suffix',
  'metadata[].uid',
]);
