// SPDX-License-Identifier: MIT

/**
 * The type registry this provider resolves against.
 *
 * It is the engine's bundled registry plus the few types the AWS APIs return
 * that have no CloudFormation counterpart, added through the engine's own
 * `TypeRegistry.with()` extension point rather than by editing the generated
 * `aws-types.json`.
 */
import { defaultRegistry } from '@mihari/cloudmap';
import type { ResolvedType, TypeEntry, TypeRegistry } from '@mihari/cloudmap';

/** Synthetic type of a running ECS task (03-ARCHITECTURE.md §6.1: `ECS Cluster > Service > Task`). */
export const ECS_TASK_TYPE = 'AWS::ECS::Task';

/** Synthetic type of the per-region container node. */
export const REGION_TYPE = 'cm::Region';

/** Type of the account node that roots the tree. */
export const ACCOUNT_TYPE = 'AWS::Organizations::Account';

/** Rows the AWS APIs need and the CloudFormation spec does not define. */
export const AWS_EXTRA_TYPES: readonly TypeEntry[] = Object.freeze([
  Object.freeze({
    provider: 'aws' as const,
    type: ECS_TASK_TYPE,
    kind: 'k8s_pod',
    category: 'compute',
    service: 'ecs',
    icon: 'lu:container',
  }),
]);

/** The engine registry extended with {@link AWS_EXTRA_TYPES}. */
export const awsRegistry: TypeRegistry = defaultRegistry.with(AWS_EXTRA_TYPES);

/** `awsRegistry.resolve('aws', type)`; never throws. */
export const resolveAwsType = (type: string): ResolvedType => awsRegistry.resolve('aws', type);
