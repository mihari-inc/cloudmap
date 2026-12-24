// SPDX-License-Identifier: MIT

/** Shapes of the type registry. */
import type { Category, Kind } from '../model/kinds.js';
import type { ProviderId } from '../model/resource.js';

/** One registry row: how a provider-native type maps onto the cloudmap taxonomy. */
export interface TypeEntry {
  readonly provider: ProviderId;
  /**
   * The `typeKey` of the row: verbatim CloudFormation / ARM / CAI type, or
   * version-less `group/Kind` for Kubernetes (`apps/Deployment`, `core/Pod`).
   */
  readonly type: string;
  readonly kind: Kind;
  readonly category: Category;
  /** Short service name (`ec2`, `elbv2`, `apps`). */
  readonly service: string;
  /** Tier-1 icon id (`lu:`, `cb:`, `k8s:`, `iso:` prefixes). */
  readonly icon?: string;
  /** `true` for types living in the `global` pseudo-region (IAM, S3, CloudFront, Route 53). */
  readonly global?: boolean;
  /** ARN template from the AWS spec (`arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}`). */
  readonly arnTemplate?: string;
}

/** Result of a type resolution; never throws, `known: false` for unregistered types. */
export interface ResolvedType {
  readonly provider: ProviderId;
  /** Normalised provider-native type (Azure lower-cased). */
  readonly type: string;
  /** The key hashed into resource ids. */
  readonly typeKey: string;
  readonly kind: Kind;
  readonly category: Category;
  readonly service: string;
  readonly known: boolean;
  readonly icon?: string;
  readonly global?: boolean;
}

/** IaC formats whose type names the alias table translates. */
export type IacFormat = 'terraform' | 'pulumi' | 'cloudformation';

/** One alias row: an IaC type name and the canonical provider type it denotes. */
export interface AliasEntry {
  readonly format: IacFormat;
  readonly alias: string;
  readonly provider: ProviderId;
  readonly type: string;
}
